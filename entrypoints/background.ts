import { browser } from 'wxt/browser';
import { openDownloadsTab } from '@/utils/downloads-tab';
import type { KickTarget } from '@/utils/kick-api';

/**
 * Service Worker 替页面上的按钮打开下载页（content script 没有这个权限），并在升级时清理旧数据。
 * 下载本身在下载页里跑 —— Service Worker 空闲约 30 秒就会被回收，撑不住几小时的任务。
 */
export default defineBackground(() => {
  browser.runtime.onMessage.addListener((target: KickTarget) => {
    void openDownloadsTab(target);
  });
  // 0.1.0 存过 Pro 授权和并发数，现在都用不到了，升级时清掉
  browser.runtime.onInstalled.addListener(({ reason }) => {
    if (reason !== 'update') return;
    void browser.storage.local.remove(['kickLicense', 'kickInstallId', 'kickPendingCheckout', 'concurrency']);
  });
});
