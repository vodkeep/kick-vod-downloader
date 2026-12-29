/**
 * 边下边写的 progressive MP4 封装。
 *
 * 文件布局：ftyp | mdat（64 位长度）| moov。
 * 媒体数据来一片写一片，内存里只保留样本索引（12 小时 1080p60 约几十 MB），
 * 最后写 moov，再回头把 mdat 的真实长度填进去。
 *
 * 音画同步的做法（竞品最集中的差评就是"导进 Premiere 后音画不同步"）：
 *  - Kick 的时间戳取整到毫秒，60fps 的帧间隔在 17/17/16ms 间交替，原样写入会被剪辑软件
 *    当成可变帧率。这里把抖动吸附回恒定帧率，真正的掉帧和空隙仍按时间戳保留；
 *  - 音频每帧恒为 1024 采样，因为剪辑软件会把 AAC 当成连续流、忽略帧间空隙。
 *    时间戳出现空隙时补静音帧，出现重叠时丢帧，保证音频始终钉在时间戳上，误差不累积。
 */
import {
  type AudioTrack, buildFtyp, buildMdatHeader, buildMoov, createTrackTables, type TrackTables,
  type VideoTrack,
} from './mp4-boxes';
import {
  AAC_FRAME_SAMPLES, type AudioConfig, type AudioSamples, concatBytes, type DemuxedSegment,
  TS_CLOCK, UnreadableMediaError, type VideoSamples,
} from './ts-demux';

/** 可随机写入的输出目标：浏览器里是用户选的文件，单测里是内存 */
export interface ByteSink {
  write(data: Uint8Array, position: number): Promise<void>;
}

/** 时间戳跳变超过 1 秒才认为是断流或回绕，小抖动交给逐帧时长处理 */
const JUMP_THRESHOLD = TS_CLOCK;
/** 音视频交错的粒度：约 1 秒一个 chunk，拖动时不用在文件里来回跳很远 */
const CHUNK_DURATION = TS_CLOCK;
/** 没有后继帧可参考时的帧时长（60fps） */
const DEFAULT_FRAME_DURATION = 1500;

/** 常见帧率对应的帧时长：60 / 59.94 / 50 / 30 / 29.97 / 25 / 24 / 23.976 fps */
const FRAME_DURATIONS = [1500, 1501.5, 1800, 3000, 3003, 3600, 3750, 3753.75];

/** AAC-LC 静音帧，按声道数取用，与采样率无关 */
const SILENT_FRAMES: Record<number, Uint8Array> = {
  1: Uint8Array.of(0x00, 0xc8, 0x00, 0x80, 0x23, 0x80),
  2: Uint8Array.of(0x21, 0x00, 0x49, 0x90, 0x02, 0x19, 0x00, 0x23, 0x80),
};

export class Mp4Muxer {
  private position = 0;
  private mdatStart = 0;
  private video: VideoTrack | null = null;
  private audio: AudioTrack | null = null;

  /** TS 时间戳减去它就是输出时间轴上的时间 */
  private shift: number | null = null;
  private lastAnchor = 0;
  private lastExpected = 0;
  /** 上一个视频帧的 DTS，等下一帧来了才知道它的时长 */
  private lastDts: number | null = null;
  private lastFrameDuration = DEFAULT_FRAME_DURATION;
  /** 恒定帧率时钟：lastDts 取整前的精确值 */
  private frameClock = 0;
  private firstDts = 0;
  /** 下一个音频帧应在的位置（输出时间轴，单位：采样） */
  private audioClock: number | null = null;

  /** 为对齐时间戳而补的静音帧数和丢弃的帧数，用于诊断 */
  readonly stats = { silentFrames: 0, droppedFrames: 0 };

  constructor(private readonly sink: ByteSink) {}

  /**
   * 追加一片。expectedStart 是这一片在播放列表里相对起点的秒数，
   * 用来识别时间戳跳变（断流重连、33 位回绕），以及跳过坏片后留出正确的空档。
   */
  async addSegment(segment: DemuxedSegment, expectedStart: number): Promise<void> {
    if (this.position === 0) await this.writeHeader();
    this.alignTimeline(segment, expectedStart * TS_CLOCK);

    const videoChunks = segment.video ? this.takeVideo(segment.video) : [];
    const audioFrames = segment.audio ? this.takeAudio(segment.audio) : [];
    await this.writeInterleaved(videoChunks, audioFrames);
  }

