import { describe, expect, it } from 'vitest';
import { audioPts, buildTs, millisecondDts, SPS_1080, sliceNal, aacPayload } from '@/tests/ts-builder';
import { parseSps } from './h264';
import { demuxTs } from './ts-demux';

describe('demuxTs', () => {
  it('拆出音视频样本，丢弃 timed_id3', () => {
    const { video, audio } = demuxTs(buildTs({ videoDts: millisecondDts(120), audioPts: audioPts(90) }));
    expect(video!.sizes).toHaveLength(120);
    expect(video!.key.filter(Boolean)).toHaveLength(2);
    expect(video!.dts).toEqual(millisecondDts(120));
    expect(audio!.sizes).toEqual(Array.from({ length: 90 }, (_, i) => aacPayload(i).length));
    expect(audio!.config).toEqual({ objectType: 2, sampleRateIndex: 3, sampleRate: 48000, channels: 2 });
  });

  it('一帧的尾部落在下一个 PES 里时不丢数据（Kick 真实分片的情况）', () => {
    const options = { videoDts: millisecondDts(120), audioPts: audioPts(90) };
    const spilled = demuxTs(buildTs({ ...options, spill: 40 }));
    expect(spilled).toEqual(demuxTs(buildTs(options)));
  });

  it('画面后的填充 NAL 归入同一帧，不会多出空帧', () => {
    const { video } = demuxTs(buildTs({ videoDts: millisecondDts(60), audioPts: [], filler: true }));
    expect(video!.sizes).toHaveLength(60);
    expect(video!.sizes[1]).toBe(4 + sliceNal(1).length + 4 + 4);
  });

  it('遇到 frame_length=0 的 ADTS 帧不会死循环（mux.js#461）', () => {
    const audioGarbage = Uint8Array.of(0xff, 0xf1, 0x4c, 0x80, 0x00, 0x1f, 0xfc);
    const { audio } = demuxTs(buildTs({ videoDts: millisecondDts(60), audioPts: audioPts(10), audioGarbage }));
    expect(audio!.sizes).toHaveLength(10);
  });

  it('片内发生 33 位时间戳回绕时仍然连续', () => {
    const start = 2 ** 33 - 45_000;
    const { video, audio } = demuxTs(
      buildTs({ videoDts: millisecondDts(120, start), audioPts: audioPts(90, start) }),
    );
    expect(video!.dts).toEqual(millisecondDts(120, start));
    expect(audio!.pts.at(-1)).toBeCloseTo(start + 89 * 1920, 3);
  });

  it('分片中途截断或夹杂垃圾数据时，保留能用的部分', () => {
    const data = buildTs({ videoDts: millisecondDts(120), audioPts: audioPts(90) });
    const broken = new Uint8Array(data.length + 50);
    broken.set(data.subarray(0, 188 * 20));
    broken.set(data.subarray(188 * 20), 188 * 20 + 50);
    expect(demuxTs(broken).video!.sizes.length).toBeGreaterThan(110);
  });

  it('完全不是 TS 时抛错', () => {
    expect(() => demuxTs(new TextEncoder().encode('<html>login</html>'.repeat(50)))).toThrow();
  });
});

describe('parseSps', () => {
  it('解析真实的 1080p High profile SPS，含裁剪', () => {
    expect(parseSps(SPS_1080)).toMatchObject({ width: 1920, height: 1080, sar: [1, 1], chromaFormat: 1 });
  });
});
