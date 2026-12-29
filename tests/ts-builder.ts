/** 单测用的最小 TS 生成器，和 Kick 的分片一样由 PAT/PMT、H.264、AAC、timed_id3 四路组成。 */
import { concatBytes } from '@/utils/ts-demux';

/** 取自真实的 Kick 720p60 分片 */
export const SPS = fromHex('674d4020da014016e9a808080a000003000200000300f11e306540');
export const PPS = fromHex('68ef3c80');
/** 取自真实的 Kick 1080p60 分片（High profile） */
export const SPS_1080 = fromHex(
  '6764002aac2ca501e0089f97016a020202800001f40000ea607000000f42400001e84837797050',
);

export interface TsOptions {
  /** 每帧画面的 90kHz DTS */
  videoDts: number[];
  /** PTS - DTS，模拟 B 帧 */
  compositionOffsets?: number[];
  /** 每个 AAC 帧的 90kHz PTS */
  audioPts: number[];
  sps?: Uint8Array;
  channels?: number;
  /** 把每帧末尾这么多字节挪到下一个 PES 开头，Kick 的真实分片就是这样 */
  spill?: number;
  /** 每帧画面后面跟一个填充 NAL，OBS 的 CBR 推流会产生 */
  filler?: boolean;
  /** 在第一个 AAC 帧之前插入的原始字节 */
  audioGarbage?: Uint8Array;
}

/** 每帧的内容由序号决定，方便在成片里逐帧核对 */
export function sliceNal(index: number): Uint8Array {
  const nal = new Uint8Array(300 + (index % 7) * 50).fill((index % 250) + 2);
  nal[0] = index % 60 === 0 ? 0x65 : 0x41; // 每 60 帧一个关键帧
  nal[1] = 0x88; // first_mb_in_slice = 0
  return nal;
}

export function aacPayload(index: number): Uint8Array {
  return new Uint8Array(100 + (index % 5) * 10).fill((index % 250) + 1);
}

export function buildTs(options: TsOptions): Uint8Array {
  const startCode = Uint8Array.of(0, 0, 0, 1);
  const frames = options.videoDts.map((_, i) => {
    const nals: Uint8Array[] = [Uint8Array.of(9, 0xf0)];
    if (i % 60 === 0) nals.push(options.sps ?? SPS, PPS);
    nals.push(sliceNal(i));
    if (options.filler) nals.push(Uint8Array.of(12, 0xff, 0xff, 0x80));
    return concatBytes(nals.flatMap((nal) => [startCode, nal]));
  });

  const counters = new Map<number, number>();
  const packets = [
    psi(0, Uint8Array.of(0, 0xb0, 13, 0, 1, 0xc1, 0, 0, 0, 1, 0xf0, 0, 0, 0, 0, 0), counters),
    psi(0x1000, Uint8Array.of(
      2, 0xb0, 28, 0, 1, 0xc1, 0, 0, 0xe1, 0, 0xf0, 0,
      0x15, 0xe1, 2, 0xf0, 0, 0x0f, 0xe1, 1, 0xf0, 0, 0x1b, 0xe1, 0, 0xf0, 0, 0, 0, 0, 0,
    ), counters),
    ...packetize(0x102, pes(0xbd, fromHex('49443304'), options.videoDts[0] ?? 0), counters),
  ];
  let carried: Uint8Array = new Uint8Array(0);
  frames.forEach((frame, i) => {
    const cut = i === frames.length - 1 ? frame.length : frame.length - (options.spill ?? 0);
    const dts = options.videoDts[i]!;
    const payload = concatBytes([carried, frame.subarray(0, cut)]);
    packets.push(...packetize(0x100, pes(0xe0, payload, dts + (options.compositionOffsets?.[i] ?? 0), dts), counters));
    carried = frame.subarray(cut);
  });
  options.audioPts.forEach((pts, i) => {
    const frame = adts(aacPayload(i), options.channels ?? 2);
    const payload = i === 0 && options.audioGarbage ? concatBytes([options.audioGarbage, frame]) : frame;
    packets.push(...packetize(0x101, pes(0xc0, payload, pts), counters));
  });
  return concatBytes(packets);
}

/** 60fps 时间戳，和 Kick 一样取整到毫秒（间隔 17/17/16ms 交替） */
export function millisecondDts(count: number, start = 0): number[] {
  return Array.from({ length: count }, (_, i) => start + Math.round((i * 1000) / 60) * 90);
}

export function audioPts(count: number, start = 0): number[] {
  return Array.from({ length: count }, (_, i) => start + i * 1920); // 1024 采样 @ 48kHz
}

function fromHex(hex: string): Uint8Array {
  return Uint8Array.from(hex.match(/../g)!, (byte) => parseInt(byte, 16));
}

function adts(payload: Uint8Array, channels: number): Uint8Array {
  const length = payload.length + 7;
  return concatBytes([
    Uint8Array.of(
      0xff, 0xf1, (1 << 6) | (3 << 2) | (channels >> 2),
      ((channels & 3) << 6) | (length >> 11), (length >> 3) & 0xff, ((length & 7) << 5) | 0x1f, 0xfc,
    ),
    payload,
  ]);
}

function pes(streamId: number, payload: Uint8Array, pts: number, dts = pts): Uint8Array {
  return concatBytes([
    Uint8Array.of(0, 0, 1, streamId, 0, 0, 0x80, 0xc0, 10),
    timestamp(3, pts), timestamp(1, dts), payload,
  ]);
}

function timestamp(prefix: number, value: number): Uint8Array {
  const v = BigInt(value) % (1n << 33n);
  const bits = (shift: bigint, mask: bigint) => Number((v >> shift) & mask);
  return Uint8Array.of(
    (prefix << 4) | (bits(30n, 7n) << 1) | 1, bits(22n, 255n), (bits(15n, 127n) << 1) | 1,
    bits(7n, 255n), (bits(0n, 127n) << 1) | 1,
  );
}

function psi(pid: number, section: Uint8Array, counters: Map<number, number>): Uint8Array {
  const payload = new Uint8Array(184).fill(0xff);
  payload[0] = 0;
  payload.set(section, 1);
  return packetize(pid, payload, counters)[0]!;
}

function packetize(pid: number, data: Uint8Array, counters: Map<number, number>): Uint8Array[] {
  const packets: Uint8Array[] = [];
  for (let offset = 0; offset < data.length; offset += 184) {
    const chunk = data.subarray(offset, offset + 184);
    const packet = new Uint8Array(188).fill(0xff);
    const counter = counters.get(pid) ?? 0;
    counters.set(pid, (counter + 1) % 16);
    const stuffing = 184 - chunk.length;
    packet.set([0x47, (offset ? 0 : 0x40) | (pid >> 8), pid & 255, (stuffing ? 0x30 : 0x10) | counter]);
    if (stuffing) {
      packet[4] = stuffing - 1;
      if (stuffing > 1) packet[5] = 0;
    }
    packet.set(chunk, 188 - chunk.length);
    packets.push(packet);
  }
  return packets;
}
