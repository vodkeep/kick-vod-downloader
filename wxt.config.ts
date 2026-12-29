import { defineConfig } from 'wxt';

/**
 * WXT 配置 —— manifest.json 里 WXT 推断不出来的部分都在这里。
 *
 * Chrome 和 Edge 共用同一个 MV3 产物（.output/chrome-mv3/）。
 */
export default defineConfig({
  modules: ['@wxt-dev/module-vue'],
  manifest: {
    // 名称和描述随浏览器语言切换，文案在 public/_locales/
    name: '__MSG_extName__',
    description: '__MSG_extDescription__',
    default_locale: 'en',
    // storage：记住主题设置，以及把下载进度同步给 popup
    permissions: ['storage'],
    // 只列 Kick 自己的接口和分片域名。回放子清单在 *.cloudfront.net 上，
    // 它的响应头允许任何来源（ACAO: *），不需要站点权限。
    host_permissions: [
      'https://kick.com/*',
      'https://web.kick.com/*',
      'https://stream.kick.com/*',
      'https://clips.kick.com/*',
    ],
    // runtime.getContexts（查找已打开的下载页）需要 Chrome 116+
    minimum_chrome_version: '116',
  },
});
