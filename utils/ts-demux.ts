/**
 * MPEG-TS 解封装：把一个 .ts 分片拆成 H.264 和 AAC 样本。
 *
 * 纯函数，输入一片、输出一片，不在片与片之间保留状态 —— HLS 要求每片能独立解码，
 * 所以某一片损坏时跳过它就行，不会影响后面的分片。
 *
 * 没有用 mux.js：它遇到 frame_length=0 的 ADTS 帧会死循环（mux.js#461）。
 * 这里所有循环每一步都保证向前推进，坏数据只会被跳过或抛错。
 */
import { findNals, NAL_AUD, NAL_IDR, NAL_PPS, NAL_SLICE, NAL_SPS, parseSps } from './h264';

const PACKET_SIZE = 188;
const SYNC_BYTE = 0x47;
const STREAM_TYPE_H264 = 0x1b;
const STREAM_TYPE_AAC = 0x0f;
/** TS 时间戳的时钟频率 */
export const TS_CLOCK = 90_000;
/** 每个 AAC 帧固定 1024 个采样 */
export const AAC_FRAME_SAMPLES = 1024;
/** PTS/DTS 是 33 位的，约 26.5 小时回绕一次 */
const TIMESTAMP_WRAP = 2 ** 33;

/** 拿到了数据但解不出音视频。界面按类型给出文案，message 只进控制台 */
export class UnreadableMediaError extends Error {}

export interface VideoSamples {
  /** 所有样本首尾相接，已是 AVCC 格式（4 字节长度 + NAL） */
  data: Uint8Array;
  sizes: number[];
  /** 90kHz 时间戳，片内已处理回绕 */
  dts: number[];
  pts: number[];
  key: boolean[];
  sps: Uint8Array;
  pps: Uint8Array;
}

export interface AudioConfig {
  /** MPEG-4 Audio Object Type，AAC-LC 为 2 */
  objectType: number;
  sampleRateIndex: number;
  sampleRate: number;
  channels: number;
}

export interface AudioSamples {
  /** 所有 AAC 帧首尾相接，已去掉 ADTS 头 */
  data: Uint8Array;
  sizes: number[];
  /** 每帧的 90kHz 时间戳 */
  pts: number[];
  config: AudioConfig;
}

export interface DemuxedSegment {
  video: VideoSamples | null;
  audio: AudioSamples | null;
}

interface Pes {
  /** 没有带时间戳的 PES 为 null，但它的数据仍是码流的一部分 */
  time: { pts: number; dts: number } | null;
  payload: Uint8Array;
}

const SAMPLE_RATES = [
  96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350,
];

export function demuxTs(data: Uint8Array): DemuxedSegment {
  const { video, audio } = collectPes(data);
  const times = [...video, ...audio].flatMap((pes) => pes.time ?? []);
  for (const time of times) {
    time.pts = unwrap(time.pts, times[0]!.dts);
    time.dts = unwrap(time.dts, times[0]!.dts);
  }
  const segment = { video: buildVideo(video), audio: buildAudio(audio) };
  if (!segment.video && !segment.audio) throw new UnreadableMediaError('分片里没有可用的音视频数据');
  return segment;
}

/** 把时间戳换算到 reference 附近，消除 33 位回绕 */
function unwrap(value: number, reference: number): number {
  if (value < reference - TIMESTAMP_WRAP / 2) return value + TIMESTAMP_WRAP;
  if (value > reference + TIMESTAMP_WRAP / 2) return value - TIMESTAMP_WRAP;
  return value;
}

// ---------------------------------------------------------------------------
// TS 包 → PES
// ---------------------------------------------------------------------------

function collectPes(data: Uint8Array): { video: Pes[]; audio: Pes[] } {
  const video: Pes[] = [];
  const audio: Pes[] = [];
  let pmtPid = -1;
  /** 其他类型的流（timed_id3 等）不登记，自然被丢弃 */
  const streams = new Map<number, { target: Pes[]; chunks: Uint8Array[] }>();

  let offset = 0;
  while (offset + PACKET_SIZE <= data.length) {
    if (data[offset] !== SYNC_BYTE) {
      offset += 1;
      continue;
    }
    const packet = data.subarray(offset, offset + PACKET_SIZE);
    offset += PACKET_SIZE;

    const unitStart = (packet[1]! & 0x40) !== 0;
    const pid = ((packet[1]! & 0x1f) << 8) | packet[2]!;
    const adaptation = (packet[3]! >> 4) & 3;
    if (!(adaptation & 1)) continue; // 没有负载
    const start = adaptation & 2 ? 5 + packet[4]! : 4;
    if (start >= PACKET_SIZE) continue;
    const payload = packet.subarray(start);

    if (pid === 0) {
      if (unitStart) pmtPid = parsePat(payload) ?? pmtPid;
    } else if (pid === pmtPid) {
      if (!unitStart) continue;
      for (const [streamPid, type] of parsePmt(payload)) {
        if (streams.has(streamPid)) continue;
        if (type === STREAM_TYPE_H264) streams.set(streamPid, { target: video, chunks: [] });
        if (type === STREAM_TYPE_AAC) streams.set(streamPid, { target: audio, chunks: [] });
      }
    } else {
      const stream = streams.get(pid);
      if (!stream) continue;
      if (unitStart) flushPes(stream);
      // 分片从 PES 中间开始时，丢掉第一个 PES 起点之前的残余
      if (unitStart || stream.chunks.length) stream.chunks.push(payload);
    }
  }
  for (const stream of streams.values()) flushPes(stream);
  return { video, audio };
}

