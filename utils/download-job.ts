/** 一次下载任务：把调度、解封装、MP4 封装串起来，写进指定的输出目标。 */
import type { Segment } from './m3u8';
import { type ByteSink, Mp4Muxer } from './mp4-muxer';
import { SegmentScheduler, type SchedulerState } from './scheduler';
import { type DemuxedSegment, UnreadableMediaError } from './ts-demux';

/** 连续这么多片解不出来，就不是个别坏片，而是格式变了或解封装线程出了问题 */
const MAX_CONSECUTIVE_FAILURES = 5;

export type OutputFormat = 'mp4' | 'ts';

export interface DownloadJobOptions {
  segments: Segment[];
  format: OutputFormat;
  concurrency: number;
  sink: ByteSink;
  fetchSegment(segment: Segment, signal: AbortSignal): Promise<Uint8Array>;
  demux(data: Uint8Array): Promise<DemuxedSegment>;
  onStateChange?(state: SchedulerState): void;
}

export class DownloadJob {
  readonly scheduler: SegmentScheduler;
  /** 因数据损坏而跳过的片数。对应时间在成片里保留空档，后面的内容不会错位 */
  skipped = 0;
  /** 已处理的媒体时长（秒），含跳过的坏片，用来算进度 */
  writtenSeconds = 0;
  /** 是否写入过有效内容。全是坏片时为 false，此时没有东西可保存 */
  hasContent = false;

  private readonly muxer: Mp4Muxer | null;
  private position = 0;
  private consecutiveFailures = 0;

  constructor(private readonly options: DownloadJobOptions) {
    this.muxer = options.format === 'mp4' ? new Mp4Muxer(options.sink) : null;
    this.scheduler = new SegmentScheduler({
      count: options.segments.length,
      concurrency: options.concurrency,
      fetchItem: (index, signal) => options.fetchSegment(options.segments[index]!, signal),
      writeItem: (index, data) => this.writeSegment(options.segments[index]!, data),
      onStateChange: options.onStateChange,
    });
  }

  /** 下载并写完所有分片返回 true，被中途停止返回 false。之后需调用 finalize() 才是完整文件 */
  run(): Promise<boolean> {
    return this.scheduler.run();
  }

  /** 收尾。提前停止时也可以调用，得到已下载部分的完整文件 */
  async finalize(): Promise<void> {
    await this.muxer?.finalize();
  }

  private async writeSegment(segment: Segment, data: Uint8Array) {
    if (this.muxer) {
      const start = segment.start - this.options.segments[0]!.start;
      let demuxed: DemuxedSegment | null = null;
      try {
        demuxed = await this.options.demux(data);
        this.consecutiveFailures = 0;
      } catch (error) {
        this.skipped += 1;
        console.warn(`跳过损坏的分片 ${segment.url}`, error);
        this.consecutiveFailures += 1;
        if (this.consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
          const reason = new UnreadableMediaError('连续多个分片无法解析', { cause: error });
          if (!this.hasContent) throw reason;
          // 已有内容时暂停而不是报错：报错会丢掉已经下载的几个小时，暂停后用户可以先保存
          this.consecutiveFailures = 0;
          this.scheduler.pause(reason);
        }
      }
      // 写盘错误（例如磁盘满）不在上面的 try 里，要让任务失败，而不是当成坏片跳过
      if (demuxed) {
        await this.muxer.addSegment(demuxed, start);
        this.hasContent = true;
      }
    } else {
      await this.options.sink.write(data, this.position);
      this.position += data.length;
      this.hasContent = true;
    }
    this.writtenSeconds += segment.duration;
  }
}
