import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseMaster, parseMedia } from './m3u8';

const fixture = (name: string) => readFileSync(new URL(`../tests/fixtures/${name}`, import.meta.url), 'utf8');

describe('parseMaster', () => {
  it('解析回放主清单的 5 档画质，忽略字幕和 I 帧流', () => {
    const variants = parseMaster(fixture('master.m3u8'), 'https://web.kick.com/api/v1/stream/manifest.m3u8');
    expect(variants.map((v) => `${v.height}p${v.frameRate}`)).toEqual([
      '1080p60', '720p60', '480p30', '360p30', '160p30',
    ]);
    expect(variants[0]!.bandwidth).toBe(8940640);
    expect(variants[0]!.url).toMatch(/^https:\/\/d26yk4zpyhjeeq\.cloudfront\.net\/.*\/0\.m3u8$/);
  });

  it('片段主清单里的相对路径按清单地址补全', () => {
    const [variant] = parseMaster(fixture('clip-master.m3u8'), 'https://clips.kick.com/clips/e9/clip_X/master.m3u8');
    expect(variant).toMatchObject({ url: 'https://clips.kick.com/clips/e9/clip_X/playlist.m3u8', height: 1080, frameRate: 60 });
  });
});

describe('parseMedia', () => {
  it('解析绝对 URL 的回放清单，累加起始时间', () => {
    const playlist = parseMedia(fixture('media.m3u8'), 'https://x.cloudfront.net/0.m3u8');
    expect(playlist.segments.map(({ start, duration }) => [start, duration])).toEqual([
      [0, 10], [10, 10], [20, 10], [30, 4.918],
    ]);
    expect(playlist.duration).toBeCloseTo(34.918);
    expect(playlist.segments[3]!.url).toMatch(/^https:\/\/stream\.kick\.com\/.*\/3252\.ts$/);
    expect(playlist.segments[0]).not.toHaveProperty('range');
  });

  it('解析直播中的清单：相对 URL、分片长度不固定，有没有 ENDLIST 都能解析', () => {
    const text = fixture('media-live.m3u8');
    const base = 'https://stream.kick.com/a/hls/720p60/playlist.m3u8';
    const playlist = parseMedia(text, base);
    expect(playlist.segments[1]).toEqual({
      url: 'https://stream.kick.com/a/hls/720p60/1.ts', start: 12.466, duration: 12.084,
    });
    const ongoing = parseMedia(text.replace('#EXT-X-ENDLIST', ''), base);
    expect(ongoing.segments).toEqual(playlist.segments);
  });

  it('解析片段清单的字节范围', () => {
    const playlist = parseMedia(fixture('clip-media.m3u8'), 'https://clips.kick.com/clips/e9/clip_X/playlist.m3u8');
    expect(playlist.segments.slice(0, 2)).toEqual([
      { url: 'https://clips.kick.com/clips/e9/clip_X/304.ts', start: 0, duration: 2, range: { offset: 2009908, length: 2073640 } },
      { url: 'https://clips.kick.com/clips/e9/clip_X/304.ts', start: 2, duration: 2, range: { offset: 4083548, length: 2065932 } },
    ]);
  });

  it('BYTERANGE 省略偏移时接着上一段', () => {
    const { segments } = parseMedia(
      '#EXTM3U\n#EXTINF:2,\n#EXT-X-BYTERANGE:100@50\na.ts\n#EXTINF:2,\n#EXT-X-BYTERANGE:30\na.ts\n', 'https://x.com/',
    );
    expect(segments[1]!.range).toEqual({ offset: 150, length: 30 });
  });

  it('HTML 错误页不会被当成分片列表', () => {
    expect(parseMedia('<html>\n<body>\n502 Bad Gateway\n</body>\n</html>', 'https://x.com/').segments).toEqual([]);
  });

  it('忽略前面没有有效 EXTINF 的行', () => {
    const { segments } = parseMedia('#EXTM3U\nstray.ts\n#EXTINF:abc,\nbad.ts\n#EXTINF:2,\na.ts\nstray2.ts\n', 'https://x.com/');
    expect(segments).toEqual([{ url: 'https://x.com/a.ts', start: 0, duration: 2 }]);
  });
});
