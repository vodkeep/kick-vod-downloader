<script setup lang="ts">
/** 指向 VodKeep 桌面版的次要链接。每个状态最多放一个，下载进行中不放 */
import { browser } from 'wxt/browser';
import { type MessageKey, t } from '@/utils/i18n';
import { type VodkeepMedium, vodkeepUrl } from '@/utils/vodkeep-link';

defineProps<{ medium: VodkeepMedium }>();

const TEXTS: Record<VodkeepMedium, MessageKey> = {
  live: 'vodkeepLive',
  expiring: 'vodkeepExpiring',
  not_found: 'vodkeepNotFound',
  done: 'vodkeepDone',
};
</script>

<template>
  <a :href="vodkeepUrl(medium, browser.i18n.getUILanguage())" target="_blank" rel="noopener">{{ t(TEXTS[medium]) }}</a>
</template>

<style scoped>
a {
  justify-self: start;
  color: var(--muted);
  font-size: 12.5px;
  text-decoration: underline;
  text-decoration-color: var(--line-strong);
  text-underline-offset: 3px;
  transition: color 180ms var(--ease);
}

a:hover {
  color: var(--text);
  text-decoration-color: currentColor;
}
</style>
