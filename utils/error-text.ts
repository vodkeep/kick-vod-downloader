/**
 * 把各种错误翻译成用户看得懂的一句话。
 *
 * 底层只抛带类型的错误，不关心界面语言；它们的 message 是给开发者看的，不直接展示。
 */
import { SegmentError } from './fetch-segment';
import { type MessageKey, t } from './i18n';
import { KickError, type KickErrorKind } from './kick-api';
import { NetworkError } from './scheduler';
import { UnreadableMediaError } from './ts-demux';

const KICK_ERRORS: Record<KickErrorKind, MessageKey> = {
  'not-found': 'errorNotFound',
  'sub-only': 'errorSubOnly',
  network: 'errorNetwork',
  'unexpected-shape': 'errorUnexpected',
};

export function errorText(error: unknown): string {
  if (error instanceof KickError) return t(KICK_ERRORS[error.kind]);
  if (error instanceof UnreadableMediaError) return t('errorUnreadable');
  if (error instanceof DOMException && error.name === 'QuotaExceededError') return t('errorDiskFull');
  return t('errorGeneric', error instanceof Error ? error.name : 'Unknown');
}

/** 出错自动暂停时的说明。用户自己按的暂停没有原因，不走这里 */
export function pausedText(reason: unknown): string {
  if (reason instanceof UnreadableMediaError) return t('statusPausedUnreadable');
  if ((reason instanceof SegmentError || reason instanceof NetworkError) && reason.status) {
    return t('statusPausedError', `HTTP ${reason.status}`);
  }
  return t('statusPausedError', t(reason instanceof NetworkError ? 'reasonConnection' : 'reasonNotVideo'));
}
