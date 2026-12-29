<script setup lang="ts">
/** 下载页和 popup 共用的品牌栏：图标、插件名、主题切换。插槽放状态胶囊 */
import Icon from '@/components/Icon.vue';
import { t } from '@/utils/i18n';
import { theme, toggleTheme } from '@/utils/theme';
</script>

<template>
  <div class="brand">
    <span class="mark"><Icon name="download" :size="14" /></span>
    <span class="name">{{ t('extName') }}</span>
    <slot />
    <button class="ghost" type="button" :aria-label="t('toggleTheme')" :title="t('toggleTheme')" @click="toggleTheme">
      <Icon :name="theme === 'dark' ? 'sun' : 'moon'" :size="15" />
    </button>
  </div>
</template>

<style scoped>
.brand {
  display: flex;
  align-items: center;
  gap: 9px;
}

.mark {
  display: grid;
  flex-shrink: 0;
  place-items: center;
  width: 26px;
  height: 26px;
  border-radius: 7px;
  background: var(--accent);
  color: var(--accent-text);
}

.name {
  flex: 1;
  min-width: 0;
  font-weight: 700;
  line-height: 1.2;
  letter-spacing: -0.01em;
  text-wrap: balance;
}

button {
  flex-shrink: 0;
  padding: 6px;
}
</style>
