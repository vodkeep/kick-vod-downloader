import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchMedia, fetchThumbnail, fetchVariants, KickError, parseClip, parseKickPage, parseVod } from './kick-api';

const text = (name: string) => readFileSync(new URL(`../tests/fixtures/${name}`, import.meta.url), 'utf8');
const json = (name: string) => JSON.parse(text(name));
const VOD_ID = '01a2b494-36f0-74d4-bf6b-2214af12c764';

const kindOf = async (run: () => unknown) => {
  try {
    await run();
  } catch (error) {
    if (error instanceof KickError) return error.kind;
    throw error;
  }
  return 'ok';
};

describe('parseKickPage', () => {
  it.each([
    [`https://kick.com/xqc/videos/${VOD_ID}`, { kind: 'vod', id: VOD_ID }],
    [`https://kick.com/xqc/videos/${VOD_ID}?t=30`, { kind: 'vod', id: VOD_ID }],
    ['https://kick.com/xqc/clips/clip_01MAW8F486AYXVYS9EFJ35VRN5', { kind: 'clip', id: 'clip_01MAW8F486AYXVYS9EFJ35VRN5' }],
    ['https://kick.com/xqc?clip=clip_01MAW8F486AYXVYS9EFJ35VRN5', { kind: 'clip', id: 'clip_01MAW8F486AYXVYS9EFJ35VRN5' }],
    ['https://kick.com/xqc', null],
    ['https://kick.com/xqc/videos', null],
    ['https://kick.com/xqc/clips', null],
    ['https://kick.com/xqc?clip=../../evil', null],
    [`https://example.com/xqc/videos/${VOD_ID}`, null],
    ['not a url', null],
  ])('%s', (url, expected) => {
    expect(parseKickPage(url)).toEqual(expected);
  });
});

describe('parseVod', () => {
  it('合并 playback 和 videos', () => {
    expect(parseVod(VOD_ID, json('playback.json'), json('videos.json'))).toMatchObject({
      channel: 'xQc',
      duration: 32659,
      isLive: false,
      expiresAt: Date.parse('2027-01-25T22:59:02Z'),
      masterUrl: 'https://web.kick.com/api/v1/stream/manifest.m3u8?init=REDACTED',
    });
  });

  it('不在最近 20 条列表里时，用 playback 自带的信息，过期时间未知', () => {
    expect(parseVod(VOD_ID, json('playback.json'), { data: [] })).toMatchObject({
      channel: 'xQc', duration: 32659, expiresAt: null,
    });
    expect(parseVod(VOD_ID, json('playback.json'), null).title).toContain('IMPORTANT LIVE');
  });

  it('识别直播中的回放', () => {
    expect(parseVod('x', json('playback-live.json'), null)).toMatchObject({ isLive: true, channel: 'Westcol' });
  });

  it('订阅专属：vod 为空，或列表标记为 sub_only', async () => {
    expect(await kindOf(() => parseVod('x', json('playback-sub-only.json'), null))).toBe('sub-only');
    const videos = json('videos.json');
    videos.data[0].status = 'sub_only';
    expect(await kindOf(() => parseVod(VOD_ID, json('playback.json'), videos))).toBe('sub-only');
  });

  it('结构变化时报 unexpected-shape', async () => {
    expect(await kindOf(() => parseVod('x', { playback: {} }, null))).toBe('unexpected-shape');
    expect(await kindOf(() => parseVod('x', null, null))).toBe('unexpected-shape');
  });
});

describe('parseClip', () => {
  it('解析真实响应', async () => {
    expect(parseClip(json('clip.json'))).toMatchObject({
      kind: 'clip', channel: 'xQc', duration: 28, expiresAt: null,
      masterUrl: 'https://clips.kick.com/clips/aa/clip_01MAVT9ZKB8JFTNKVZZSMMWFMA/master.m3u8',
    });
    expect(await kindOf(() => parseClip({ clip: {} }))).toBe('unexpected-shape');
  });
});

