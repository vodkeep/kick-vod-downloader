/** 解封装 Worker 的调用端，带看门狗：线程卡死或崩溃时换一个新线程重试一次，仍不行再由调用方跳过该片。 */
import type { DemuxReply } from '@/workers/demux.worker';
import type { DemuxedSegment } from './ts-demux';

/** 正常一片只要几十毫秒，留足余量给低配机器 */
const DEMUX_TIMEOUT_MS = 20_000;

export class DemuxClient {
  private worker: Worker | null = null;

  /** 调用方须串行调用（调度器按序写盘，天然满足） */
  async demux(data: Uint8Array): Promise<DemuxedSegment> {
    const reply = await this.request(data).catch(() => this.request(data));
    if (!reply.ok) throw new Error(reply.error);
    return reply.segment;
  }

  /** 数据本身有问题时正常返回 ok: false；只有线程出问题才会 reject */
  private request(data: Uint8Array): Promise<DemuxReply> {
    const worker = (this.worker ??= new Worker(
      new URL('../workers/demux.worker.ts', import.meta.url),
      { type: 'module' },
    ));
    return new Promise<DemuxReply>((resolve, reject) => {
      const fail = (reason: string) => {
        clearTimeout(timer);
        this.dispose();
        reject(new Error(reason));
      };
      const timer = setTimeout(() => fail('解封装超时'), DEMUX_TIMEOUT_MS);
      worker.onmessage = ({ data: reply }: MessageEvent<DemuxReply>) => {
        clearTimeout(timer);
        resolve(reply);
      };
      worker.onerror = (event) => fail(event.message || '解封装线程出错');
      worker.postMessage(data); // 复制而不是转移所有权，重试时还要用
    });
  }

  dispose() {
    this.worker?.terminate();
    this.worker = null;
  }
}
