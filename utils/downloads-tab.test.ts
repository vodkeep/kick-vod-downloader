import { beforeEach, expect, it, vi } from 'vitest';
import { openDownloadsTab, readTarget } from './downloads-tab';

const { open, tabs } = vi.hoisted(() => ({
  open: [] as Array<{ tabId: number; documentUrl: string }>,
  tabs: { create: vi.fn(async () => {}), update: vi.fn(async () => ({ windowId: 1 })) },
}));
vi.mock('wxt/browser', () => ({
  browser: {
    runtime: { getURL: (path: string) => `chrome-extension://id${path}`, getContexts: async () => open },
    windows: { update: async () => {} },
    tabs,
  },
}));

const url = 'chrome-extension://id/downloads.html?kind=vod&id=1';

beforeEach(() => {
  open.length = 0;
  vi.clearAllMocks();
});

it('这个视频的下载页没打开过就新建，打开过就切过去', async () => {
  open.push({ tabId: 3, documentUrl: 'chrome-extension://id/downloads.html?kind=vod&id=2' });
  await openDownloadsTab({ kind: 'vod', id: '1' });
  expect(tabs.create).toHaveBeenCalledWith({ url });

  open.push({ tabId: 7, documentUrl: url });
  await openDownloadsTab({ kind: 'vod', id: '1' });
  expect(tabs.create).toHaveBeenCalledTimes(1);
  expect(tabs.update).toHaveBeenCalledWith(7, { active: true });
});

it('下载页刚好被关掉、切不过去时，新建一个', async () => {
  open.push({ tabId: 7, documentUrl: url });
  tabs.update.mockRejectedValueOnce(new Error('No tab with id: 7'));
  await openDownloadsTab({ kind: 'vod', id: '1' });
  expect(tabs.create).toHaveBeenCalledWith({ url });
});

it('从地址里认出要下载的视频', () => {
  expect(readTarget('?kind=vod&id=1')).toEqual({ kind: 'vod', id: '1' });
  expect(readTarget('?kind=clip&id=clip_1')).toEqual({ kind: 'clip', id: 'clip_1' });
  expect(['', '?kind=vod', '?kind=live&id=1', '?pro=1'].map(readTarget)).toEqual([null, null, null, null]);
});
