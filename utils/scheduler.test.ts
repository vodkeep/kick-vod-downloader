import { describe, expect, it, vi } from 'vitest';
import { NetworkError, type SchedulerOptions, SegmentScheduler, type SchedulerState } from './scheduler';

const tick = (ms = 1) => new Promise((resolve) => setTimeout(resolve, ms));

/** 可手动控制每一片何时成功或失败的假下载器 */
function setup(options: Partial<SchedulerOptions> = {}) {
  const written: number[] = [];
  const states: SchedulerState[] = [];
  const attempts = new Map<number, number>();
  const scheduler = new SegmentScheduler({
    count: 10,
    concurrency: 3,
    backoff: () => 1,
    fetchItem: async (index) => Uint8Array.of(index),
    writeItem: async (index, data) => {
      expect(data[0]).toBe(index);
      written.push(index);
    },
    onStateChange: (state) => states.push(state),
    ...options,
  });
  const attempt = (index: number) => {
    attempts.set(index, (attempts.get(index) ?? 0) + 1);
    return attempts.get(index)!;
  };
  return { scheduler, written, states, attempts, attempt };
}
const range = (count: number) => Array.from({ length: count }, (_, i) => i);

/** 会响应中断的延时，行为和 fetch 一致 */
const abortableDelay = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => {
      clearTimeout(timer);
      reject(new NetworkError('aborted'));
    });
  });

