import { describe, expect, it } from 'vitest';
import { readMp4 } from '@/tests/mp4-reader';
import { audioPts, buildTs, millisecondDts, SPS_1080, sliceNal, aacPayload, type TsOptions } from '@/tests/ts-builder';
import { MemorySink } from './memory-sink';
import { Mp4Muxer } from './mp4-muxer';
import { demuxTs } from './ts-demux';

type Part = Partial<TsOptions> & { expectedStart: number };

async function mux(parts: Part[]) {
  const sink = new MemorySink();
  const muxer = new Mp4Muxer(sink);
  for (const { expectedStart, ...options } of parts) {
    const ts = buildTs({ videoDts: [], audioPts: [], ...options });
    await muxer.addSegment(demuxTs(ts), expectedStart);
  }
  await muxer.finalize();
  const { boxes, tracks } = readMp4(new Uint8Array(await sink.toBlob('video/mp4').arrayBuffer()));
  return {
    boxes,
    stats: muxer.stats,
    video: tracks.find((track) => track.handler === 'vide')!,
    audio: tracks.find((track) => track.handler === 'soun')!,
  };
}

/** 2 秒一片：120 帧画面 + 94 帧音频（2.005 秒） */
const part = (start: number, expectedStart: number, extra: Partial<TsOptions> = {}): Part => ({
  videoDts: millisecondDts(120, start),
  audioPts: audioPts(94, start),
  expectedStart,
  ...extra,
});

