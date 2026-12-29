/** 下载页的任务状态：启动、暂停、收尾，以及进度、速度、剩余时间。 */
import { reactive, readonly, ref } from 'vue';
import { browser } from 'wxt/browser';
import { DemuxClient } from '@/utils/demux-client';
import { DownloadJob, type OutputFormat } from '@/utils/download-job';
import { publishTask, removeTask } from '@/utils/downloads-tab';
import { fetchSegment } from '@/utils/fetch-segment';
import type { FileOutput } from '@/utils/file-output';
import { t } from '@/utils/i18n';
import type { Segment } from '@/utils/m3u8';
import { formatClock } from '@/utils/time-range';

export type DownloadPhase =
  | 'idle' | 'preparing' | 'running' | 'waiting-network' | 'paused' | 'finishing' | 'done' | 'failed';

export interface StartOptions {
  title: string;
  segments: Segment[];
  format: OutputFormat;
  concurrency: number;
  output: FileOutput;
}

const TICK_MS = 1000;
/** 用最近这段时间的平均值当作速度，避免数字乱跳 */
const SPEED_WINDOW_MS = 10_000;

export function useDownload() {
  const phase = ref<DownloadPhase>('idle');
  const error = ref<unknown>(null);
  const progress = reactive({
    percent: 0, receivedBytes: 0, bytesPerSecond: 0, remaining: '', skipped: 0, fileName: '',
  });

  let job: DownloadJob | null = null;
  let title = '';
  let totalSeconds = 0;
  /** 用户选了"保存已下载的部分"，停止后要收尾而不是丢弃 */
  let keepPartial = false;
  let speedSamples: Array<{ time: number; bytes: number }> = [];
  let timer: ReturnType<typeof setInterval> | undefined;
  let tabId: number | undefined;
  let originalTitle = '';
  let releaseLock = () => {};

  const isActive = () => !['idle', 'done', 'failed'].includes(phase.value);

  /**
   * 点击保存后的唯一入口。prepare 负责选文件和取清单，返回 null 表示用户取消。
   * 准备阶段就占住状态，连点不会启动第二个任务。
   */
  async function start(prepare: () => Promise<StartOptions | null>) {
    if (isActive()) return;
    phase.value = 'preparing';
    error.value = null;
    try {
      // prepare 在点击的同一轮调用栈里执行，保存对话框才能弹出
      const options = await prepare();
      if (options) await run(options);
      else phase.value = 'idle';
    } catch (cause) {
      console.error('下载失败', cause);
      error.value = cause;
      phase.value = 'failed';
    }
  }

  async function run(options: StartOptions) {
    const { output, segments } = options;
    title = options.title;
    totalSeconds = segments.reduce((sum, segment) => sum + segment.duration, 0);
    keepPartial = false;
    speedSamples = [];
    Object.assign(progress, {
      percent: 0, receivedBytes: 0, bytesPerSecond: 0, remaining: '', skipped: 0, fileName: output.fileName,
    });
    phase.value = 'running';

    const demuxer = new DemuxClient();
    const current = new DownloadJob({
      segments,
      format: options.format,
      concurrency: options.concurrency,
      sink: output.sink,
      demux: (data) => demuxer.demux(data),
      fetchSegment: (segment, signal) =>
        fetchSegment(segment, signal, (count) => (progress.receivedBytes += count)),
      onStateChange: (state) => {
        phase.value = state;
        tick(); // 后台标签页的定时器会被放慢，暂停要立刻反映到标题和 popup
      },
    });
    job = current;
    beginSession();
    try {
      const completed = await current.run();
      if (completed || (keepPartial && current.hasContent)) {
        phase.value = 'finishing';
        await current.finalize();
        await output.close();
        phase.value = 'done';
      } else {
        await output.discard();
        phase.value = 'idle';
      }
    } catch (cause) {
      await output.discard();
      throw cause;
    } finally {
      tick();
      demuxer.dispose();
      endSession();
      job = null;
    }
  }

  function tick() {
    if (!job) return;
    const now = Date.now();
    speedSamples.push({ time: now, bytes: progress.receivedBytes });
    speedSamples = speedSamples.filter((sample) => now - sample.time <= SPEED_WINDOW_MS + TICK_MS);
    const oldest = speedSamples[0]!;
    const elapsed = (now - oldest.time) / 1000;
    const running = phase.value === 'running';
    progress.bytesPerSecond = running && elapsed > 0 ? (progress.receivedBytes - oldest.bytes) / elapsed : 0;
    progress.percent = totalSeconds ? (job.writtenSeconds / totalSeconds) * 100 : 0;
    progress.skipped = job.skipped;

    const bytesPerMediaSecond = job.writtenSeconds ? progress.receivedBytes / job.writtenSeconds : 0;
    const remainingBytes = bytesPerMediaSecond * (totalSeconds - job.writtenSeconds);
    progress.remaining = progress.bytesPerSecond && remainingBytes
      ? formatClock(remainingBytes / progress.bytesPerSecond)
      : '';

    if (isActive()) {
      // 标签标题里带进度，切到别的标签页也能看到
      const percent = Math.floor(progress.percent);
      const paused = phase.value === 'paused';
      document.title = `${paused ? `${t('statusPaused')} ` : ''}${percent}% ${title}`;
      if (tabId !== undefined) void publishTask({ tabId, title, percent, paused });
    }
  }

  // ---- 下载期间对标签页的保护 ----

  const warnBeforeUnload = (event: BeforeUnloadEvent) => event.preventDefault();
  const wakeScheduler = () => job?.scheduler.wake();

  function beginSession() {
    const session = job;
    originalTitle = document.title;
    window.addEventListener('beforeunload', warnBeforeUnload);
    window.addEventListener('online', wakeScheduler);
    timer = setInterval(tick, TICK_MS);
    // 持有锁的页面不会被浏览器当成闲置页冻结。每个标签页各持一把，用 shared 互不排队
    const ended = new Promise<void>((resolve) => (releaseLock = resolve));
    void navigator.locks?.request('download', { mode: 'shared' }, () => ended);
    void browser.tabs.getCurrent().then(async (tab) => {
      if (job !== session) return; // 片段可能在这之前就下完了
      tabId = tab?.id;
      // 避免"内存节省程序"把后台的下载页整个丢弃
      if (tabId !== undefined) await browser.tabs.update(tabId, { autoDiscardable: false });
    });
  }

  function endSession() {
    window.removeEventListener('beforeunload', warnBeforeUnload);
    window.removeEventListener('online', wakeScheduler);
    clearInterval(timer);
    releaseLock();
    document.title = originalTitle;
    if (tabId !== undefined) {
      void removeTask(tabId);
      void browser.tabs.update(tabId, { autoDiscardable: true });
    }
  }

  return {
    phase: readonly(phase),
    error: readonly(error),
    progress: readonly(progress),
    start,
    /** 从结束状态回到选项表单 */
    reset() {
      if (!isActive()) phase.value = 'idle';
    },
    pause: () => job?.scheduler.pause(),
    resume: () => job?.scheduler.resume(),
    cancel: () => job?.scheduler.stop(),
    finishEarly() {
      keepPartial = true;
      job?.scheduler.stop();
    },
    pauseReason: () => job?.scheduler.pauseReason ?? null,
    canFinishEarly: () => job?.hasContent ?? false,
  };
}
