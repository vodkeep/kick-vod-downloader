import { expect, it } from 'vitest';
import { isExpiringSoon, vodkeepUrl } from './vodkeep-link';

it.each([
  ['es', 'es'], ['es-419', 'es'], ['zh-CN', 'zh'], ['zh-TW', 'zh'], ['zh', 'zh'],
  ['en-US', 'en'], ['pt-BR', 'en'], ['', 'en'],
])('界面语言 %s 打开 %s 页面', (uiLanguage, locale) => {
  expect(vodkeepUrl('not_found', uiLanguage)).toBe(
    `https://www.vodkeep.com/${locale}/kick-live-recorder/?utm_source=kick_ext&utm_medium=not_found`,
  );
});

it('只有 72 小时内过期的回放才算快过期', () => {
  const now = 1_000_000;
  const limit = now + 72 * 3600 * 1000;
  expect(isExpiringSoon({ kind: 'vod', expiresAt: limit }, now)).toBe(true);
  expect(isExpiringSoon({ kind: 'vod', expiresAt: limit + 1 }, now)).toBe(false);
  expect(isExpiringSoon({ kind: 'vod', expiresAt: null }, now)).toBe(false);
  expect(isExpiringSoon({ kind: 'clip', expiresAt: now }, now)).toBe(false);
});