  /** 写入 moov 并修正 mdat 长度。之后文件即可播放 */
  async finalize(): Promise<void> {
    if (!this.video && !this.audio) throw new UnreadableMediaError('没有任何可写入的音视频数据');
    if (this.video) {
      const { tables } = this.video;
      tables.durations.push(this.lastFrameDuration);
      tables.duration = this.lastDts! + this.lastFrameDuration - this.firstDts;
      tables.presentedDuration = tables.duration;
    }
    if (this.audio) {
      const { tables } = this.audio;
      tables.presentedDuration = tables.duration - tables.mediaStart;
    }
    const mdatSize = this.position - this.mdatStart;
    await this.append(buildMoov(this.video, this.audio));
    await this.sink.write(buildMdatHeader(mdatSize), this.mdatStart);
  }

  private async writeHeader() {
    await this.append(buildFtyp());
    this.mdatStart = this.position;
    await this.append(buildMdatHeader(0));
  }

  private async append(data: Uint8Array) {
    await this.sink.write(data, this.position);
    this.position += data.length;
  }

  private alignTimeline(segment: DemuxedSegment, expected: number) {
    const anchor = segment.video?.pts[0] ?? segment.audio!.pts[0]!;
    if (this.shift === null) {
      this.shift = anchor; // 输出时间轴从第一帧画面开始，即 0
    } else {
      // 比较相邻两片的增量而不是绝对时间，播放列表时长的舍入误差就不会累积成误判
      const jump = anchor - this.lastAnchor - (expected - this.lastExpected);
      if (Math.abs(jump) > JUMP_THRESHOLD) this.shift += jump;
      // 新片与已写内容重叠时整体后移，音视频一起动，不破坏同步
      if (segment.video && this.lastDts !== null) {
        const start = segment.video.dts[0]! - this.shift;
        if (start <= this.lastDts) this.shift -= this.lastDts + this.lastFrameDuration - start;
      }
    }
    this.lastAnchor = anchor;
    this.lastExpected = expected;
  }

  /** 登记视频样本，并按约 1 秒切成 chunk */
  private takeVideo(samples: VideoSamples): Chunk[] {
    this.video ??= { tables: createTrackTables(), parameterSets: [] };
    const { tables } = this.video;
    const description = this.selectParameterSet(samples);
    const frameDuration = detectFrameDuration(samples.dts);
    const chunks: Chunk[] = [];
    let offset = 0;

    for (let i = 0; i < samples.sizes.length; i += 1) {
      const rawDts = samples.dts[i]! - this.shift!;
      let compositionOffset = Math.max(0, samples.pts[i]! - samples.dts[i]!);
      const onGrid = this.frameClock + (frameDuration ?? 0);
      if (frameDuration && this.lastDts !== null && Math.abs(rawDts - onGrid) < frameDuration / 2) {
        this.frameClock = onGrid;
      } else {
        this.frameClock = rawDts;
      }
      if (frameDuration) {
        compositionOffset = Math.round(Math.round(compositionOffset / frameDuration) * frameDuration);
      }

      let dts = Math.round(this.frameClock);
      if (this.lastDts === null) {
        this.firstDts = dts;
        tables.mediaStart = compositionOffset; // B 帧重排让首帧画面晚于首个 DTS，用编辑列表抵消
      } else {
        dts = Math.max(dts, this.lastDts + 1);
        this.lastFrameDuration = dts - this.lastDts;
        tables.durations.push(this.lastFrameDuration);
      }
      this.lastDts = dts;
      tables.compositionOffsets.push(compositionOffset);

      const size = samples.sizes[i]!;
      tables.sizes.push(size);
      tables.bytes += size;
      if (samples.key[i]) tables.syncSamples.push(tables.sizes.length);

      let chunk = chunks.at(-1);
      if (!chunk || dts - chunk.time >= CHUNK_DURATION) {
        chunk = { time: dts, description, parts: [] };
        chunks.push(chunk);
      }
      chunk.parts.push(samples.data.subarray(offset, offset + size));
      offset += size;
    }
    return chunks;
  }

  /** 主播中途改分辨率或编码参数时，追加一组新的 SPS/PPS，返回 stsd 序号（从 1 开始） */
  private selectParameterSet({ sps, pps }: VideoSamples): number {
    const sets = this.video!.parameterSets;
    let index = sets.findIndex((set) => sameBytes(set.sps, sps) && sameBytes(set.pps, pps));
    if (index < 0) index = sets.push({ sps, pps }) - 1;
    return index + 1;
  }

