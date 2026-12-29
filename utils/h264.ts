/**
 * H.264 码流的两件小事：切 NAL、读 SPS。
 *
 * TS 里的 H.264 是 Annex B 格式（用 00 00 01 起始码分隔 NAL），
 * MP4 里要换成"4 字节长度 + NAL"的 AVCC 格式，所以需要先把 NAL 的边界找出来。
 */

export const NAL_SLICE = 1;
export const NAL_IDR = 5;
export const NAL_SPS = 7;
export const NAL_PPS = 8;
export const NAL_AUD = 9;

/** 返回每个 NAL 的 [start, end)，不含起始码，也不含 NAL 末尾的填充零 */
export function findNals(data: Uint8Array): Array<[number, number]> {
  const nals: Array<[number, number]> = [];
  const length = data.length;
  let start = -1;
  let i = 0;
  while (i + 2 < length) {
    const third = data[i + 2]!;
    // 起始码最后一个字节是 1；大于 1 时这三个字节都不可能是起始码的开头，直接跳过
    if (third > 1) {
      i += 3;
    } else if (third === 1 && data[i] === 0 && data[i + 1] === 0) {
      if (start >= 0) pushTrimmed(nals, data, start, i);
      start = i + 3;
      i += 3;
    } else {
      i += 1;
    }
  }
  if (start >= 0) pushTrimmed(nals, data, start, length);
  return nals;
}

function pushTrimmed(nals: Array<[number, number]>, data: Uint8Array, start: number, end: number) {
  while (end > start && data[end - 1] === 0) end -= 1;
  if (end > start) nals.push([start, end]);
}

export interface SpsInfo {
  width: number;
  height: number;
  /** 像素宽高比，1:1 为正方形像素 */
  sar: [number, number];
  chromaFormat: number;
  bitDepthLuma: number;
  bitDepthChroma: number;
}

/** 带 chroma_format_idc 等扩展字段的 profile（High 及以上） */
const HIGH_PROFILES = new Set([100, 110, 122, 244, 44, 83, 86, 118, 128]);

/** aspect_ratio_idc 1~16 对应的宽高比（H.264 表 E-1） */
const SAR_TABLE: Array<[number, number]> = [
  [1, 1], [12, 11], [10, 11], [16, 11], [40, 33], [24, 11], [20, 11], [32, 11],
  [80, 33], [18, 11], [15, 11], [64, 33], [160, 99], [4, 3], [3, 2], [2, 1],
];

export function hasHighProfileFields(profileIdc: number): boolean {
  return HIGH_PROFILES.has(profileIdc);
}

/** 解析 SPS（含 1 字节 NAL 头），字段顺序见 H.264 7.3.2.1.1 */
export function parseSps(sps: Uint8Array): SpsInfo {
  const bits = new BitReader(removeEmulationPrevention(sps));
  bits.skip(8); // NAL 头
  const profileIdc = bits.u(8);
  bits.skip(16); // constraint flags + level
  bits.ue(); // seq_parameter_set_id

  let chromaFormat = 1;
  let bitDepthLuma = 8;
  let bitDepthChroma = 8;
  if (hasHighProfileFields(profileIdc)) {
    chromaFormat = bits.ue();
    if (chromaFormat === 3) bits.skip(1);
    bitDepthLuma = 8 + bits.ue();
    bitDepthChroma = 8 + bits.ue();
    bits.skip(1);
    if (bits.u(1)) {
      for (let i = 0; i < (chromaFormat === 3 ? 12 : 8); i += 1) {
        if (bits.u(1)) skipScalingList(bits, i < 6 ? 16 : 64);
      }
    }
  }

  bits.ue(); // log2_max_frame_num_minus4
  const pocType = bits.ue();
  if (pocType === 0) {
    bits.ue();
  } else if (pocType === 1) {
    bits.skip(1);
    bits.se();
    bits.se();
    const count = bits.ue();
    for (let i = 0; i < count && i < 256; i += 1) bits.se();
  }
  bits.ue(); // max_num_ref_frames
  bits.skip(1);

  const widthInMbs = bits.ue() + 1;
  const heightInMapUnits = bits.ue() + 1;
  const frameMbsOnly = bits.u(1);
  if (!frameMbsOnly) bits.skip(1);
  bits.skip(1);

  let width = widthInMbs * 16;
  let height = heightInMapUnits * 16 * (frameMbsOnly ? 1 : 2);
  if (bits.u(1)) {
    const cropX = chromaFormat === 1 || chromaFormat === 2 ? 2 : 1;
    const cropY = (chromaFormat === 1 ? 2 : 1) * (frameMbsOnly ? 1 : 2);
    width -= (bits.ue() + bits.ue()) * cropX;
    height -= (bits.ue() + bits.ue()) * cropY;
  }

  let sar: [number, number] = [1, 1];
  if (bits.u(1) && bits.u(1)) {
    const idc = bits.u(8);
    if (idc === 255) sar = [bits.u(16), bits.u(16)];
    else sar = SAR_TABLE[idc - 1] ?? sar;
    if (!sar[0] || !sar[1]) sar = [1, 1];
  }
  return { width, height, sar, chromaFormat, bitDepthLuma, bitDepthChroma };
}

function skipScalingList(bits: BitReader, size: number) {
  let last = 8;
  let next = 8;
  for (let i = 0; i < size; i += 1) {
    if (next !== 0) next = (last + bits.se() + 256) % 256;
    if (next !== 0) last = next;
  }
}

/** 去掉 00 00 03 里的防竞争字节 03 */
function removeEmulationPrevention(nal: Uint8Array): Uint8Array {
  const out: number[] = [];
  let zeros = 0;
  for (const byte of nal) {
    if (zeros >= 2 && byte === 3) {
      zeros = 0;
      continue;
    }
    zeros = byte === 0 ? zeros + 1 : 0;
    out.push(byte);
  }
  return Uint8Array.from(out);
}

class BitReader {
  private position = 0;

  constructor(private readonly data: Uint8Array) {}

  u(count: number): number {
    let value = 0;
    for (let i = 0; i < count; i += 1) {
      const byte = this.data[this.position >> 3];
      if (byte === undefined) throw new Error('SPS 数据不完整');
      value = value * 2 + ((byte >> (7 - (this.position & 7))) & 1);
      this.position += 1;
    }
    return value;
  }

  skip(count: number) {
    this.position += count;
  }

  /** 无符号指数哥伦布编码 */
  ue(): number {
    let zeros = 0;
    while (this.u(1) === 0) zeros += 1;
    return 2 ** zeros - 1 + this.u(zeros);
  }

  /** 有符号指数哥伦布编码 */
  se(): number {
    const value = this.ue();
    return value % 2 ? (value + 1) / 2 : -value / 2;
  }
}
