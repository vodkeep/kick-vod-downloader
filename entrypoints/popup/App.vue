<script setup lang="ts">
/** 工具栏弹窗：当前页面的视频、进行中的任务。下载不在这里进行，弹窗一失焦就会被关掉。 */
import { computed, onMounted, ref, shallowRef } from 'vue';
import { browser } from 'wxt/browser';
import BrandBar from '@/components/BrandBar.vue';
import Icon from '@/components/Icon.vue';
import MediaHeader from '@/components/MediaHeader.vue';
import { focusDownloadsTab, listTasks, openDownloadsTab, type TaskSummary } from '@/utils/downloads-tab';
import { errorText } from '@/utils/error-text';
import { t } from '@/utils/i18n';
import { fetchMedia, KickError, type KickMedia, type KickTarget, parseKickPage } from '@/utils/kick-api';

const target = shallowRef<KickTarget | null>(null);
const media = shallowRef<KickMedia | null>(null);
const loadError = shallowRef<unknown>(null);
const tasks = shallowRef<TaskSummary[]>([]);
const ready = ref(false);
const isSubOnly = computed(() => loadError.value instanceof KickError && loadError.value.kind === 'sub-only');
/** 品牌栏上的状态胶囊。还在读取或读取失败时不显示 */
const status = computed(() => {
  if (isSubOnly.value) return { dot: 'danger', text: t('popupLocked') };
  if (tasks.value.length) return { dot: '', text: t('popupActive', tasks.value.length) };
  return ready.value && (media.value || !target.value) ? { dot: '', text: t('popupReady') } : null;
});

onMounted(async () => {
  void listTasks().then((list) => (tasks.value = list));
  // 有 kick.com 的站点权限，所以读得到它的地址；其他网站的地址读不到，按"不是 Kick"处理
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  target.value = parseKickPage(tab?.url ?? '');
  ready.value = true;
  if (!target.value) return;
  try {
    media.value = await fetchMedia(target.value);
  } catch (cause) {
    loadError.value = cause;
  }
});

async function open() {
  await openDownloadsTab(target.value!);
  window.close();
}

async function focusTask(tabId: number) {
  if (await focusDownloadsTab(tabId)) window.close();
  else tasks.value = await listTasks(); // 刚被关掉，刷新列表
}
</script>

<template>
  <main>
    <BrandBar class="bar">
      <span v-if="status" class="status"><span class="dot" :class="status.dot" />{{ status.text }}</span>
    </BrandBar>

    <div v-if="ready" class="body">
      <p v-if="!target" class="callout info"><Icon name="info" />{{ t('errorNoTarget') }}</p>
      <template v-else>
        <MediaHeader v-if="media" :media="media" :duration="media.duration" compact />
        <p v-else-if="loadError" class="callout error">
          <Icon :name="isSubOnly ? 'lock' : 'warning'" />{{ errorText(loadError) }}
        </p>
        <p v-else class="loading">{{ t('loading') }}</p>
        <button v-if="!loadError" class="primary" type="button" @click="open">
          <Icon name="download" />{{ t('openDownloader') }}
        </button>
      </template>

      <section v-if="tasks.length">
        <h2>{{ t('activeDownloads') }}</h2>
        <button v-for="task in tasks" :key="task.tabId" class="task" type="button" @click="focusTask(task.tabId)">
          <span class="dot" :class="{ warn: task.paused }" />
          <span class="title">{{ task.title }}</span>
          <strong :class="{ paused: task.paused }">
            {{ task.paused ? `${t('statusPaused')} ` : '' }}{{ task.percent }}%
          </strong>
          <span class="track" :class="{ warn: task.paused }"><span :style="{ width: `${task.percent}%` }" /></span>
        </button>
      </section>
    </div>
  </main>
</template>

<style scoped>
main {
  width: 340px;
}

.bar {
  padding: 10px 12px 10px 16px;
  border-bottom: 1px solid var(--line);
  background: var(--surface);
  font-size: 13px;
}

.status {
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  gap: 6px;
  padding: 3px 9px;
  border-radius: 999px;
  background: var(--surface-2);
  color: var(--muted);
  font-size: 11px;
  font-weight: 600;
}

.body,
section {
  display: grid;
  /* 轨道最小宽度默认是内容宽度，长标题会把整个弹窗撑宽 */
  grid-template-columns: minmax(0, 1fr);
}

.body {
  gap: 12px;
  padding: 14px 16px 16px;
}

section {
  gap: 8px;
}

h2 {
  color: var(--muted);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}

.task {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  gap: 8px;
  padding: 10px 12px 12px;
  border-color: var(--line);
  background: var(--surface);
  font-size: 12.5px;
  text-align: left;
}

.title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.task strong {
  font: 600 11.5px/1.5 var(--font-mono);
}

.task .paused {
  color: var(--warn);
}

.task .track {
  grid-column: 1 / -1;
}
</style>
