/**
 * Kick 接口的唯一出入口：页面 URL、接口 URL、请求和响应解析全在这里。
 *
 * Kick 改接口的频率不低（旧的 api/v1/video、api/v2/clips 都已 404），
 * 改版时只应该需要改这一个文件。以下事实均为 2026-12-28 实测。
 *
 * 所有请求都不带登录态（credentials: 'omit'）。订阅专属回放不支持，也不做任何绕过。
 */
import { type MediaPlaylist, parseMaster, parseMedia, type Variant } from './m3u8';

export type KickErrorKind =
  /** 回放或片段不存在、已过期 */
  | 'not-found'
  /** 订阅专属，未登录拿不到播放地址 */
  | 'sub-only'
  /** 没连上，或 Kick 返回 5xx / 429 / 403 等 */
  | 'network'
  /** 返回结构和预期不符，多半是 Kick 改了接口 */
  | 'unexpected-shape';

export class KickError extends Error {
  constructor(readonly kind: KickErrorKind, detail = '') {
    super(`${kind}${detail && `: ${detail}`}`);
    this.name = 'KickError';
  }
}

// ---------------------------------------------------------------------------
// 页面 URL
// ---------------------------------------------------------------------------

export interface KickTarget {
  kind: 'vod' | 'clip';
  id: string;
}

const UUID = '[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}';
const CLIP_ID = 'clip_[A-Za-z0-9_-]+';

/** 识别回放页和片段页，其他页面返回 null */
export function parseKickPage(pageUrl: string): KickTarget | null {
  let url: URL;
  try {
    url = new URL(pageUrl);
  } catch {
    return null;
  }
  if (url.hostname !== 'kick.com' && url.hostname !== 'www.kick.com') return null;

  const clipId =
    new RegExp(`^/[\\w-]+/clips/(${CLIP_ID})/?$`).exec(url.pathname)?.[1] ??
    (/^\/[\w-]+/.test(url.pathname) ? url.searchParams.get('clip') : null);
  if (clipId && new RegExp(`^${CLIP_ID}$`).test(clipId)) return { kind: 'clip', id: clipId };

  const vodId = new RegExp(`^/[\\w-]+/videos/(${UUID})/?$`, 'i').exec(url.pathname)?.[1];
  return vodId ? { kind: 'vod', id: vodId } : null;
}

// ---------------------------------------------------------------------------
// 元数据
// ---------------------------------------------------------------------------

export interface KickMedia {
  kind: 'vod' | 'clip';
  title: string;
  channel: string;
  /** 秒。直播中的回放为 0，以播放列表为准 */
  duration: number;
  isLive: boolean;
  /** 过期时间（毫秒时间戳）。片段不过期；回放不在最近列表里时也查不到 */
  expiresAt: number | null;
  /** 封面图。回放不在最近列表里时查不到 */
  thumbnailUrl: string | null;
  masterUrl: string;
}

export function fetchMedia(target: KickTarget): Promise<KickMedia> {
  return target.kind === 'vod' ? fetchVod(target.id) : fetchClip(target.id);
}

async function fetchVod(id: string): Promise<KickMedia> {
  const playback = await requestJson(`https://web.kick.com/api/v1/stream/${id}/playback`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      video_player: { player: {} },
      video_session: {},
      user_session: { non_personalised_ads: true },
    }),
  });
  const creatorId = asRecord(asRecord(playback).video_session).creator_id;

  // 列表接口固定返回最近 20 条、不能翻页，更早的回放查不到。
  // 它只补充过期时间等附加信息，失败不影响下载。
  let videos: unknown = null;
  if (creatorId) {
    videos = await requestJson(
      `https://web.kick.com/api/v1/channels/${encodeURIComponent(String(creatorId))}/videos`,
    ).catch(() => null);
  }
  return parseVod(id, playback, videos);
}

