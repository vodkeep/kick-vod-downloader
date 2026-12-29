<script setup lang="ts">
/** 下载管理页：读取视频信息 → 选择选项 → 下载。整个任务都在这个标签页里完成。 */
import { computed, onMounted, shallowRef } from 'vue';
import BrandBar from '@/components/BrandBar.vue';
import DownloadProgress from '@/components/DownloadProgress.vue';
import Icon from '@/components/Icon.vue';
import MediaHeader from '@/components/MediaHeader.vue';
import OptionsForm, { type DownloadOptions } from '@/components/OptionsForm.vue';
import VodkeepLink from '@/components/VodkeepLink.vue';
import { type StartOptions, useDownload } from '@/composables/useDownload';
import { readTarget } from '@/utils/downloads-tab';
import { errorText } from '@/utils/error-text';
import { createMemoryOutput, pickFile } from '@/utils/file-output';
import { t } from '@/utils/i18n';
import { fetchMedia, fetchPlaylist, fetchVariants, KickError, type KickMedia } from '@/utils/kick-api';
import type { MediaPlaylist, Variant } from '@/utils/m3u8';
import { selectSegments, toFileName } from '@/utils/time-range';

/** 同时下载的分片数 */
const DEFAULT_CONCURRENCY = 4;

const target = readTarget(location.search);
const media = shallowRef<KickMedia | null>(null);
const variants = shallowRef<Variant[]>([]);
/** 默认选中的画质：清单能打开的最高一档 */
const defaultVariant = shallowRef<Variant | null>(null);
const playlist = shallowRef<MediaPlaylist | null>(null);
const loadError = shallowRef<unknown>(null);
const download = useDownload();
const { phase } = download;
const isSubOnly = computed(() => loadError.value instanceof KickError && loadError.value.kind === 'sub-only');
const isNotFound = computed(() => loadError.value instanceof KickError && loadError.value.kind === 'not-found');
const showForm = computed(() => phase.value === 'idle' || phase.value === 'preparing');

async function load() {
  if (!target) return;
  loadError.value = null;
  media.value = null;
  try {
    media.value = await fetchMedia(target);
    document.title = media.value.title || t('extName');
    variants.value = await fetchVariants(media.value.masterUrl);
    await loadPlaylist();
  } catch (cause) {
    loadError.value = cause;
  }
}

/** 各档画质的分片切法一致，任何一档的清单都能确定总时长和截取点；某一档打不开就换下一档 */
async function loadPlaylist() {
  const errors: unknown[] = [];
  for (const variant of variants.value) {
    try {
      playlist.value = await fetchPlaylist(variant.url);
      defaultVariant.value = variant;
      return;
    } catch (cause) {
      errors.push(cause);
    }
  }
  // 个别画质 404 不代表视频没了，优先报其他原因
  throw errors.find((cause) => !(cause instanceof KickError && cause.kind === 'not-found')) ?? errors[0];
}

async function prepare(options: DownloadOptions): Promise<StartOptions | null> {
  const item = media.value!;
  const fileName = toFileName([item.channel, item.title].filter(Boolean).join(' - '), options.format);
  // 保存对话框必须紧跟在点击之后弹出，所以放在所有网络请求之前
  const output = item.kind === 'clip'
    ? createMemoryOutput(fileName, options.format)
    : await pickFile(fileName, options.format);
  if (!output) return null;
  // 重新取清单：直播中的回放要包含到此刻为止的内容
  const latest = await fetchPlaylist(options.variant.url).catch(async (cause: unknown) => {
    await output.discard();
    throw cause;
  });
  return {
    title: item.title || t('untitled'),
    segments: selectSegments(latest.segments, options.from, options.to ?? latest.duration),
    format: options.format,
    concurrency: DEFAULT_CONCURRENCY,
    output,
  };
}

onMounted(load);
</script>

<template>
  <main>
    <BrandBar />
    <p v-if="!target" class="callout info"><Icon name="info" />{{ t('errorNoTarget') }}</p>
    <div v-else class="card">
      <!-- 直播、出错、下载中和下载完成时不放过期提示的链接：这些状态要么有自己的链接，要么不该有 -->
      <MediaHeader
        v-if="media"
        :media="media"
        :duration="playlist?.duration ?? media.duration"
        :show-link="showForm && !loadError && !media.isLive"
      />

      <div class="body">
        <template v-if="loadError">
          <p class="callout error" role="alert"><Icon :name="isSubOnly ? 'lock' : 'warning'" />{{ errorText(loadError) }}</p>
          <!-- 视频信息已读到（media 有值）时，后面的清单失败都值得重试 -->
          <button
            v-if="media || !(loadError instanceof KickError && ['sub-only', 'not-found'].includes(loadError.kind))"
            type="button"
            @click="load"
          >
            {{ t('retry') }}
          </button>
          <VodkeepLink v-if="isNotFound" medium="not_found" />
        </template>
        <p v-else-if="!playlist" class="loading" role="status">{{ t('loading') }}</p>

        <template v-else-if="media && defaultVariant">
          <div v-if="media.isLive && showForm" class="notice">
            <p class="callout"><Icon name="warning" />{{ t('liveNotice') }}</p>
            <VodkeepLink medium="live" />
          </div>
          <!-- 用 v-show 保留用户选过的画质和时间段，下载结束后可以直接改了再下 -->
          <OptionsForm
            v-show="showForm"
            :variants="variants"
            :default-variant="defaultVariant"
            :preparing="phase === 'preparing'"
            :segments="playlist.segments"
            :duration="playlist.duration"
            :show-range="media.kind === 'vod'"
            @save="(options) => download.start(() => prepare(options))"
          />
          <DownloadProgress v-if="!showForm" :download="download" :is-clip="media.kind === 'clip'" />
        </template>
      </div>
    </div>
  </main>
</template>

<style scoped>
main {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 14px;
  max-width: 820px;
  margin: 0 auto;
  padding: 18px 20px 32px;
}

/* 顶部的品牌绿环境光 */
main::before {
  content: '';
  position: fixed;
  inset: 0;
  z-index: -1;
  background: radial-gradient(680px 360px at 50% -10%, var(--accent-soft), transparent 72%);
  pointer-events: none;
}

.card {
  overflow: hidden;
  border: 1px solid var(--line);
  border-radius: var(--r-card);
  background: var(--surface);
  box-shadow: var(--shadow-card);
}

.body {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 20px;
  padding: 22px 24px 24px;
}

.card > header + .body {
  border-top: 1px solid var(--line);
}

.notice {
  display: grid;
  gap: 8px;
}

.body > button {
  justify-self: start;
}

@media (max-width: 560px) {
  main {
    padding: 12px;
  }

  .body {
    padding: 16px;
  }
}
</style>
