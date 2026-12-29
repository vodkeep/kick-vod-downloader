/**
 * MP4（ISO BMFF）的 box 拼装：把样本表变成文件末尾的 moov。
 *
 * 只有"怎么编码成字节"，不含任何时间轴决策 —— 那些在 mp4-muxer.ts。
 */
import { hasHighProfileFields, parseSps } from './h264';
import { type AudioConfig, concatBytes, TS_CLOCK } from './ts-demux';

/** mvhd / tkhd / elst 用的时间单位：毫秒 */
const MOVIE_TIMESCALE = 1000;

/** 可增长的 Uint32 数组。样本表有几百万项，用普通数组会占好几倍内存 */
export class U32List {
  private data = new Uint32Array(1024);
  length = 0;

  push(...values: number[]) {
    if (this.length + values.length > this.data.length) {
      const grown = new Uint32Array(this.data.length * 2);
      grown.set(this.data);
      this.data = grown;
    }
    for (const value of values) this.data[this.length++] = value;
  }

  at(index: number): number {
    return this.data[index]!;
  }

  incrementAt(index: number) {
    this.data[index]! += 1;
  }

  toBigEndian(): Uint8Array {
    const out = new DataView(new ArrayBuffer(this.length * 4));
    for (let i = 0; i < this.length; i += 1) out.setUint32(i * 4, this.data[i]!);
    return new Uint8Array(out.buffer);
  }
}

/** 游程编码表 [count, value]，stts 和 ctts 共用这个结构 */
export class RunLengthTable {
  readonly entries = new U32List();

  push(value: number) {
    const last = this.entries.length - 2;
    if (last >= 0 && this.entries.at(last + 1) === value) this.entries.incrementAt(last);
    else this.entries.push(1, value);
  }
}

/** 一条轨道写完全部样本后的索引 */
export interface TrackTables {
  sizes: U32List;
  /** stts：每个样本的时长 */
  durations: RunLengthTable;
  /** ctts：PTS - DTS，没有 B 帧时全是 0 */
  compositionOffsets: RunLengthTable;
  /** stss：关键帧序号（从 1 开始） */
  syncSamples: U32List;
  /** stsc：[首个 chunk 序号, 每 chunk 样本数, stsd 序号] */
  sampleToChunk: U32List;
  /** co64：[高 32 位, 低 32 位] */
  chunkOffsets: U32List;
  /** 媒体时长（轨道自己的 timescale） */
  duration: number;
  /** 播放从媒体时间轴的哪里开始（用于抵消 B 帧重排和音频对齐的偏移） */
  mediaStart: number;
  /** 实际播放时长。B 帧的 PTS 整体晚于 DTS，所以它不等于 duration - mediaStart */
  presentedDuration: number;
  bytes: number;
}

export function createTrackTables(): TrackTables {
  return {
    sizes: new U32List(),
    durations: new RunLengthTable(),
    compositionOffsets: new RunLengthTable(),
    syncSamples: new U32List(),
    sampleToChunk: new U32List(),
    chunkOffsets: new U32List(),
    duration: 0,
    mediaStart: 0,
    presentedDuration: 0,
    bytes: 0,
  };
}

export interface VideoTrack {
  tables: TrackTables;
  /** 主播中途改过编码参数时会有多组，样本通过 stsc 指向各自那组 */
  parameterSets: Array<{ sps: Uint8Array; pps: Uint8Array }>;
}

export interface AudioTrack {
  tables: TrackTables;
  config: AudioConfig;
}

export function buildFtyp(): Uint8Array {
  return box('ftyp', text('isom'), u32(0x200), text('isomiso2avc1mp41'));
}

/** 固定用 64 位长度的 mdat 头：开写时不知道总大小，写完再回头填 */
export function buildMdatHeader(totalSize: number): Uint8Array {
  return concatBytes([u32(1), text('mdat'), u64(totalSize)]);
}