/** 合并 playback 和 videos 两个接口的响应 */
export function parseVod(id: string, playback: unknown, videos: unknown): KickMedia {
  const root = asRecord(playback);
  const session = asRecord(root.video_session);
  const masterUrl = asRecord(root.playback_url).vod;
  if (typeof masterUrl !== 'string') throw new KickError('unexpected-shape', 'playback_url.vod');

  const list = asRecord(videos).data;
  const entry = asRecord(Array.isArray(list) ? list.find((item) => asRecord(item).id === id) : null);
  if (entry.status === 'sub_only' || masterUrl === '') throw new KickError('sub-only');

  const expiresAt = Date.parse(asString(entry.original_expires_at));
  return {
    kind: 'vod',
    title: asString(entry.title) || asString(session.video_title),
    channel: asString(asRecord(entry.channel).username) || asString(session.video_series),
    duration: Number(entry.duration || session.video_duration) || 0,
    isLive: entry.is_live === true || session.video_stream_status === 'live',
    expiresAt: Number.isNaN(expiresAt) ? null : expiresAt,
    thumbnailUrl: asString(asRecord(entry.thumbnail).src) || null,
    masterUrl,
  };
}

async function fetchClip(id: string): Promise<KickMedia> {
  return parseClip(await requestJson(`https://web.kick.com/api/v1/clips/${id}`));
}

export function parseClip(response: unknown): KickMedia {
  const data = asRecord(asRecord(response).data);
  if (typeof data.playback_url !== 'string' || !data.playback_url) {
    throw new KickError('unexpected-shape', 'clip playback_url');
  }
  return {
    kind: 'clip',
    title: asString(data.title),
    channel: asString(asRecord(data.channel).username),
    duration: Number(data.duration) || 0,
    isLive: false,
    expiresAt: null,
    thumbnailUrl: asString(data.thumbnail_url) || null,
    masterUrl: data.playback_url,
  };
}

/**
 * 取封面图。不能直接把地址交给 <img>：插件有 Kick 的站点权限，
 * 实测图片请求会带上用户的登录 Cookie，加 crossorigin="anonymous" 也拦不住。
 */
export async function fetchThumbnail(url: string): Promise<Blob> {
  return (await request(url)).blob();
}

// ---------------------------------------------------------------------------
// 播放列表
// ---------------------------------------------------------------------------

/** 分片没有字节范围、算不出码率时用的保守值，相当于 1080p60 源画质 */
const FALLBACK_BANDWIDTH = 9_000_000;

export async function fetchVariants(masterUrl: string): Promise<Variant[]> {
  const text = await requestText(masterUrl);
  const variants = parseMaster(text, masterUrl);
  if (variants.length) return variants;

  // 很多片段给的地址直接就是分片清单，只有一档原始画质，清单里也没有分辨率
  const { segments, duration } = parseMedia(text, masterUrl);
  if (!duration) throw new KickError('unexpected-shape', 'master playlist');
  const bytes = segments.reduce((sum, segment) => sum + (segment.range?.length ?? 0), 0);
  return [{ url: masterUrl, bandwidth: (bytes * 8) / duration || FALLBACK_BANDWIDTH, height: 0, frameRate: 0 }];
}

export async function fetchPlaylist(variantUrl: string): Promise<MediaPlaylist> {
  const playlist = parseMedia(await requestText(variantUrl), variantUrl);
  if (!playlist.segments.length) throw new KickError('unexpected-shape', 'media playlist');
  return playlist;
}

// ---------------------------------------------------------------------------
// 请求
// ---------------------------------------------------------------------------

const REQUEST_TIMEOUT_MS = 30_000;

async function request(url: string, init: RequestInit = {}): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      credentials: 'omit',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    throw new KickError('network', String(error));
  }
  if (response.status === 404 || response.status === 410) throw new KickError('not-found');
  if (!response.ok) throw new KickError('network', `HTTP ${response.status}`);
  return response;
}

async function requestText(url: string): Promise<string> {
  const response = await request(url);
  return response.text().catch((error: unknown) => {
    throw new KickError('network', String(error));
  });
}

async function requestJson(url: string, init?: RequestInit): Promise<unknown> {
  const response = await request(url, init);
  const text = await response.text().catch((error: unknown) => {
    throw new KickError('network', String(error));
  });
  try {
    return JSON.parse(text);
  } catch {
    throw new KickError('unexpected-shape', '不是 JSON');
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}