describe('封面图', () => {
  it('取自视频列表和片段接口', () => {
    expect(parseVod(VOD_ID, json('playback.json'), json('videos.json')).thumbnailUrl).toBe(
      `https://web.kick.com/api/v1/videos/${VOD_ID}/thumbnails/16345000.jpeg?cwt=REDACTED`,
    );
    expect(parseClip(json('clip.json')).thumbnailUrl).toBe(
      'https://clips.kick.com/clips/aa/clip_01MAVT9ZKB8JFTNKVZZSMMWFMA/thumbnail.webp',
    );
  });

  it('缺失时为 null', () => {
    expect(parseVod(VOD_ID, json('playback.json'), null).thumbnailUrl).toBeNull();
    const clip = json('clip.json');
    delete clip.data.thumbnail_url;
    expect(parseClip(clip).thumbnailUrl).toBeNull();
  });
});

describe('请求与错误分类', () => {
  afterEach(() => vi.unstubAllGlobals());
  const stubFetch = (...responses: Array<Response | Error>) => {
    const mock = vi.fn(async (_url: string, _init?: RequestInit) => {
      const next = responses.shift()!;
      if (next instanceof Error) throw next;
      return next;
    });
    vi.stubGlobal('fetch', mock);
    return mock;
  };

  it('先 POST playback，再查视频列表，全程不带登录态', async () => {
    const mock = stubFetch(new Response(text('playback.json')), new Response(text('videos.json')));
    const media = await fetchMedia({ kind: 'vod', id: VOD_ID });
    expect(media.expiresAt).not.toBeNull();
    expect(mock.mock.calls.map(([url]) => url)).toEqual([
      `https://web.kick.com/api/v1/stream/${VOD_ID}/playback`,
      'https://web.kick.com/api/v1/channels/668/videos',
    ]);
    expect(mock.mock.calls[0]![1]).toMatchObject({ method: 'POST' });
    expect(mock.mock.calls.every(([, init]) => init!.credentials === 'omit')).toBe(true);
  });

  it('取封面图也不带登录态', async () => {
    const mock = stubFetch(new Response('jpeg'));
    expect(await (await fetchThumbnail('https://web.kick.com/cover.jpeg')).text()).toBe('jpeg');
    expect(mock.mock.calls[0]![1]!.credentials).toBe('omit');
  });

  it('视频列表查询失败不影响下载', async () => {
    stubFetch(new Response(text('playback.json')), new Response('', { status: 500 }));
    expect(await fetchMedia({ kind: 'vod', id: VOD_ID })).toMatchObject({ expiresAt: null, duration: 32659 });
  });

  it.each([
    ['not-found', new Response('{"data":{"type":"NOT_FOUND"}}', { status: 404 })],
    ['network', new Response('', { status: 503 })],
    ['network', new TypeError('Failed to fetch')],
    ['unexpected-shape', new Response('<html></html>')],
  ])('%s', async (kind, response) => {
    stubFetch(response);
    expect(await kindOf(() => fetchMedia({ kind: 'clip', id: 'clip_1' }))).toBe(kind);
  });

  it('片段地址直接就是分片清单时，返回一档原始画质', async () => {
    const url = 'https://clips.kick.com/clips/aa/clip_X/playlist.m3u8';
    stubFetch(new Response(text('clip-media.m3u8')));
    const variants = await fetchVariants(url);
    expect(variants).toEqual([{ url, bandwidth: expect.any(Number), height: 0, frameRate: 0 }]);
    // 码率由分片的字节范围算出，1080p60 约 8 Mbps
    expect(variants[0]!.bandwidth).toBeGreaterThan(7_000_000);
    expect(variants[0]!.bandwidth).toBeLessThan(10_000_000);

    stubFetch(new Response('#EXTM3U\n#EXTINF:2,\n0.ts\n')); // 没有字节范围，用保守值
    expect(await fetchVariants(url)).toEqual([{ url, bandwidth: 9_000_000, height: 0, frameRate: 0 }]);
  });

  it('主清单里没有画质时报 unexpected-shape', async () => {
    stubFetch(new Response('#EXTM3U\n'));
    expect(await kindOf(() => fetchVariants('https://web.kick.com/m.m3u8'))).toBe('unexpected-shape');
  });
});