export function buildMoov(video: VideoTrack | null, audio: AudioTrack | null): Uint8Array {
  const traks: Uint8Array[] = [];
  let duration = 0;
  if (video) {
    const { width, height, sar } = parseSps(video.parameterSets[0]!.sps);
    const trackDuration = toMovieTime(video.tables, TS_CLOCK);
    duration = Math.max(duration, trackDuration);
    traks.push(
      buildTrak({
        id: 1,
        handler: 'vide',
        handlerName: 'VideoHandler',
        mediaHeader: fullBox('vmhd', 0, 1, u16(0, 0, 0, 0)),
        timescale: TS_CLOCK,
        trackDuration,
        displaySize: [Math.round((width * sar[0]) / sar[1]), height],
        sampleEntries: video.parameterSets.map(({ sps, pps }) => buildAvc1(sps, pps)),
        tables: video.tables,
      }),
    );
  }
  if (audio) {
    const trackDuration = toMovieTime(audio.tables, audio.config.sampleRate);
    duration = Math.max(duration, trackDuration);
    traks.push(
      buildTrak({
        id: 2,
        handler: 'soun',
        handlerName: 'SoundHandler',
        mediaHeader: fullBox('smhd', 0, 0, u16(0, 0)),
        timescale: audio.config.sampleRate,
        trackDuration,
        displaySize: [0, 0],
        sampleEntries: [buildMp4a(audio)],
        tables: audio.tables,
      }),
    );
  }
  const mvhd = fullBox(
    'mvhd', 0, 0,
    u32(0, 0, MOVIE_TIMESCALE, duration, 0x10000), // 创建/修改时间、timescale、时长、播放速率
    u16(0x100, 0), u32(0, 0), IDENTITY_MATRIX, u32(0, 0, 0, 0, 0, 0),
    u32(3), // next_track_ID
  );
  return box('moov', mvhd, ...traks);
}

function toMovieTime(tables: TrackTables, timescale: number): number {
  return Math.round((tables.presentedDuration * MOVIE_TIMESCALE) / timescale);
}

interface TrakOptions {
  id: number;
  handler: string;
  handlerName: string;
  mediaHeader: Uint8Array;
  timescale: number;
  trackDuration: number;
  displaySize: [number, number];
  sampleEntries: Uint8Array[];
  tables: TrackTables;
}

function buildTrak(options: TrakOptions): Uint8Array {
  const { tables, timescale, trackDuration, displaySize, id } = options;
  const isAudio = options.handler === 'soun';

  const tkhd = fullBox(
    'tkhd', 0, 3, // enabled | in_movie
    u32(0, 0, id, 0, trackDuration, 0, 0),
    u16(0, isAudio ? 1 : 0, isAudio ? 0x100 : 0, 0), // layer、备选组（音视频不同组）、音量
    IDENTITY_MATRIX,
    u32(displaySize[0] * 0x10000, displaySize[1] * 0x10000),
  );
  const edts = box('edts', fullBox('elst', 0, 0, u32(1, trackDuration, tables.mediaStart, 0x10000)));

  // 90kHz 下超过约 13 小时就放不进 32 位，换成 version 1 的 64 位字段
  const mdhd = tables.duration > 0xffffffff
    ? fullBox('mdhd', 1, 0, u64(0), u64(0), u32(timescale), u64(tables.duration), u16(0x55c4, 0))
    : fullBox('mdhd', 0, 0, u32(0, 0, timescale, tables.duration), u16(0x55c4, 0)); // 0x55c4 = 语言 und
  const hdlr = fullBox(
    'hdlr', 0, 0, u32(0), text(options.handler), u32(0, 0, 0), text(`${options.handlerName}\0`),
  );
  const dinf = box('dinf', fullBox('dref', 0, 0, u32(1), fullBox('url ', 0, 1)));

  const stbl = [
    fullBox('stsd', 0, 0, u32(options.sampleEntries.length), ...options.sampleEntries),
    tableBox('stts', tables.durations.entries, 2),
  ];
  const offsets = tables.compositionOffsets.entries;
  const hasReordering = offsets.length > 2 || (offsets.length === 2 && offsets.at(1) !== 0);
  if (hasReordering) stbl.push(tableBox('ctts', offsets, 2));
  if (!isAudio) stbl.push(tableBox('stss', tables.syncSamples, 1));
  stbl.push(
    tableBox('stsc', tables.sampleToChunk, 3),
    fullBox('stsz', 0, 0, u32(0, tables.sizes.length), tables.sizes.toBigEndian()),
    tableBox('co64', tables.chunkOffsets, 2),
  );

  const minf = box('minf', options.mediaHeader, dinf, box('stbl', ...stbl));
  return box('trak', tkhd, edts, box('mdia', mdhd, hdlr, minf));
}