/** PSI 表在负载开头有 1 字节 pointer_field，指向表的起始位置 */
function sectionStart(payload: Uint8Array): number {
  return 1 + payload[0]!;
}

function parsePat(payload: Uint8Array): number | undefined {
  const entry = sectionStart(payload) + 8;
  if (entry + 4 > payload.length) return undefined;
  return ((payload[entry + 2]! & 0x1f) << 8) | payload[entry + 3]!;
}

function parsePmt(payload: Uint8Array): Array<[pid: number, type: number]> {
  const section = sectionStart(payload);
  if (section + 12 > payload.length) return [];
  const sectionLength = ((payload[section + 1]! & 0x0f) << 8) | payload[section + 2]!;
  const end = Math.min(section + 3 + sectionLength - 4, payload.length);
  const programInfoLength = ((payload[section + 10]! & 0x0f) << 8) | payload[section + 11]!;
  const result: Array<[number, number]> = [];
  let i = section + 12 + programInfoLength;
  while (i + 5 <= end) {
    result.push([((payload[i + 1]! & 0x1f) << 8) | payload[i + 2]!, payload[i]!]);
    i += 5 + (((payload[i + 3]! & 0x0f) << 8) | payload[i + 4]!);
  }
  return result;
}

function flushPes(stream: { target: Pes[]; chunks: Uint8Array[] }) {
  if (!stream.chunks.length) return;
  const pes = concatBytes(stream.chunks);
  stream.chunks = [];
  if (pes.length < 14 || pes[0] !== 0 || pes[1] !== 0 || pes[2] !== 1) return;
  const flags = pes[7]! >> 6;
  let time: Pes['time'] = null;
  if (flags & 2) {
    const pts = readTimestamp(pes, 9);
    time = { pts, dts: flags === 3 && pes.length >= 19 ? readTimestamp(pes, 14) : pts };
  }
  stream.target.push({ time, payload: pes.subarray(9 + pes[8]!) });
}

/** 33 位时间戳分散在 5 个字节里，中间夹着 marker bit */
function readTimestamp(data: Uint8Array, i: number): number {
  return (
    ((data[i]! >> 1) & 7) * 2 ** 30 +
    ((data[i + 1]! << 22) | ((data[i + 2]! >> 1) << 15) | (data[i + 3]! << 7) | (data[i + 4]! >> 1))
  );
}

// ---------------------------------------------------------------------------
// PES → 样本
// ---------------------------------------------------------------------------

/**
 * PES 边界和帧边界并不对齐：Kick 的一帧画面，最后几十个字节经常落在下一个 PES 的开头。
 * 所以要先把所有 PES 拼成连续码流再切帧，时间戳则按"帧从哪个 PES 里开始"来查。
 *
 * 返回的函数须按偏移递增调用；同一个 PES 只有其中开始的第一帧能拿到时间戳，其余返回 null。
 */
function createTimeLookup(units: Pes[]): (offset: number) => Pes['time'] {
  let index = 0;
  let unitStart = 0;
  return (offset) => {
    let time: Pes['time'] = null;
    while (index < units.length && offset >= unitStart) {
      time = units[index]!.time;
      unitStart += units[index]!.payload.length;
      index += 1;
    }
    return time;
  };
}

/**
 * 只会出现在一帧开头的 NAL 类型（H.264 7.4.1.2.3）。
 * 填充数据（12）不在其中：OBS 用 CBR 推流时，它跟在画面数据后面，仍属于同一帧。
 */
const FRAME_HEADER_NALS = new Set([6, NAL_SPS, NAL_PPS, NAL_AUD, 14, 15, 16, 17, 18]);

