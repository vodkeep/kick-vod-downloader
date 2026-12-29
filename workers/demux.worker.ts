/** 在独立线程里解封装，既不卡界面，也能在万一卡死时被整个终止。 */
import { demuxTs } from '@/utils/ts-demux';

export type DemuxReply =
  | { ok: true; segment: ReturnType<typeof demuxTs> }
  | { ok: false; error: string };

self.onmessage = (event: MessageEvent<Uint8Array>) => {
  try {
    const segment = demuxTs(event.data);
    const buffers = [segment.video?.data.buffer, segment.audio?.data.buffer].filter((b) => !!b);
    self.postMessage({ ok: true, segment } satisfies DemuxReply, { transfer: buffers as ArrayBuffer[] });
  } catch (error) {
    self.postMessage({ ok: false, error: String(error) } satisfies DemuxReply);
  }
};