function tableBox(type: string, list: U32List, fieldsPerEntry: number): Uint8Array {
  return fullBox(type, 0, 0, u32(list.length / fieldsPerEntry), list.toBigEndian());
}

function buildAvc1(sps: Uint8Array, pps: Uint8Array): Uint8Array {
  const info = parseSps(sps);
  const avcC = [
    Uint8Array.of(1, sps[1]!, sps[2]!, sps[3]!, 0xff, 0xe1), // NAL 长度占 4 字节，1 个 SPS
    u16(sps.length), sps,
    Uint8Array.of(1), u16(pps.length), pps,
  ];
  if (hasHighProfileFields(sps[1]!)) {
    avcC.push(Uint8Array.of(
      0xfc | info.chromaFormat, 0xf8 | (info.bitDepthLuma - 8), 0xf8 | (info.bitDepthChroma - 8), 0,
    ));
  }
  const children = [box('avcC', ...avcC)];
  if (info.sar[0] !== info.sar[1]) children.push(box('pasp', u32(...info.sar)));
  return box(
    'avc1',
    u32(0), u16(0, 1), // 保留、data_reference_index
    u32(0, 0, 0, 0), u16(info.width, info.height),
    u32(0x480000, 0x480000, 0), // 72 dpi
    u16(1), new Uint8Array(32), u16(0x18, 0xffff), // 每样本 1 帧、编码器名、24 位色深
    ...children,
  );
}

function buildMp4a({ config, tables }: AudioTrack): Uint8Array {
  const seconds = tables.duration / config.sampleRate;
  const bitrate = seconds ? Math.round((tables.bytes * 8) / seconds) : 0;
  const asc = (config.objectType << 11) | (config.sampleRateIndex << 7) | (config.channels << 3);
  const decoderConfig = descriptor(
    4,
    Uint8Array.of(0x40, 0x15, 0, 0, 0), // MPEG-4 Audio、音频流、缓冲区大小
    u32(bitrate, bitrate),
    descriptor(5, u16(asc)), // AudioSpecificConfig
  );
  const esds = fullBox(
    'esds', 0, 0,
    descriptor(3, u16(2), Uint8Array.of(0), decoderConfig, descriptor(6, Uint8Array.of(2))),
  );
  return box(
    'mp4a',
    u32(0), u16(0, 1), u32(0, 0),
    u16(config.channels, 16, 0, 0), u32(config.sampleRate * 0x10000),
    esds,
  );
}

// ---------------------------------------------------------------------------
// 字节拼装
// ---------------------------------------------------------------------------

function box(type: string, ...parts: Uint8Array[]): Uint8Array {
  const size = parts.reduce((sum, part) => sum + part.length, 8);
  return concatBytes([u32(size), text(type), ...parts]);
}

function fullBox(type: string, version: number, flags: number, ...parts: Uint8Array[]): Uint8Array {
  return box(type, u32(version * 0x1000000 + flags), ...parts);
}

/** MPEG-4 描述符，长度都小于 128，单字节就够 */
function descriptor(tag: number, ...parts: Uint8Array[]): Uint8Array {
  const body = concatBytes(parts);
  return concatBytes([Uint8Array.of(tag, body.length), body]);
}

function text(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

function u16(...values: number[]): Uint8Array {
  const view = new DataView(new ArrayBuffer(values.length * 2));
  values.forEach((value, i) => view.setUint16(i * 2, value));
  return new Uint8Array(view.buffer);
}

function u32(...values: number[]): Uint8Array {
  const view = new DataView(new ArrayBuffer(values.length * 4));
  values.forEach((value, i) => view.setUint32(i * 4, value));
  return new Uint8Array(view.buffer);
}

function u64(value: number): Uint8Array {
  return u32(Math.floor(value / 2 ** 32), value % 2 ** 32);
}

const IDENTITY_MATRIX = u32(0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000);
