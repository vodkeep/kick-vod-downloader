<script setup lang="ts">
/** 下载进行中和结束后的状态面板 */
import { computed } from 'vue';
import Icon, { type IconName } from '@/components/Icon.vue';
import VodkeepLink from '@/components/VodkeepLink.vue';
import type { useDownload } from '@/composables/useDownload';
import { errorText, pausedText } from '@/utils/error-text';
import { t } from '@/utils/i18n';
import { formatBytes } from '@/utils/time-range';

const props = defineProps<{ download: ReturnType<typeof useDownload>; isClip: boolean }>();
const { phase, progress, error } = props.download;

/** 需要用户知道原因或结果时的说明；正常下载和用户自己按的暂停只看阶段标签就够了 */
const notice = computed<{ tone: string; icon: IconName; text: string } | null>(() => {
  const reason = props.download.pauseReason();
  switch (phase.value) {
    case 'waiting-network': return { tone: '', icon: 'offline', text: t('statusWaiting') };
    case 'paused': return reason === null ? null : { tone: '', icon: 'warning', text: pausedText(reason) };
    case 'done':
      return { tone: 'success', icon: 'check', text: t(props.isClip ? 'statusDoneClip' : 'statusDone', progress.fileName) };
    case 'failed': return { tone: 'error', icon: 'warning', text: errorText(error.value) };
    default: return null;
  }
});
const label = computed(() => {
  switch (phase.value) {
    case 'waiting-network': return t('statusWaitingShort');
    case 'paused': return t('statusPaused');
    case 'finishing': return t('statusFinishing');
    case 'done': return t('downloaded');
    default: return t('statusRunning');
  }
});
const stalled = computed(() => phase.value === 'waiting-network' || phase.value === 'paused');
const percent = computed(() => Math.floor(progress.percent));
const inProgress = computed(() => ['running', 'waiting-network', 'paused'].includes(phase.value));

function cancel() {
  if (window.confirm(t('cancelConfirm'))) props.download.cancel();
}
</script>

<template>
  <section>
    <div role="status">
      <p v-if="notice" class="callout" :class="notice.tone"><Icon :name="notice.icon" /><span>{{ notice.text }}</span></p>
    </div>

    <template v-if="phase !== 'failed'">
      <div>
        <div class="head">
          <p class="phase" role="status"><span class="dot" :class="{ warn: stalled }" />{{ label }}</p>
          <strong>{{ percent }}<small>%</small></strong>
        </div>
        <div
          class="track"
          :class="{ warn: stalled }"
          role="progressbar"
          :aria-label="t('downloaded')"
          :aria-valuenow="percent"
          aria-valuemin="0"
          aria-valuemax="100"
        >
          <div :style="{ width: `${progress.percent}%` }" />
        </div>
      </div>

      <dl>
        <div>
          <dt><Icon name="drive" :size="13" />{{ t('downloaded') }}</dt>
          <dd>{{ progress.receivedBytes ? formatBytes(progress.receivedBytes) : '–' }}</dd>
        </div>
        <template v-if="inProgress">
          <div>
            <dt><Icon name="zap" :size="13" />{{ t('speed') }}</dt>
            <dd>{{ progress.bytesPerSecond ? `${formatBytes(progress.bytesPerSecond)}/s` : '–' }}</dd>
          </div>
          <div>
            <dt><Icon name="clock" :size="13" />{{ t('remaining') }}</dt>
            <dd>{{ progress.remaining || '–' }}</dd>
          </div>
        </template>
      </dl>
      <p v-if="progress.skipped" class="callout"><Icon name="warning" />{{ t('skippedNotice', progress.skipped) }}</p>
    </template>

    <div v-if="phase !== 'finishing'" class="actions">
      <template v-if="inProgress">
        <button v-if="phase === 'paused'" class="primary" type="button" @click="download.resume()">
          <Icon name="play" />{{ t('resume') }}
        </button>
        <button v-else type="button" @click="download.pause()"><Icon name="pause" />{{ t('pause') }}</button>
        <button v-if="phase !== 'running' && download.canFinishEarly()" type="button" @click="download.finishEarly()">
          {{ t('finishEarly') }}
        </button>
        <button class="danger-ghost" type="button" @click="cancel">{{ t('cancel') }}</button>
      </template>
      <button v-else class="primary" type="button" @click="download.reset()">{{ t('startOver') }}</button>
    </div>
    <VodkeepLink v-if="phase === 'done'" medium="done" />
  </section>
</template>

<style scoped>
section {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 18px;
}

/* 没有说明时不占间距。不能用 display: none，读屏软件会漏读之后出现的内容 */
[role='status']:empty {
  position: absolute;
}

.head {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 12px;
}

.phase {
  display: flex;
  align-items: center;
  gap: 9px;
  font-weight: 600;
}

.head strong {
  font: 700 40px/1 var(--font-mono);
  letter-spacing: -0.04em;
}

small {
  margin-left: 2px;
  color: var(--muted);
  font-size: 20px;
  letter-spacing: 0;
}

.track {
  height: 10px;
  border: 1px solid var(--line);
}

dl {
  display: grid;
  grid-auto-columns: minmax(0, 1fr);
  grid-auto-flow: column;
  gap: 10px;
}

dl > div {
  display: grid;
  gap: 4px;
  padding: 12px 14px;
  border: 1px solid var(--line);
  border-radius: var(--r-ctrl);
  background: var(--surface-2);
}

dt {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--muted);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}

dd {
  font: 700 18px/1.4 var(--font-mono);
}

.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}

@media (max-width: 560px) {
  dl {
    grid-auto-flow: row;
  }

  dl > div {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
}
</style>
