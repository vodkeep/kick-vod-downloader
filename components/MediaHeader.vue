<script setup lang="ts">
/** 视频基本信息：封面、频道、标题、时长、直播状态、剩余过期天数 */
import { computed, ref, watch } from 'vue';
import Icon from '@/components/Icon.vue';
import VodkeepLink from '@/components/VodkeepLink.vue';
import { t } from '@/utils/i18n';
import { fetchThumbnail, type KickMedia } from '@/utils/kick-api';
import { formatClock } from '@/utils/time-range';
import { isExpiringSoon } from '@/utils/vodkeep-link';

const props = defineProps<{
  media: KickMedia;
  duration: number;
  /** popup 用：单列、标题最多两行 */
  compact?: boolean;
  /** 快过期时可以带上 VodKeep 链接 */
  showLink?: boolean;
}>();

/** 封面图的 blob 地址。没有封面或加载失败时为空，露出底下的渐变占位 */
const cover = ref('');
function clearCover() {
  URL.revokeObjectURL(cover.value);
  cover.value = '';
}
watch(
  () => props.media.thumbnailUrl,
  async (url, _previous, onCleanup) => {
    let cancelled = false;
    onCleanup(() => {
      cancelled = true;
      clearCover();
    });
    const blob = url ? await fetchThumbnail(url).catch(() => null) : null;
    // 取图期间可能已经卸载（比如点了重试），这时再建 blob 地址就没人释放了
    if (blob && !cancelled) cover.value = URL.createObjectURL(blob);
  },
  { immediate: true },
);

const expiry = computed(() => {
  if (props.media.kind === 'clip' || props.media.expiresAt === null) return null;
  const days = Math.floor((props.media.expiresAt - Date.now()) / 86_400_000);
  if (days < 1) return { text: t('expiresSoon'), urgent: true };
  return { text: days === 1 ? t('expiresInOneDay') : t('expiresInDays', days), urgent: days <= 3 };
});
const expiryUnknown = computed(() => props.media.kind === 'vod' && props.media.expiresAt === null);
</script>

<template>
  <header :class="{ compact }">
    <div class="cover">
      <span class="play"><Icon name="play" :size="18" /></span>
      <img v-if="cover" :src="cover" alt="" @error="clearCover" />
      <span v-if="media.isLive" class="badge live"><i />{{ t('live') }}</span>
      <span v-else-if="media.kind === 'clip'" class="badge">{{ t('clip') }}</span>
      <span v-if="duration" class="clock">{{ formatClock(duration) }}</span>
    </div>

    <div class="info">
      <p class="channel">
        <span class="avatar" aria-hidden="true">{{ [...media.channel][0]?.toUpperCase() }}</span>
        <span class="channel-name">{{ media.channel }}</span>
        <span v-if="expiry" class="pill" :class="{ urgent: expiry.urgent }">
          <Icon name="clock" :size="12" />{{ expiry.text }}
        </span>
        <VodkeepLink v-if="showLink && isExpiringSoon(media)" medium="expiring" />
      </p>
      <h1 :title="media.title">{{ media.title || t('untitled') }}</h1>
      <p v-if="expiryUnknown || (duration && !compact)" class="meta">
        <span v-if="duration && !compact"><Icon name="film" :size="13" />{{ t('duration', formatClock(duration)) }}</span>
        <span v-if="expiryUnknown"><Icon name="clock" :size="13" />{{ t('expiresUnknown') }}</span>
      </p>
    </div>
  </header>
</template>

<style scoped>
header {
  display: grid;
  grid-template-columns: 224px minmax(0, 1fr);
  align-items: center;
  gap: 18px;
  padding: 20px 24px;
  background: linear-gradient(180deg, var(--surface-2), var(--surface));
}

.cover {
  position: relative;
  display: grid;
  place-items: center;
  aspect-ratio: 16 / 9;
  overflow: hidden;
  border-radius: 11px;
  background: var(--cover);
  color: var(--cover-text);
}

.cover img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.play {
  display: grid;
  place-items: center;
  width: 42px;
  height: 42px;
  border-radius: 999px;
  background: var(--cover-scrim);
}

.badge,
.clock {
  position: absolute;
  padding: 2px 7px;
  border-radius: 6px;
  font-size: 11px;
}

.badge {
  top: 8px;
  left: 8px;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  background: var(--accent);
  color: var(--accent-text);
  font-weight: 700;
}

.badge.live {
  background: var(--live);
  color: var(--cover-text);
}

.badge i {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: currentColor;
  animation: pulse 1.6s ease-in-out infinite;
}

@keyframes pulse {
  50% {
    opacity: 0.35;
  }
}

.clock {
  right: 8px;
  bottom: 8px;
  background: var(--cover-scrim);
  font-family: var(--font-mono);
  font-weight: 600;
}

.info {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 8px;
}

.channel {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 8px;
}

.avatar {
  display: grid;
  flex-shrink: 0;
  place-items: center;
  width: 22px;
  height: 22px;
  border-radius: 999px;
  background: var(--accent);
  color: var(--accent-text);
  font-size: 11px;
  font-weight: 800;
}

.channel-name {
  min-width: 0;
  color: var(--muted);
  font-size: 13px;
  font-weight: 600;
  overflow-wrap: anywhere;
}

.pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 9px;
  border: 1px solid var(--line);
  border-radius: 999px;
  background: var(--surface-2);
  color: var(--muted);
  font-size: 11.5px;
  font-weight: 600;
}

.pill.urgent {
  border-color: var(--danger-border);
  background: var(--danger-soft);
  color: var(--danger);
}

h1 {
  font-size: 19px;
  font-weight: 700;
  line-height: 1.3;
  letter-spacing: -0.015em;
  overflow-wrap: anywhere;
}

.meta {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 16px;
  color: var(--muted);
  font-size: 12.5px;
}

.meta span {
  display: inline-flex;
  align-items: baseline;
  gap: 6px;
}

.meta svg {
  align-self: flex-start;
  margin-top: 3px;
}

@media (max-width: 560px) {
  header {
    grid-template-columns: minmax(0, 1fr);
    gap: 12px;
    padding: 16px;
  }

  h1 {
    font-size: 17px;
  }
}

.compact {
  grid-template-columns: minmax(0, 1fr);
  gap: 0;
  padding: 0;
  overflow: hidden;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: var(--surface);
}

.compact .cover {
  aspect-ratio: 5 / 2;
  border-radius: 0;
}

.compact .info {
  gap: 6px;
  padding: 11px 12px 12px;
}

.compact h1 {
  display: -webkit-box;
  overflow: hidden;
  font-size: 13.5px;
  font-weight: 600;
  letter-spacing: 0;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
}
</style>
