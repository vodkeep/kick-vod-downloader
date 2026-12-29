import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchSegment, SegmentError } from './fetch-segment';
import { NetworkError } from './scheduler';

const ts = (length: number) => new Uint8Array(length).fill(0x47);
const signal = new AbortController().signal;
const segment = { url: 'https://clips.kick.com/304.ts', start: 0, duration: 2 };
const ranged = { ...segment, range: { offset: 100, length: 50 } };

describe('fetchSegment', () => {
  afterEach(() => vi.unstubAllGlobals());
  const stub = (respond: () => Response) => {
    const mock = vi.fn(async (_url: string, _init?: RequestInit) => respond());
    vi.stubGlobal('fetch', mock);
    return mock;
  };

  it('按字节范围请求', async () => {
    const mock = stub(() => new Response(ts(50), { status: 206 }));
    expect(await fetchSegment(ranged, signal)).toHaveLength(50);
    expect(mock.mock.calls[0]![1]!.headers).toEqual({ Range: 'bytes=100-149' });
  });

  it('不读写浏览器缓存，也不带登录态', async () => {
    const mock = stub(() => new Response(ts(10)));
    await fetchSegment(segment, signal);
    expect(mock.mock.calls[0]![1]).toMatchObject({ cache: 'no-store', credentials: 'omit' });
  });

  it('服务器忽略 Range 返回整个文件时，自行截取', async () => {
    stub(() => new Response(ts(400), { status: 200 }));
    expect(await fetchSegment(ranged, signal)).toHaveLength(50);
  });

  it.each([408, 429, 500, 502, 503])('HTTP %i 是临时故障，按网络错误重试', async (status) => {
    stub(() => new Response('', { status }));
    const error = await fetchSegment(segment, signal).catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(NetworkError);
    expect(error).toMatchObject({ status });
  });

  it.each([403, 404, 410])('HTTP %i 重试也没用', async (status) => {
    stub(() => new Response('', { status }));
    const error = await fetchSegment(segment, signal).catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(SegmentError);
    expect(error).toMatchObject({ kind: 'http', status });
  });

  it('返回的不是视频算服务器错误，断线和数据不全算网络错误', async () => {
    stub(() => new Response('<html>'));
    await expect(fetchSegment(segment, signal)).rejects.toMatchObject({ kind: 'not-ts' });
    stub(() => new Response(ts(20), { status: 206 }));
    await expect(fetchSegment(ranged, signal)).rejects.toBeInstanceOf(NetworkError);
    stub(() => {
      throw new TypeError('Failed to fetch');
    });
    await expect(fetchSegment(segment, signal)).rejects.toBeInstanceOf(NetworkError);
  });
});
