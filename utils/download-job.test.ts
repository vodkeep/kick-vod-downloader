import { describe, expect, it, vi } from 'vitest';
import { readMp4 } from '@/tests/mp4-reader';
import { audioPts, buildTs, millisecondDts } from '@/tests/ts-builder';
import { DownloadJob, type OutputFormat } from './download-job';
import { MemorySink } from './memory-sink';
import { demuxTs, UnreadableMediaError } from './ts-demux';

const makeSegments = (count: number) =>
  Array.from({ length: count }, (_, i) => ({ url: `${i}`, start: 100 + i * 2, duration: 2 }));
const tsOf = (index: number) =>
  buildTs({ videoDts: millisecondDts(120, index * 180_000), audioPts: audioPts(94, index * 180_000) });

function createJob(
  format: OutputFormat,
  fetchSegment = async (index: number) => tsOf(index),
  onWrite?: (job: DownloadJob) => void,
  count = 4,
) {
  const sink = new MemorySink();
  const job: DownloadJob = new DownloadJob({
    segments: makeSegments(count), format, concurrency: 2,
    sink: {
      async write(data, position) {
        await sink.write(data, position);
        onWrite?.(job);
      },
    },
    fetchSegment: (segment) => fetchSegment(Number(segment.url)),
    demux: async (data) => demuxTs(data),
  });
  const read = async () => new Uint8Array(await sink.toBlob('').arrayBuffer());
  return { job, read };
}

describe('DownloadJob', () => {
  it('从中间截取时，MP4 时间轴仍从 0 开始', async () => {
    const { job, read } = createJob('mp4');
    expect(await job.run()).toBe(true);
    await job.finalize();
    const video = readMp4(await read()).tracks[0]!;
    expect(video.samples).toHaveLength(480);
    expect(video.samples[0]!.time).toBe(0);
    expect(video.presentedMs).toBe(8000);
    expect(job.writtenSeconds).toBe(8);
  });

  it('坏片被跳过，后面的内容不错位', async () => {
    const { job, read } = createJob('mp4', async (i) => (i === 1 ? new Uint8Array(500) : tsOf(i)));
    expect(await job.run()).toBe(true);
    await job.finalize();
    expect(job.skipped).toBe(1);
    const video = readMp4(await read()).tracks[0]!;
    expect(video.samples).toHaveLength(360);
    expect(video.samples[120]!.time).toBeCloseTo(4, 2);
  });

  it('TS 格式原样拼接', async () => {
    const { job, read } = createJob('ts');
    await job.run();
    await job.finalize();
    const expected = [0, 1, 2, 3].flatMap((i) => [...tsOf(i)]);
    expect([...(await read())]).toEqual(expected);
  });

  it('提前停止后收尾，得到已下载部分的完整 MP4', async () => {
    const { job, read } = createJob('mp4', undefined, (current) => {
      if (current.writtenSeconds === 2) current.scheduler.stop(); // 正在写第 2 片时停止
    });
    expect(await job.run()).toBe(false);
    await job.finalize();
    const video = readMp4(await read()).tracks[0]!;
    expect(video.samples).toHaveLength(240);
    expect(video.presentedMs).toBe(4000);
  });

  it('首片成功后连续 5 片解不出来时暂停，已下载的部分可以保存', async () => {
    const bad = (i: number) => i >= 1 && i <= 5;
    const { job, read } = createJob('mp4', async (i) => (bad(i) ? new Uint8Array(500) : tsOf(i)), undefined, 12);
    const done = job.run();
    await vi.waitFor(() => expect(job.scheduler.pauseReason).toBeInstanceOf(UnreadableMediaError));
    expect(job.skipped).toBe(5);
    job.scheduler.stop();
    expect(await done).toBe(false);
    await job.finalize();
    expect(readMp4(await read()).tracks[0]!.samples).toHaveLength(120);
  });

  it('因连续坏片暂停后可以继续，后面的内容不错位', async () => {
    const { job, read } = createJob('mp4', async (i) => (i >= 1 && i <= 5 ? new Uint8Array(500) : tsOf(i)), undefined, 8);
    const done = job.run();
    await vi.waitFor(() => expect(job.scheduler.pauseReason).not.toBeNull());
    job.scheduler.resume();
    expect(await done).toBe(true);
    await job.finalize();
    const { samples } = readMp4(await read()).tracks[0]!;
    expect(samples).toHaveLength(360);
    expect(samples[120]!.time).toBeCloseTo(12, 1);
  });

  it.each([['resume', true], ['stop', false]] as const)(
    '坏片一直延伸到末尾时也会暂停，%s 后才收尾',
    async (action, completed) => {
      const { job, read } = createJob('mp4', async (i) => (i >= 1 ? new Uint8Array(500) : tsOf(i)), undefined, 6);
      let finished = false;
      const done = job.run().finally(() => (finished = true));
      await vi.waitFor(() => expect(job.scheduler.pauseReason).toBeInstanceOf(UnreadableMediaError));
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(job.scheduler.written).toBe(6);
      expect(finished).toBe(false);
      job.scheduler[action]();
      expect(await done).toBe(completed);
      expect(job.hasContent).toBe(true);
      await job.finalize();
      expect(readMp4(await read()).tracks[0]!.samples).toHaveLength(120);
    },
  );

  it('开头连续 5 片全坏时直接报错，没有可保存的内容', async () => {
    const { job } = createJob('mp4', async (i) => (i < 5 ? new Uint8Array(500) : tsOf(i)), undefined, 8);
    await expect(job.run()).rejects.toBeInstanceOf(UnreadableMediaError);
    expect(job.hasContent).toBe(false);
  });

  it('坏片不连续时不暂停', async () => {
    const { job } = createJob('mp4', async (i) => (i % 2 ? new Uint8Array(500) : tsOf(i)), undefined, 14);
    expect(await job.run()).toBe(true);
    expect(job.skipped).toBe(7);
  });

  it('一片都解不出来时收尾报错', async () => {
    const { job } = createJob('mp4', async () => new Uint8Array(500));
    await job.run();
    await expect(job.finalize()).rejects.toBeInstanceOf(UnreadableMediaError);
  });
});
