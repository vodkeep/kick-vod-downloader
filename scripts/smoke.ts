/**
 * 端到端冒烟：对真实的 Kick 公开回放走一遍产品代码（取清单 → 下载 → 封装 → ffprobe 校验）。
 * Kick 改版后用它快速判断是哪一环坏了。需要本机装有 ffmpeg。
 *
 * 用法：pnpm smoke <回放或片段页面地址> [起始秒=600] [时长秒=120] [画质高度=720] [输出路径]
 */
import { execFileSync } from 'node:child_process';
import { closeSync, openSync, statSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DownloadJob } from '../utils/download-job';
import { fetchSegment } from '../utils/fetch-segment';
import { fetchMedia, fetchPlaylist, fetchVariants, parseKickPage } from '../utils/kick-api';
import type { ByteSink } from '../utils/mp4-muxer';
import { selectSegments } from '../utils/time-range';
import { demuxTs } from '../utils/ts-demux';

function fileSink(path: string): ByteSink & { close(): void } {
  const fd = openSync(path, 'w');
  return {
    async write(data, position) {
      writeSync(fd, data, 0, data.length, position);
    },
    close: () => closeSync(fd),
  };
}

const [pageUrl = '', from = '600', length = '120', height = '720', output = join(tmpdir(), 'kick-smoke.mp4')] =
  process.argv.slice(2);
const target = parseKickPage(pageUrl);
if (!target) throw new Error('请传入 Kick 回放或片段的页面地址');

const media = await fetchMedia(target);
console.log('元数据', {
  ...media,
  masterUrl: media.masterUrl.replace(/init=.*/, 'init=…'),
  thumbnailUrl: media.thumbnailUrl?.replace(/cwt=.*/, 'cwt=…'),
});
const variants = await fetchVariants(media.masterUrl);
const variant = variants.find((item) => item.height === Number(height)) ?? variants[0]!;
const playlist = await fetchPlaylist(variant.url);
const segments = target.kind === 'clip'
  ? playlist.segments
  : selectSegments(playlist.segments, Number(from), Number(from) + Number(length));
const expected = segments.reduce((sum, segment) => sum + segment.duration, 0);
console.log(`画质 ${variant.height}p${variant.frameRate}，清单共 ${playlist.segments.length} 片，本次下载 ${segments.length} 片 ${expected.toFixed(1)} 秒`);

const sink = fileSink(output);
const startedAt = Date.now();
const job = new DownloadJob({
  segments, format: 'mp4', concurrency: 4, sink, fetchSegment,
  demux: async (data) => demuxTs(data),
  onStateChange: (state) => console.log('状态', state),
});
await job.run();
await job.finalize();
sink.close();
console.log(`下载完成 ${(statSync(output).size / 1e6).toFixed(1)}MB，用时 ${((Date.now() - startedAt) / 1000).toFixed(1)} 秒，跳过 ${job.skipped} 片`);

const probe = JSON.parse(execFileSync('ffprobe', [
  '-v', 'error', '-count_packets', '-of', 'json', '-show_entries',
  'format=duration:stream=codec_name,width,height,avg_frame_rate,start_time,duration,nb_frames,nb_read_packets', output,
]).toString());
console.table(probe.streams);
execFileSync('ffmpeg', ['-v', 'error', '-xerror', '-i', output, '-f', 'null', '-'], { stdio: 'inherit' });
const drift = Math.abs(Number(probe.format.duration) - expected);
if (job.skipped || probe.streams.length !== 2 || drift > 0.5) throw new Error(`校验未通过，时长偏差 ${drift.toFixed(3)} 秒`);
console.log(`校验通过：两条流、全量解码无错误、时长偏差 ${drift.toFixed(3)} 秒\n${output}`);
