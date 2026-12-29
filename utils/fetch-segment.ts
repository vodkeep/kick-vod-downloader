/** 下载单个分片，把各种失败归类成调度器认识的错误。 */
import type { Segment } from './m3u8';
import { NetworkError } from './scheduler';
import { concatBytes } from './ts-demux';

/** 服务器明确给不出这一片：分片不存在、无权访问，或返回的不是视频。多试几次也大概率没用 */
export class SegmentError extends Error {
  constructor(readonly kind: 'http' | 'not-ts', readonly status?: number) {
    super(kind === 'http' ? `HTTP ${status}` : 'not MPEG-TS');
  }
}

/** 超时、限流和服务器故障通常过一会儿就好，和断网一样耐心重试 */
const isTemporary = (status: number) => status === 408 || status === 429 || status >= 500;

/** 这么久没收到任何数据就认为连接已死。按"停顿"而不是总耗时算，慢网速不会被误杀 */
const STALL_TIMEOUT_MS = 30_000;
const TS_SYNC_BYTE = 0x47;

export async function fetchSegment(
  segment: Segment,
  signal: AbortSignal,
  onBytes: (count: number) => void = () => {},
): Promise<Uint8Array> {
  const stall = new AbortController();
  let timer = setTimeout(() => stall.abort(), STALL_TIMEOUT_MS);
  const { range } = segment;
  const chunks: Uint8Array[] = [];
  let status: number;
  try {
    const response = await fetch(segment.url, {
      credentials: 'omit',
      // 分片允许缓存 4 小时。读到缓存会让断网看起来像已恢复，还会把几十 GB 多写一份进磁盘
      cache: 'no-store',
      signal: AbortSignal.any([signal, stall.signal]),
      headers: range ? { Range: `bytes=${range.offset}-${range.offset + range.length - 1}` } : {},
    });
    status = response.status;
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      throw isTemporary(status) ? new NetworkError(`HTTP ${status}`, status) : new SegmentError('http', status);
    }
    const reader = response.body!.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      clearTimeout(timer);
      timer = setTimeout(() => stall.abort(), STALL_TIMEOUT_MS);
      chunks.push(value);
      onBytes(value.length);
    }
  } catch (error) {
    if (error instanceof SegmentError || error instanceof NetworkError) throw error;
    throw new NetworkError(String(error));
  } finally {
    clearTimeout(timer);
  }

  let data: Uint8Array = concatBytes(chunks);
  // 中间代理可能忽略 Range 返回整个文件
  if (range && status === 200) data = data.subarray(range.offset, range.offset + range.length);
  if (range && data.length !== range.length) throw new NetworkError('分片不完整');
  // 酒店 Wi-Fi 登录页之类的会对任何请求返回 200 和一段 HTML
  if (data[0] !== TS_SYNC_BYTE) throw new SegmentError('not-ts');
  return data;
}
