import { afterEach, expect, it, vi } from 'vitest';
import type { DemuxReply } from '@/workers/demux.worker';
import { DemuxClient } from './demux-client';

/** 依次按剧本响应的假 Worker：'crash' 表示线程崩溃，'hang' 表示卡死 */
function stubWorker(...script: Array<DemuxReply | 'crash' | 'hang'>) {
  let created = 0;
  vi.stubGlobal('Worker', class {
    onmessage?: (event: { data: DemuxReply }) => void;
    onerror?: (event: { message: string }) => void;
    constructor() {
      created += 1;
    }
    postMessage() {
      const step = script.shift()!;
      if (step === 'hang') return;
      queueMicrotask(() => (step === 'crash' ? this.onerror!({ message: 'crash' }) : this.onmessage!({ data: step })));
    }
    terminate() {}
  });
  return () => created;
}
const ok: DemuxReply = { ok: true, segment: { video: null, audio: null } };

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('线程崩溃或卡死时换新线程重试一次', async () => {
  vi.useFakeTimers();
  const created = stubWorker('crash', ok, 'hang', ok);
  const client = new DemuxClient();
  expect(await client.demux(new Uint8Array(1))).toEqual(ok.segment);
  const second = client.demux(new Uint8Array(1));
  await vi.advanceTimersByTimeAsync(20_000);
  expect(await second).toEqual(ok.segment);
  expect(created()).toBe(3);
});

it('数据本身损坏时不重试；连续两次崩溃则报错', async () => {
  const created = stubWorker({ ok: false, error: 'bad' }, 'crash', 'crash');
  const client = new DemuxClient();
  await expect(client.demux(new Uint8Array(1))).rejects.toThrow('bad');
  expect(created()).toBe(1);
  await expect(client.demux(new Uint8Array(1))).rejects.toThrow('crash');
});
