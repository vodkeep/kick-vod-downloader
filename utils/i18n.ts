/** 界面文案。所有给用户看的文字都放在 public/_locales/，代码里只写 key。 */
import { browser } from 'wxt/browser';
import type messages from '@/public/_locales/en/messages.json';

export type MessageKey = keyof typeof messages;

export function t(key: MessageKey, ...substitutions: Array<string | number>): string {
  const i18n = browser.i18n as { getMessage(name: string, substitutions: string[]): string };
  return i18n.getMessage(key, substitutions.map(String));
}
