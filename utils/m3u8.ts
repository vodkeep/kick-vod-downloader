/**
 * HLS 播放列表解析。只处理 Kick 实际用到的标签，其余忽略。
 */

export interface Variant {
  url: string;
  bandwidth: number;
  /** 0 表示清单里没写分辨率 */
  height: number;
  frameRate: number;
}

export interface Segment {
  url: string;
  /** 相对播放列表开头的起始秒数 */
  start: number;
  duration: number;
  /** 片段的多个分片共用一个 .ts 文件，靠字节范围区分 */
  range?: { offset: number; length: number };
}

export interface MediaPlaylist {
  segments: Segment[];
  duration: number;
}

export function parseMaster(text: string, baseUrl: string): Variant[] {
  const lines = toLines(text);
  const variants: Variant[] = [];
  lines.forEach((line, i) => {
    if (!line.startsWith('#EXT-X-STREAM-INF:')) return;
    const uri = lines.slice(i + 1).find((next) => !next.startsWith('#'));
    if (!uri) return;
    const attributes = parseAttributes(line.slice(line.indexOf(':') + 1));
    const height = Number(attributes.RESOLUTION?.split('x')[1]) || 0;
    variants.push({
      url: new URL(uri, baseUrl).href,
      bandwidth: Number(attributes.BANDWIDTH) || 0,
      height,
      frameRate: Math.round(Number(attributes['FRAME-RATE']) || 0),
    });
  });
  return variants.sort((a, b) => b.bandwidth - a.bandwidth);
}

/** 内容不是播放列表（例如 200 状态的 HTML 错误页）时返回空列表，由调用方报错 */
export function parseMedia(text: string, baseUrl: string): MediaPlaylist {
  const segments: Segment[] = [];
  let start = 0;
  /** 来自上一行的 EXTINF。没有它的非注释行不是分片地址 */
  let duration: number | null = null;
  let range: Segment['range'];
  /** 上一个 BYTERANGE 的结尾。标签省略 @offset 时从这里接着读 */
  let previousEnd = 0;

  const lines = toLines(text);
  if (!lines[0]?.startsWith('#EXTM3U')) return { segments, duration: 0 };
  for (const line of lines) {
    if (line.startsWith('#EXTINF:')) {
      const value = parseFloat(line.slice('#EXTINF:'.length));
      duration = value >= 0 ? value : null;
    } else if (line.startsWith('#EXT-X-BYTERANGE:')) {
      const [length, offset] = line.slice('#EXT-X-BYTERANGE:'.length).split('@').map(Number);
      range = { offset: offset ?? previousEnd, length: length! };
      previousEnd = range.offset + range.length;
    } else if (!line.startsWith('#') && duration !== null) {
      segments.push({ url: new URL(line, baseUrl).href, start, duration, ...(range && { range }) });
      start += duration;
      duration = null;
      range = undefined;
    }
  }
  return { segments, duration: start };
}

function toLines(text: string): string[] {
  return text.split('\n').map((line) => line.trim()).filter(Boolean);
}

/** 解析 KEY=VALUE,KEY="带,逗号的值" 形式的属性列表 */
function parseAttributes(text: string): Record<string, string> {
  const attributes: Record<string, string> = {};
  for (const [, key, quoted, plain] of text.matchAll(/([A-Z0-9-]+)=(?:"([^"]*)"|([^,]*))/g)) {
    attributes[key!] = quoted ?? plain ?? '';
  }
  return attributes;
}