describe('SegmentScheduler', () => {
  it('完成顺序打乱时仍按序写出，且不超过并发上限', async () => {
    let active = 0;
    let peak = 0;
    const { scheduler, written } = setup({
      count: 20,
      fetchItem: async (index) => {
        active += 1;
        peak = Math.max(peak, active);
        await tick((index * 7) % 5);
        active -= 1;
        return Uint8Array.of(index);
      },
    });
    expect(await scheduler.run()).toBe(true);
    expect(written).toEqual(range(20));
    expect(peak).toBe(3);
  });

  it('队首卡住时，预取量有上限，内存不会一直涨', async () => {
    const started: number[] = [];
    let release!: () => void;
    const { scheduler } = setup({
      count: 1000,
      fetchItem: async (index) => {
        started.push(index);
        if (index === 0) await new Promise<void>((resolve) => (release = resolve));
        return Uint8Array.of(index & 255);
      },
      writeItem: async () => {},
    });
    const done = scheduler.run();
    await tick(20);
    expect(started).toHaveLength(6); // 2 × 并发数
    release();
    expect(await done).toBe(true);
  });

  it('服务器错误按次数重试后成功', async () => {
    const context = setup({
      fetchItem: async (index) => {
        if (index === 4 && context.attempt(index) < 5) throw new Error('HTTP 503');
        return Uint8Array.of(index);
      },
    });
    expect(await context.scheduler.run()).toBe(true);
    expect(context.attempts.get(4)).toBe(5);
    expect(context.written).toEqual(range(10));
    expect(context.states).toEqual([]);
  });

  it('重试用尽后自动暂停而不是失败，继续后从断点接着下', async () => {
    let healthy = false;
    const { scheduler, written, states } = setup({
      fetchItem: async (index) => {
        if (index === 4 && !healthy) throw new Error('HTTP 500');
        return Uint8Array.of(index);
      },
    });
    const done = scheduler.run();
    await vi.waitFor(() => expect(states).toEqual(['paused']));
    expect(String(scheduler.pauseReason)).toContain('HTTP 500');
    expect(written).toEqual(range(4));
    healthy = true;
    scheduler.resume();
    expect(await done).toBe(true);
    expect(written).toEqual(range(10));
  });

  it('断网时进入等待网络，次数不限，恢复后自动继续', async () => {
    let online = false;
    let failures = 0;
    const { scheduler, written, states } = setup({
      fetchItem: async (index) => {
        if (!online) {
          failures += 1;
          throw new NetworkError('Failed to fetch');
        }
        return Uint8Array.of(index);
      },
    });
    const done = scheduler.run();
    await vi.waitFor(() => expect(failures).toBeGreaterThan(30));
    expect(states).toEqual(['waiting-network']);
    online = true;
    expect(await done).toBe(true);
    expect(states).toEqual(['waiting-network', 'running']);
    expect(written).toEqual(range(10));
  });

  it('只有一片反复超时、其他片正常时，满 20 次后暂停，继续后重新尝试', async () => {
    let healthy = false;
    const { scheduler, written, states, attempts, attempt } = setup({
      fetchItem: async (index) => {
        attempt(index);
        if (index === 4 && !healthy) throw new NetworkError('timeout');
        return Uint8Array.of(index);
      },
    });
    const done = scheduler.run();
    await vi.waitFor(() => expect(states.at(-1)).toBe('paused'));
    expect(attempts.get(4)).toBe(20);
    expect(scheduler.pauseReason).toBeInstanceOf(NetworkError);
    expect(written).toEqual(range(4));
    healthy = true;
    scheduler.resume();
    expect(await done).toBe(true);
    expect(written).toEqual(range(10));
  });

  it('只有一片的任务持续失败时，满 20 次后暂停', async () => {
    let healthy = false;
    const { scheduler, written, states } = setup({
      count: 1,
      fetchItem: async (index) => {
        if (!healthy) throw new NetworkError('HTTP 503', 503);
        return Uint8Array.of(index);
      },
    });
    const done = scheduler.run();
    await vi.waitFor(() => expect(states.at(-1)).toBe('paused'));
    expect(scheduler.pauseReason).toMatchObject({ status: 503 });
    healthy = true;
    scheduler.resume();
    expect(await done).toBe(true);
    expect(written).toEqual([0]);
  });

  it('wake() 跳过剩余的退避时间', async () => {
    let online = false;
    const { scheduler, states } = setup({
      backoff: () => 60_000,
      fetchItem: async (index) => {
        if (!online) throw new NetworkError('Failed to fetch');
        return Uint8Array.of(index);
      },
    });
    const done = scheduler.run();
    await vi.waitFor(() => expect(states).toEqual(['waiting-network']));
    online = true;
    scheduler.wake();
    expect(await done).toBe(true);
  });

  it('暂停会中断进行中的请求且不再写盘，继续后内容完整', async () => {
    let aborted = 0;
    const { scheduler, written, states } = setup({
      fetchItem: async (index, signal) => {
        await abortableDelay(3, signal).catch((error) => {
          aborted += 1;
          throw error;
        });
        return Uint8Array.of(index);
      },
    });
    const done = scheduler.run();
    await vi.waitFor(() => expect(written.length).toBeGreaterThan(2), { interval: 1 });
    scheduler.pause();
    const before = written.length;
    await tick(20);
    expect(written.length - before).toBeLessThanOrEqual(1); // 至多写完正在写的那一片
    expect(aborted).toBeGreaterThan(0);
    scheduler.resume();
    expect(await done).toBe(true);
    expect(written).toEqual(range(10));
    expect(states).toEqual(['paused', 'running']);
  });

  it('停止后 run 返回 false，已写内容保持连续', async () => {
    const { scheduler, written } = setup({
      count: 100,
      fetchItem: async (index, signal) => {
        await abortableDelay(1, signal);
        return Uint8Array.of(index);
      },
    });
    const done = scheduler.run();
    await vi.waitFor(() => expect(written.length).toBeGreaterThan(3), { interval: 1 });
    scheduler.pause();
    scheduler.stop();
    expect(await done).toBe(false);
    expect(written).toEqual(range(written.length));
  });

  it('写盘失败（如磁盘已满）直接抛出，并停掉其余请求', async () => {
    const { scheduler } = setup({
      writeItem: async (index) => {
        if (index === 2) throw new Error('QuotaExceededError');
      },
    });
    await expect(scheduler.run()).rejects.toThrow('QuotaExceededError');
  });
});