interface VideoFrame {
  /** NAL 在码流里的 [start, end) */
  nals: Array<[number, number]>;
  size: number;
  key: boolean;
  hasSlice: boolean;
  pts: number;
  dts: number;
}

function buildVideo(units: Pes[]): VideoSamples | null {
  const stream = concatBytes(units.map((unit) => unit.payload));
  const timeAt = createTimeLookup(units);
  let sps: Uint8Array | undefined;
  let pps: Uint8Array | undefined;
  const frames: VideoFrame[] = [];

  for (const [start, end] of findNals(stream)) {
    const type = stream[start]! & 0x1f;
    const isSlice = type === NAL_SLICE || type === NAL_IDR;
    let frame = frames.at(-1);
    // 已有画面数据之后，遇到帧头类 NAL 或首宏块为 0 的 slice，就是下一帧的开始
    const startsFrame = FRAME_HEADER_NALS.has(type) || (isSlice && (stream[start + 1]! & 0x80) !== 0);
    if (!frame || (frame.hasSlice && startsFrame)) {
      const last = frames.at(-1);
      const beforeLast = frames.at(-2);
      const estimated = last ? last.dts + (beforeLast ? last.dts - beforeLast.dts : 1) : 0;
      const time = timeAt(start - 3) ?? { pts: estimated, dts: estimated };
      frame = { nals: [], size: 0, key: false, hasSlice: false, ...time };
      frames.push(frame);
    }
    if (type === NAL_AUD) continue; // MP4 里不需要访问单元分隔符
    if (type === NAL_SPS) sps ??= stream.slice(start, end);
    if (type === NAL_PPS) pps ??= stream.slice(start, end);
    frame.hasSlice ||= isSlice;
    frame.key ||= type === NAL_IDR;
    frame.nals.push([start, end]);
    frame.size += 4 + end - start;
  }

  // 第一个关键帧之前的画面无法解码；末尾可能剩一个没有画面的残缺帧
  const firstKey = frames.findIndex((frame) => frame.key);
  if (firstKey < 0 || !sps || !pps) return null;
  parseSps(sps); // 收尾写 moov 时要用，坏数据在这里就抛错，别等下载完几个小时才发现
  const samples = frames.slice(firstKey).filter((frame) => frame.hasSlice);

  const data = new Uint8Array(samples.reduce((sum, frame) => sum + frame.size, 0));
  const view = new DataView(data.buffer);
  let offset = 0;
  for (const [start, end] of samples.flatMap((frame) => frame.nals)) {
    view.setUint32(offset, end - start);
    data.set(stream.subarray(start, end), offset + 4);
    offset += 4 + end - start;
  }
  return {
    data,
    sizes: samples.map((frame) => frame.size),
    dts: samples.map((frame) => frame.dts),
    pts: samples.map((frame) => frame.pts),
    key: samples.map((frame) => frame.key),
    sps,
    pps,
  };
}

function buildAudio(units: Pes[]): AudioSamples | null {
  const stream = concatBytes(units.map((unit) => unit.payload));
  const timeAt = createTimeLookup(units);
  let config: AudioConfig | undefined;
  const frames: Uint8Array[] = [];
  const pts: number[] = [];

  let offset = 0;
  while (offset + 7 <= stream.length) {
    const headerSize = stream[offset + 1]! & 1 ? 7 : 9;
    const frameLength =
      ((stream[offset + 3]! & 3) << 11) | (stream[offset + 4]! << 3) | (stream[offset + 5]! >> 5);
    const sampleRateIndex = (stream[offset + 2]! >> 2) & 0x0f;
    const isHeader =
      stream[offset] === 0xff && (stream[offset + 1]! & 0xf6) === 0xf0 &&
      frameLength > headerSize && SAMPLE_RATES[sampleRateIndex] !== undefined;
    if (!isHeader) {
      offset += 1; // 坏帧：逐字节往后找下一个同步字
      continue;
    }
    if (offset + frameLength > stream.length) break;

    config ??= {
      objectType: (stream[offset + 2]! >> 6) + 1,
      sampleRateIndex,
      sampleRate: SAMPLE_RATES[sampleRateIndex]!,
      channels: ((stream[offset + 2]! & 1) << 2) | (stream[offset + 3]! >> 6),
    };
    const frameDuration = (AAC_FRAME_SAMPLES * TS_CLOCK) / config.sampleRate;
    pts.push(timeAt(offset)?.pts ?? (pts.at(-1) ?? 0) + frameDuration);
    frames.push(stream.subarray(offset + headerSize, offset + frameLength));
    offset += frameLength;
  }
  if (!config) return null;
  return { data: concatBytes(frames), sizes: frames.map((frame) => frame.length), pts, config };
}

export function concatBytes(chunks: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}