  /** 登记音频样本：补静音 / 丢帧，使音频钉在时间戳上 */
  private takeAudio(samples: AudioSamples): AudioFrame[] {
    this.audio ??= { tables: createTrackTables(), config: samples.config };
    const { tables, config } = this.audio;
    // 一条音轨只能有一种参数。中途变了就当作这段没有声音，后面会补静音，画面不受影响
    if (!sameConfig(config, samples.config)) return [];

    const frames: AudioFrame[] = [];
    const push = (data: Uint8Array) => {
      frames.push({ data, time: (this.audioClock! / config.sampleRate) * TS_CLOCK });
      this.audioClock! += AAC_FRAME_SAMPLES;
      tables.sizes.push(data.length);
      tables.durations.push(AAC_FRAME_SAMPLES);
      tables.duration += AAC_FRAME_SAMPLES;
      tables.bytes += data.length;
    };

    let offset = 0;
    for (let i = 0; i < samples.sizes.length; i += 1) {
      const frame = samples.data.subarray(offset, offset + samples.sizes[i]!);
      offset += samples.sizes[i]!;
      const time = Math.round(((samples.pts[i]! - this.shift!) * config.sampleRate) / TS_CLOCK);

      if (this.audioClock === null) {
        if (time + AAC_FRAME_SAMPLES <= 0) continue; // 完全早于第一帧画面
        // 起点取 0 或它之前、与时间戳差整数帧的位置：晚开始的部分由下面补静音，
        // 不足一帧的零头用编辑列表裁掉，音画就能精确到采样对齐
        this.audioClock = time - Math.max(0, Math.ceil(time / AAC_FRAME_SAMPLES)) * AAC_FRAME_SAMPLES;
        tables.mediaStart = -this.audioClock;
      }
      const gap = time - this.audioClock;
      if (gap <= -AAC_FRAME_SAMPLES) {
        this.stats.droppedFrames += 1;
        continue;
      }
      if (gap >= AAC_FRAME_SAMPLES) {
        const missing = Math.round(gap / AAC_FRAME_SAMPLES);
        const silence = SILENT_FRAMES[config.channels] ?? frame;
        for (let n = 0; n < missing; n += 1) push(silence);
        this.stats.silentFrames += missing;
      }
      push(frame);
    }
    return frames;
  }

  /** 按时间交错排列音视频 chunk，整片拼成一块再写，减少写盘次数 */
  private async writeInterleaved(videoChunks: Chunk[], audioFrames: AudioFrame[]) {
    const parts: Uint8Array[] = [];
    let offset = this.position;
    const emit = (tables: TrackTables, chunkParts: Uint8Array[], description: number) => {
      if (!chunkParts.length) return;
      addChunk(tables, offset, chunkParts.length, description);
      for (const part of chunkParts) {
        parts.push(part);
        offset += part.length;
      }
    };

    let next = 0;
    const emitAudioUntil = (time: number) => {
      const start = next;
      while (next < audioFrames.length && audioFrames[next]!.time < time) next += 1;
      emit(this.audio!.tables, audioFrames.slice(start, next).map((frame) => frame.data), 1);
    };
    for (const chunk of videoChunks) {
      if (this.audio) emitAudioUntil(chunk.time);
      emit(this.video!.tables, chunk.parts, chunk.description);
    }
    if (this.audio) emitAudioUntil(Infinity);
    if (parts.length) await this.append(concatBytes(parts));
  }
}

/**
 * 平均帧间隔足够接近某个常见帧率时返回它的帧时长，否则视为可变帧率。
 *
 * 只统计中位数附近的间隔：片内掉几帧会留下成倍的大间隔，算进平均值就会把 60fps
 * 误判成 59.94fps 或可变帧率。
 */
function detectFrameDuration(dts: number[]): number | undefined {
  const intervals = dts.slice(1).map((value, i) => value - dts[i]!).filter((value) => value > 0);
  if (!intervals.length) return undefined;
  const median = [...intervals].sort((a, b) => a - b)[intervals.length >> 1]!;
  const normal = intervals.filter((value) => value >= median * 0.5 && value <= median * 1.5);
  const average = normal.reduce((sum, value) => sum + value, 0) / normal.length;
  const closest = FRAME_DURATIONS.reduce((best, candidate) =>
    Math.abs(candidate - average) < Math.abs(best - average) ? candidate : best,
  );
  return Math.abs(closest - average) < closest * 0.002 ? closest : undefined;
}

interface Chunk {
  time: number;
  description: number;
  parts: Uint8Array[];
}

interface AudioFrame {
  data: Uint8Array;
  time: number;
}

function addChunk(tables: TrackTables, offset: number, count: number, description: number) {
  tables.chunkOffsets.push(Math.floor(offset / 2 ** 32), offset % 2 ** 32);
  const { sampleToChunk } = tables;
  const last = sampleToChunk.length - 3;
  const unchanged =
    last >= 0 && sampleToChunk.at(last + 1) === count && sampleToChunk.at(last + 2) === description;
  if (!unchanged) sampleToChunk.push(tables.chunkOffsets.length / 2, count, description);
}

function sameConfig(a: AudioConfig, b: AudioConfig): boolean {
  return a.objectType === b.objectType && a.sampleRate === b.sampleRate && a.channels === b.channels;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, i) => byte === b[i]);
}
