import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type StartOptions, useDownload } from './useDownload';

const tabs = vi.hoisted(() => ({ getCurrent: vi.fn(), update: vi.fn(async () => {}) }));
vi.mock('wxt/browser', () => ({
  browser: {
    tabs,
    i18n: { getMessage: (key: string) => key },
    storage: { session: { set: vi.fn(async () => {}), remove: vi.fn(async () => {}) } },
  },
}));

const output = () => ({
  fileName: 'a.ts',
  sink: { write: vi.fn(async () => {}) },
  close: vi.fn(async () => {}),
  discard: vi.fn(async () => {}),
});
const options = (overrides: Partial<StartOptions> = {}): StartOptions => ({
  title: '标题',
  segments: [{ url: 'https://stream.kick.com/0.ts', start: 0, duration: 10 }],
  format: 'ts',
  concurrency: 1,
  output: output(),
  ...overrides,
});

describe('useDownload', () => {
  beforeEach(() => {
    vi.stubGlobal('document', { title: '插件名' });
    vi.stubGlobal('window', new EventTarget());
    vi.stubGlobal('fetch', async () => new Response(Uint8Array.of(0x47, 1, 2)));
    tabs.getCurrent.mockResolvedValue({ id: 7 });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('准备期间连点只启动一个任务', async () => {
    let ready!: (value: StartOptions) => void;
    const prepare = vi.fn(() => new Promise<StartOptions>((resolve) => (ready = resolve)));
    const { start, phase } = useDownload();
    const first = start(prepare);
    expect(phase.value).toBe('preparing');
    await start(prepare);
    expect(prepare).toHaveBeenCalledTimes(1);
    const only = options();
    ready(only);
    await first;
    expect(phase.value).toBe('done');
    expect(only.output.close).toHaveBeenCalledTimes(1);
  });

  it('用户取消保存对话框后回到表单；准备失败时显示错误，重置后可以再来', async () => {
    const { start, phase, error, reset } = useDownload();
    await start(async () => null);
    expect(phase.value).toBe('idle');
    const cause = new Error('清单打不开');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await start(async () => { throw cause; });
    expect(phase.value).toBe('failed');
    expect(error.value).toBe(cause);
    reset();
    expect(phase.value).toBe('idle');
  });

  it('结束后恢复的是下载开始时的标题，而不是页面刚打开时的', async () => {
    const { start } = useDownload();
    document.title = '视频标题';
    await start(async () => options());
    expect(document.title).toBe('视频标题');
  });

  it('任务在 getCurrent 返回前就结束时，不会留下 autoDiscardable: false', async () => {
    let resolveTab!: (tab: { id: number }) => void;
    tabs.getCurrent.mockReturnValue(new Promise((resolve) => (resolveTab = resolve)));
    const { start } = useDownload();
    await start(async () => options());
    resolveTab({ id: 7 });
    await new Promise((resolve) => setTimeout(resolve));
    expect(tabs.update).not.toHaveBeenCalled();
  });

  it('暂停时标题立刻带上暂停标识', async () => {
    vi.stubGlobal('fetch', (_url: string, init: RequestInit) =>
      new Promise((_, reject) => init.signal!.addEventListener('abort', () => reject(new Error('aborted')))));
    const { start, pause, cancel, phase } = useDownload();
    const running = start(async () => options());
    await vi.waitFor(() => expect(phase.value).toBe('running'));
    pause();
    expect(document.title).toBe('statusPaused 0% 标题');
    cancel();
    await running;
    expect(phase.value).toBe('idle');
  });
});