describe('Mp4Muxer', () => {
  it('索引表指向的每个样本都和输入逐字节一致', async () => {
    const { boxes, video, audio } = await mux([part(900_000, 0), part(1_080_000, 2)]);
    expect(boxes).toEqual(['ftyp', 'mdat', 'moov']);
    expect(video.samples).toHaveLength(240);
    video.samples.forEach(({ data }, i) => {
      const nal = sliceNal(i % 120);
      expect(data.subarray(-nal.length)).toEqual(nal);
      expect(new DataView(data.buffer, data.byteOffset).getUint32(data.length - nal.length - 4)).toBe(nal.length);
    });
    expect(audio.samples[5]!.data).toEqual(aacPayload(5));
    expect(video.samples.flatMap((sample, i) => (sample.key ? i : []))).toEqual([0, 60, 120, 180]);
  });

  it('时间轴从 0 开始，毫秒抖动被还原成恒定 60fps', async () => {
    const { video, audio } = await mux([part(5_582_970, 0), part(5_762_970, 2)]);
    expect(video.samples[0]!.time).toBe(0);
    expect(new Set(video.samples.map((sample) => sample.duration))).toEqual(new Set([1500]));
    expect(video.presentedMs).toBe(4000);
    expect(audio.samples[0]!.time).toBe(0);
    expect(new Set(audio.samples.map((sample) => sample.duration))).toEqual(new Set([1024]));
  });

  it.each([[[300]], [[100, 101, 450]], [[50, 200, 400]]])('片内掉帧 %j 时其余帧仍是恒定 60fps，空隙保留', async (dropped) => {
    const kept = millisecondDts(600, 900_000).filter((_, i) => !dropped.includes(i));
    const { video } = await mux([part(0, 0, { videoDts: kept, audioPts: [] })]);
    const durations = video.samples.map((sample) => sample.duration);
    const gaps = durations.filter((duration) => duration > 2000);
    // 相邻的两帧一起掉只留下一个空隙
    expect(gaps).toHaveLength(dropped.filter((frame) => !dropped.includes(frame - 1)).length);
    expect(new Set(durations.filter((duration) => duration <= 2000))).toEqual(new Set([1500]));
    // 空隙大小与掉的帧数相符，误差不超过 1 毫秒的取整抖动
    const lost = gaps.reduce((sum, gap) => sum + gap, 0) - gaps.length * 1500;
    expect(Math.abs(lost - dropped.length * 1500)).toBeLessThanOrEqual(90 * gaps.length);
    expect(Math.abs(video.presentedMs - 10_000)).toBeLessThanOrEqual(2);
  });

  it('B 帧的重排偏移由编辑列表抵消，首帧仍在 0', async () => {
    const compositionOffsets = Array.from({ length: 120 }, (_, i) => [3000, 6000, 1500, 1500][i % 4]!);
    const { video } = await mux([part(900_000, 0, { compositionOffsets })]);
    expect(video.samples[0]!.time).toBe(0);
    expect(video.samples[1]!.time).toBeCloseTo((1500 + 6000 - 3000) / 90_000, 6);
  });

  it('音频早于画面开始时，多出的部分被裁掉，音画相对位置不变', async () => {
    const { audio } = await mux([part(900_000, 0, { audioPts: audioPts(100, 900_000 - 4000) })]);
    // 前两帧完全早于画面，被丢弃；第三帧跨过 0 点
    expect(audio.samples[0]!.data).toEqual(aacPayload(2));
    expect(audio.samples[0]!.time).toBeCloseTo(-160 / 90_000, 4);
  });

  it('音频比画面晚开始时补静音，精确到采样对齐', async () => {
    const { audio } = await mux([part(900_000, 0, { audioPts: audioPts(90, 900_000 + 1500) })]);
    expect(audio.samples[1]!.data).toEqual(aacPayload(0));
    expect(audio.samples[1]!.time).toBeCloseTo(1500 / 90_000, 4);
  });

  it('跳过一片坏片后留出空档：画面停在上一帧，音频补静音', async () => {
    const { video, audio, stats } = await mux([part(900_000, 0), part(1_260_000, 4)]);
    expect(video.samples[120]!.time).toBeCloseTo(4, 2);
    expect(stats.silentFrames).toBe(94);
    const resumed = audio.samples.findIndex(({ data }, i) => i > 94 && data.length === aacPayload(0).length);
    expect(audio.samples[resumed]!.time).toBeCloseTo(4, 1);
  });

  it('断流重连后时间戳从头计数，成片仍然连续', async () => {
    const { video, audio } = await mux([part(9_000_000, 0), part(0, 2), part(180_000, 4)]);
    expect(video.samples[120]!.time).toBeCloseTo(2, 2);
    expect(video.samples[240]!.time).toBeCloseTo(4, 2);
    expect(Math.abs(audio.presentedMs - video.presentedMs)).toBeLessThan(30);
  });

  it('片间发生 33 位回绕时成片仍然连续', async () => {
    const start = 2 ** 33 - 180_000;
    const { video } = await mux([part(start, 0), part(0, 2)]);
    expect(video.samples[120]!.time).toBeCloseTo(2, 2);
    expect(video.presentedMs).toBeCloseTo(4000, -2);
  });

  it('超过 13 小时的时长写成 64 位字段', async () => {
    const hours = 14 * 3600;
    // 只有画面，中间跳过大段内容，免得生成几百万个静音帧
    const at = (time: number) => part(time * 90_000, time, { audioPts: [] });
    const { video } = await mux([at(0), at(hours / 2), at(hours)]);
    expect(video.duration).toBeGreaterThan(2 ** 32);
    expect(video.samples[240]!.time).toBeCloseTo(hours, 1);
  });

  it('中途改分辨率时，后面的样本指向新的编码参数', async () => {
    const { video } = await mux([part(0, 0), part(180_000, 2, { sps: SPS_1080 })]);
    expect(video.descriptions).toBe(2);
    expect(video.samples[119]!.description).toBe(1);
    expect(video.samples[120]!.description).toBe(2);
  });

  it('长时间运行音画不累积漂移', async () => {
    const parts = Array.from({ length: 60 }, (_, i) =>
      part(i * 180_000, i * 2, { audioPts: audioPts(i % 4 === 3 ? 93 : 94, Math.ceil((i * 180_000) / 1920) * 1920) }),
    );
    const { video, audio } = await mux(parts);
    expect(video.presentedMs).toBe(120_000);
    expect(Math.abs(audio.presentedMs - video.presentedMs)).toBeLessThan(30);
  });
});
