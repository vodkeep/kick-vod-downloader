/** VodKeep 桌面版介绍页的链接。medium 记录用户是在哪个状态下点的 */
export type VodkeepMedium = 'live' | 'expiring' | 'not_found' | 'done';

/** uiLanguage 是浏览器界面语言，官网没有的语言用英文页 */
export function vodkeepUrl(medium: VodkeepMedium, uiLanguage: string): string {
  const locale = /^(es|zh)\b/i.exec(uiLanguage)?.[1]!.toLowerCase() ?? 'en';
  return `https://www.vodkeep.com/${locale}/kick-live-recorder/?utm_source=kick_ext&utm_medium=${medium}`;
}

/** 回放是否在 72 小时内过期。片段不过期，过期时间未知的不算 */
export function isExpiringSoon(media: { kind: 'vod' | 'clip'; expiresAt: number | null }, now = Date.now()): boolean {
  return media.kind === 'vod' && media.expiresAt !== null && media.expiresAt - now <= 72 * 3600 * 1000;
}
