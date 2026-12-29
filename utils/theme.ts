/** 深 / 浅主题：写在 <html data-theme> 上，记在 storage.local 里，已打开的下载页和 popup 一起切换。 */
import { readonly, ref } from 'vue';
import { browser } from 'wxt/browser';

export type Theme = 'dark' | 'light';

const current = ref<Theme>('dark');
export const theme = readonly(current);

/** 存储里的值不可信，不是 light 就按默认的深色处理 */
function apply(value: unknown) {
  current.value = value === 'light' ? 'light' : 'dark';
  document.documentElement.dataset.theme = current.value;
}

/** 页面挂载前调用一次。先按深色画，读到用户的选择再覆盖 */
export async function initTheme(): Promise<void> {
  apply('dark');
  browser.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.theme) apply(changes.theme.newValue);
  });
  apply((await browser.storage.local.get('theme')).theme);
}

export async function toggleTheme(): Promise<void> {
  apply(current.value === 'dark' ? 'light' : 'dark');
  await browser.storage.local.set({ theme: current.value });
}
