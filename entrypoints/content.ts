import { browser } from 'wxt/browser';
import { t } from '@/utils/i18n';
import { type KickTarget, parseKickPage } from '@/utils/kick-api';

/**
 * 在回放页和片段页上放一个"下载"按钮。
 *
 * 按钮放在自己的 Shadow DOM 里、挂在 body 末尾，只读取播放器的位置，不插进 Kick 的 DOM 树：
 * 这样不会干扰 React 更新，Kick 改版时也不会因为选择器失效而消失 ——
 * 找不到播放器时退到右下角。
 */
export default defineContentScript({
  matches: ['https://kick.com/*'],
  main(ctx) {
    let target: KickTarget | null = null;
    const { host, button } = createButton();
    button.addEventListener('click', () => {
      if (target) void browser.runtime.sendMessage(target);
    });

    /** 根据当前 URL 决定显示还是移除。全程只有一个按钮，反复调用也不会重复注入 */
    const sync = () => {
      target = parseKickPage(location.href);
      if (!target) return host.remove();
      if (!host.isConnected) document.body.append(host);
      host.style.display = document.fullscreenElement ? 'none' : ''; // 全屏看视频时不打扰
      placeNearPlayer(host);
    };

    sync();
    // Kick 是单页应用，切换页面不会重新加载脚本
    ctx.addEventListener(window, 'wxt:locationchange', sync);
    // 播放器会延迟出现，也会随滚动、侧边栏和影院模式移动
    ctx.addEventListener(document, 'scroll', sync, { capture: true, passive: true });
    ctx.addEventListener(window, 'resize', sync);
    ctx.addEventListener(document, 'fullscreenchange', sync);
    ctx.setInterval(sync, 500);
    ctx.onInvalidated(() => host.remove()); // 插件更新或停用后不留下失效的按钮
  },
});

const HOST_ID = 'kick-vod-downloader-button';
const MARGIN = 12;
/** 播放器露出的高度不足这么多时，按钮退回右下角 */
const MIN_VISIBLE_HEIGHT = 120;

function placeNearPlayer(host: HTMLElement) {
  const player = [...document.querySelectorAll('video')]
    .map((video) => video.getBoundingClientRect())
    .sort((a, b) => b.width - a.width)[0];
  // 影院模式下播放器会顶到窗口上边缘，所以 top 为 0 也算可见
  const visible =
    player && player.width >= 300 && player.top >= 0 &&
    Math.min(player.bottom, innerHeight) - player.top >= MIN_VISIBLE_HEIGHT;
  Object.assign(
    host.style,
    visible
      ? { top: `${player.top + MARGIN}px`, right: `${innerWidth - player.right + MARGIN}px`, bottom: 'auto' }
      : { top: 'auto', right: '24px', bottom: '24px' },
  );
}

function createButton() {
  document.getElementById(HOST_ID)?.remove(); // 插件重新加载前的旧按钮
  const host = document.createElement('div');
  host.id = HOST_ID;
  Object.assign(host.style, { position: 'fixed', zIndex: '2147483000' });

  const root = host.attachShadow({ mode: 'open' });
  root.innerHTML = `
    <style>
      button {
        display: inline-flex; align-items: center; gap: 8px;
        padding: 9px 15px 9px 12px; border: 1px solid rgb(83 252 24 / 55%); border-radius: 999px;
        background: rgb(11 14 15 / 84%); color: #f3f6f8;
        -webkit-backdrop-filter: blur(12px); backdrop-filter: blur(12px);
        font: 600 13px/1.2 system-ui, sans-serif; cursor: pointer;
        box-shadow: 0 8px 24px rgb(0 0 0 / 42%);
        transition: background 200ms, color 200ms, border-color 200ms;
      }
      svg { width: 15px; height: 15px; color: #53fc18; transition: color 200ms; }
      button:hover { background: #53fc18; border-color: #53fc18; color: #061003; }
      button:hover svg { color: inherit; }
      button:focus-visible { outline: 2px solid #53fc18; outline-offset: 3px; }
      @media (prefers-reduced-motion: reduce) { button, svg { transition: none; } }
    </style>
    <button type="button">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3"
        stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3" />
      </svg>
      <span></span>
    </button>`;
  root.querySelector('span')!.textContent = t('download');
  return { host, button: root.querySelector('button')! };
}
