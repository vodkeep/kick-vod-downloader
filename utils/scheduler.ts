/**
 * 分片下载调度：并发拉取、按序写出、失败重试、暂停和继续。
 *
 * 和具体的网络、文件无关，都由外部注入，方便单测。
 *
 * 内存上限：未写出的分片最多 2 × 并发数，与回放总长度无关。
 */

export type SchedulerState = 'running' | 'waiting-network' | 'paused';

/** 断网、传输中断或服务器暂时故障。可能持续很久，所以会一直重试，恢复后自动继续 */
export class NetworkError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
  }
}

export interface SchedulerOptions {
  count: number;
  concurrency: number;
  fetchItem(index: number, signal: AbortSignal): Promise<Uint8Array>;
  /** 严格按 index 递增调用，上一次完成后才会调下一次 */
  writeItem(index: number, data: Uint8Array): Promise<void>;
  onStateChange?(state: SchedulerState): void;
  /** 单片遇到 NetworkError 以外的错误时的最多尝试次数，用尽后自动暂停，等用户决定 */
  maxAttempts?: number;
  /** 第 attempt 次失败后等多久再试（毫秒） */
  backoff?(attempt: number): number;
}

/** 连续这么多次网络错误（期间没有一片成功）就认为断网了 */
const OFFLINE_THRESHOLD = 3;
/** 同一片每累计这么多次网络错误，就检查一次是不是只有这一片有问题 */
const STUCK_THRESHOLD = 20;

export class SegmentScheduler {
  /** 已按序写出的片数 */
  written = 0;
  /** 自动暂停的原因；用户主动暂停时为 null */
  pauseReason: unknown = null;

  private scheduled = 0;
  private active = 0;
  private readonly tasks = new Map<number, Promise<Uint8Array>>();
  private stopped = false;
  private paused = false;
  private networkFailures = 0;
  private state: SchedulerState = 'running';
  /** 用来中断进行中的请求；暂停后继续时会换新的 */
  private abortController = new AbortController();
  /** 正在等待（退避或暂停）的任务，wake() 会让它们立刻重新检查状态 */
  private readonly sleepers = new Set<() => void>();

  constructor(private readonly options: SchedulerOptions) {}

  /** 全部写完返回 true；被 stop() 中断返回 false；写盘出错则抛出 */
  async run(): Promise<boolean> {
    try {
      this.pump();
      while (this.written < this.options.count) {
        const data = await this.tasks.get(this.written)!;
        await this.waitWhilePaused(); // 数据可能在暂停前就已到手，暂停期间也不再写盘
        if (this.stopped) return false;
        this.tasks.delete(this.written);
        await this.options.writeItem(this.written, data);
        this.written += 1;
        this.pump();
      }
      await this.waitWhilePaused(); // 写最后一片时触发的暂停也要让用户看到，不能直接算完成
      return !this.stopped;
    } catch (error) {
      if (this.stopped) return false;
      throw error;
    } finally {
      this.stop();
    }
  }

  pause(reason: unknown = null) {
    if (this.paused || this.stopped) return;
    this.paused = true;
    this.pauseReason = reason;
    this.abortController.abort();
    this.updateState();
    this.wake();
  }

  resume() {
    if (!this.paused || this.stopped) return;
    this.paused = false;
    this.pauseReason = null;
    this.networkFailures = 0;
    this.abortController = new AbortController();
    this.updateState();
    this.wake();
  }

  stop() {
    this.stopped = true;
    this.abortController.abort();
    this.wake();
  }

  /** 网络恢复时调用，跳过剩余的退避时间立即重试 */
  wake() {
    for (const wakeUp of [...this.sleepers]) wakeUp();
  }

  private pump() {
    const { count, concurrency } = this.options;
    const limit = Math.min(count, this.written + concurrency * 2);
    while (!this.stopped && this.active < concurrency && this.scheduled < limit) {
      const task = this.download(this.scheduled);
      task.catch(() => {}); // 错误在 run() 里按顺序处理，这里只避免"未处理的拒绝"告警
      this.tasks.set(this.scheduled, task);
      this.scheduled += 1;
    }
  }

  private async download(index: number): Promise<Uint8Array> {
    this.active += 1;
    try {
      const data = await this.downloadWithRetry(index);
      this.networkFailures = 0;
      this.updateState();
      return data;
    } finally {
      this.active -= 1;
      this.pump();
    }
  }

  private async downloadWithRetry(index: number): Promise<Uint8Array> {
    const { fetchItem, maxAttempts = 5, backoff = defaultBackoff } = this.options;
    let serverFailures = 0;
    let networkFailures = 0;
    while (true) {
      await this.waitWhilePaused();
      if (this.stopped) throw new Error('已停止');

      const { signal } = this.abortController;
      try {
        return await fetchItem(index, signal);
      } catch (error) {
        if (signal.aborted) continue; // 被暂停或停止打断，不算失败
        if (error instanceof NetworkError) {
          networkFailures += 1;
          this.networkFailures += 1;
          this.updateState();
          if (networkFailures % STUCK_THRESHOLD === 0 && (await this.isOnlyThisStuck(index, signal))) {
            this.pause(error);
          } else {
            await this.sleep(backoff(networkFailures));
          }
        } else {
          serverFailures += 1;
          if (serverFailures < maxAttempts) {
            await this.sleep(backoff(serverFailures));
          } else {
            serverFailures = 0; // 用户点"继续"后重新计数
            this.pause(error);
          }
        }
      }
    }
  }

  /**
   * 相邻分片下得动，说明网络正常、只是这一片坏了，该停下来让用户决定；
   * 相邻分片也下不动就是整体断网，继续等。
   * 只有一片的任务无从对照，也停下来：很快就能重下，让用户看到原因比一直等好。
   * 不用 navigator.onLine：Wi-Fi 连着但外网断了时它仍是 true，会让任务在夜里白白停下。
   */
  private async isOnlyThisStuck(index: number, signal: AbortSignal): Promise<boolean> {
    const neighbor = index > 0 ? index - 1 : index + 1;
    if (neighbor >= this.options.count) return true;
    return this.options.fetchItem(neighbor, signal).then(() => true, () => false);
  }

  private async waitWhilePaused(): Promise<void> {
    while (this.paused && !this.stopped) await this.sleep();
  }

  /** 等到超时或被 wake() 唤醒；不传时间则只能被唤醒 */
  private sleep(ms?: number): Promise<void> {
    return new Promise((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const wakeUp = () => {
        clearTimeout(timer);
        this.sleepers.delete(wakeUp);
        resolve();
      };
      if (ms !== undefined) timer = setTimeout(wakeUp, ms);
      this.sleepers.add(wakeUp);
    });
  }

  private updateState() {
    const offline = this.networkFailures >= OFFLINE_THRESHOLD;
    const state = this.paused ? 'paused' : offline ? 'waiting-network' : 'running';
    if (state === this.state) return;
    this.state = state;
    this.options.onStateChange?.(state);
  }
}

/** 1、2、4、8 秒……最长 15 秒 */
function defaultBackoff(attempt: number): number {
  return Math.min(1000 * 2 ** (attempt - 1), 15_000);
}
