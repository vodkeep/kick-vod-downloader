/**
 * 下载页标签的打开、查找和进度登记。
 *
 * 一个视频对应一个下载页，各自独立、可以同时下载；重复点击会切到已打开的那个。
 */
import { browser } from 'wxt/browser';
import type { KickTarget } from './kick-api';

const PAGE = '/downloads.html';

export async function openDownloadsTab(target: KickTarget): Promise<void> {
  const url = `${browser.runtime.getURL(PAGE)}?${new URLSearchParams({ ...target })}`;
  const existing = (await getDownloadsTabs()).find((tab) => tab.documentUrl === url);
  if (existing && (await focusDownloadsTab(existing.tabId))) return;
  await browser.tabs.create({ url });
}

/** 切到指定的下载页，连同它所在的窗口一起带到前面。标签页已关闭时返回 false */
export async function focusDownloadsTab(tabId: number): Promise<boolean> {
  try {
    const tab = await browser.tabs.update(tabId, { active: true });
    if (tab) await browser.windows.update(tab.windowId, { focused: true });
    return true;
  } catch {
    return false;
  }
}

/** 从下载页自己的地址里取出要下载的视频 */
export function readTarget(search: string): KickTarget | null {
  const params = new URLSearchParams(search);
  const kind = params.get('kind');
  const id = params.get('id');
  return (kind === 'vod' || kind === 'clip') && id ? { kind, id } : null;
}

/** 用 getContexts 而不是 tabs.query，可以少申请一个 tabs 权限 */
function getDownloadsTabs() {
  return browser.runtime.getContexts({ contextTypes: ['TAB'] });
}

// ---------------------------------------------------------------------------
// 进行中的任务：下载页写入，popup 读取
// ---------------------------------------------------------------------------

export interface TaskSummary {
  tabId: number;
  title: string;
  percent: number;
  paused: boolean;
}

const taskKey = (tabId: number) => `task:${tabId}`;

export async function publishTask(task: TaskSummary): Promise<void> {
  await browser.storage.session.set({ [taskKey(task.tabId)]: task });
}

export async function removeTask(tabId: number): Promise<void> {
  await browser.storage.session.remove(taskKey(tabId));
}

export async function listTasks(): Promise<TaskSummary[]> {
  const [stored, tabs] = await Promise.all([browser.storage.session.get(null), getDownloadsTabs()]);
  // 标签页被强行关闭时来不及清理登记，所以和实际打开的标签页核对一遍
  const open = new Set(tabs.map((tab) => tab.tabId));
  return Object.entries(stored)
    .filter(([key]) => key.startsWith('task:'))
    .map(([, task]) => task as TaskSummary)
    .filter((task) => open.has(task.tabId));
}
