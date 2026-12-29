<script setup lang="ts">
/** 下载选项：画质、时间段、格式 */
import { computed, ref, watch } from 'vue';
import Icon from '@/components/Icon.vue';
import type { OutputFormat } from '@/utils/download-job';
import { t } from '@/utils/i18n';
import type { Segment, Variant } from '@/utils/m3u8';
import { estimateBytes, formatBytes, formatClock, moveRangeEnd, parseClock, selectSegments } from '@/utils/time-range';

export interface DownloadOptions {
  variant: Variant;
  from: number;
  /** null 表示一直到结尾。直播中的回放据此取到开始下载那一刻 */
  to: number | null;
  format: OutputFormat;
}

const props = defineProps<{
  variants: Variant[];
  defaultVariant: Variant;
  segments: Segment[];
  duration: number;
  showRange: boolean;
  /** 已点保存、正在选文件或取清单 */
  preparing: boolean;
}>();
const emit = defineEmits<{ save: [options: DownloadOptions] }>();

const variant = ref(props.defaultVariant);
const format = ref<OutputFormat>('mp4');
const startText = ref('');
const endText = ref('');
const resetRange = () => {
  startText.value = formatClock(0);
  endText.value = formatClock(props.duration);
};
watch(() => props.duration, resetRange, { immediate: true });

/** 总时长取整到秒，和文本框显示的一致。滑块、轨道和选区条都以它为满刻度 */
const maxSeconds = computed(() => Math.round(props.duration));

/** 实际会保存的范围，已对齐到分片边界；输入不合法时为 null */
const range = computed(() => {
  const from = parseClock(startText.value);
  const to = parseClock(endText.value);
  if (from === null || to === null || from >= to) return null;
  // 显示的时间取整到秒，原样提交时要算作"到结尾"，不能丢掉最后不足一秒的部分
  const untilEnd = to >= maxSeconds.value;
  const selected = selectSegments(props.segments, from, untilEnd ? props.duration : to);
  if (!selected.length) return null;
  const last = selected.at(-1)!;
  const start = selected[0]!.start;
  const end = last.start + last.duration;
  return { from, to: untilEnd ? null : to, start, end, isWhole: from === 0 && untilEnd };
});
/** 滑块和选区条的位置：跟着文本框走，输入不合法时停在上一个合法的位置 */
const slider = computed<{ from: number; to: number }>((previous) =>
  range.value
    ? { from: range.value.from, to: range.value.to ?? maxSeconds.value }
    : previous ?? { from: 0, to: maxSeconds.value },
);
const percentOf = (time: number) => `${(time / maxSeconds.value) * 100}%`;

/** 拖动滑块时改写两个文本框；越过另一端时把滑块按回去 */
function dragTo(event: Event, end: 'from' | 'to') {
  const input = event.target as HTMLInputElement;
  const next = moveRangeEnd(slider.value, end, Number(input.value), maxSeconds.value);
  startText.value = formatClock(next.from);
  endText.value = formatClock(next.to);
  input.value = String(next[end]);
}
const seconds = computed(() => (range.value ? range.value.end - range.value.start : 0));

function submit() {
  if (!range.value) return;
  emit('save', { variant: variant.value, from: range.value.from, to: range.value.to, format: format.value });
}
</script>

<template>
  <form @submit.prevent="submit">
    <fieldset>
      <legend class="label"><Icon name="film" :size="13" />{{ t('quality') }}</legend>
      <div class="qualities">
        <label v-for="item in variants" :key="item.url" class="option">
          <input v-model="variant" class="sr-only" type="radio" name="quality" :value="item" />
          <span class="resolution">
            {{ item.height ? `${item.height}p` : t('originalQuality') }}<span v-if="item.frameRate" class="fps">{{ item.frameRate }}</span>
          </span>
          <span class="size">{{ range ? t('approxSize', formatBytes(estimateBytes(item.bandwidth, seconds))) : '–' }}</span>
        </label>
      </div>
    </fieldset>

    <div v-if="showRange" role="group" aria-labelledby="range-label">
      <div class="range-head">
        <span id="range-label" class="label"><Icon name="scissors" :size="13" />{{ t('timeRange') }}</span>
        <button class="ghost" type="button" :disabled="range?.isWhole" @click="resetRange">{{ t('rangeReset') }}</button>
      </div>
      <div class="trimmer">
        <div class="timeline">
          <div :style="{ left: percentOf(slider.from), right: percentOf(maxSeconds - slider.to) }" />
        </div>
        <div class="sliders">
          <label>
            <span>{{ t('rangeStart') }}</span><span>{{ formatClock(slider.from) }}</span>
            <input
              type="range"
              min="0"
              :max="maxSeconds"
              step="1"
              :value="slider.from"
              :style="{ '--filled': percentOf(slider.from) }"
              :aria-label="t('rangeStart')"
              :aria-valuetext="formatClock(slider.from)"
              @input="dragTo($event, 'from')"
            />
          </label>
          <label>
            <span>{{ t('rangeEnd') }}</span><span>{{ formatClock(slider.to) }}</span>
            <input
              type="range"
              min="0"
              :max="maxSeconds"
              step="1"
              :value="slider.to"
              :style="{ '--filled': percentOf(slider.to) }"
              :aria-label="t('rangeEnd')"
              :aria-valuetext="formatClock(slider.to)"
              @input="dragTo($event, 'to')"
            />
          </label>
        </div>
        <div class="times">
          <input
            v-model="startText"
            type="text"
            autocomplete="off"
            :aria-label="t('rangeStart')"
            :aria-invalid="!range"
            aria-describedby="range-help"
          />
          <span class="arrow" aria-hidden="true">→</span>
          <input
            v-model="endText"
            type="text"
            autocomplete="off"
            :aria-label="t('rangeEnd')"
            :aria-invalid="!range"
            aria-describedby="range-help"
          />
          <p id="range-help" :class="{ invalid: !range }" aria-live="polite">
            <template v-if="!range">{{ t('rangeInvalid') }}</template>
            <template v-else-if="!range.isWhole">
              {{ t('rangeActual', formatClock(range.start), formatClock(range.end), formatClock(seconds)) }}
            </template>
          </p>
        </div>
      </div>
    </div>

    <fieldset>
      <legend class="label"><Icon name="drive" :size="13" />{{ t('format') }}</legend>
      <div class="formats">
        <label class="option">
          <input v-model="format" class="sr-only" type="radio" name="format" value="mp4" />
          <strong>MP4</strong><span class="note">{{ t('formatMp4') }}</span>
        </label>
        <label class="option">
          <input v-model="format" class="sr-only" type="radio" name="format" value="ts" />
          <strong>TS</strong><span class="note">{{ t('formatTs') }}</span>
        </label>
      </div>
    </fieldset>

    <footer>
      <p><Icon name="info" :size="14" />{{ t('saveHint') }}</p>
      <button class="primary" type="submit" :disabled="!range || preparing">
        <Icon name="download" />{{ t(preparing ? 'preparing' : 'save') }}
      </button>
    </footer>
  </form>
</template>

<style scoped>
form {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 20px;
}

fieldset {
  min-width: 0;
}

.label {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--muted);
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.03em;
  text-transform: uppercase;
}

legend {
  margin-bottom: 9px;
}

/* ---- 单选卡片：画质、格式 ---- */

.qualities {
  display: grid;
  /* 卡片内容区正好排下 5 列，窄屏自动变 2 列 */
  grid-template-columns: repeat(auto-fit, minmax(124px, 1fr));
  gap: 8px;
}

.option {
  position: relative;
  display: grid;
  align-content: start;
  gap: 3px;
  padding: 10px 12px;
  border: 1px solid var(--line);
  border-radius: var(--r-ctrl);
  background: var(--surface-2);
  cursor: pointer;
  transition: background 170ms var(--ease), border-color 170ms var(--ease);
}

.option:hover {
  border-color: var(--line-strong);
  background: var(--surface-hover);
}

.option:has(:checked) {
  border-color: var(--accent-border);
  background: var(--accent-soft);
  box-shadow: inset 0 0 0 1px var(--accent-border);
}

.resolution {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 15px;
  font-weight: 700;
}

.fps {
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--line);
  color: var(--muted);
  font: 600 10.5px/1.5 var(--font-mono);
}

:checked ~ .resolution .fps {
  background: var(--accent);
  color: var(--accent-text);
}

.size {
  color: var(--muted);
  font: 11.5px/1.5 var(--font-mono);
}

.note {
  color: var(--muted);
  font-size: 11.5px;
  line-height: 1.3;
}

/* ---- 时间段 ---- */

.range-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
}

.trimmer {
  display: grid;
  gap: 12px;
  padding: 14px 16px;
  border: 1px solid var(--line);
  border-radius: var(--r-ctrl);
  background: var(--surface-2);
}

.timeline {
  position: relative;
  height: 34px;
  overflow: hidden;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: repeating-linear-gradient(90deg, var(--line) 0 1px, transparent 1px 24px), var(--bg);
}

.timeline > div {
  position: absolute;
  inset-block: 0;
  min-width: 2px;
  /* 只是预览，边线画淡一点，免得看起来像能拖的手柄 */
  border-inline: 1px solid var(--accent-border);
  background: var(--accent-soft);
}

.sliders {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.sliders label {
  display: grid;
  grid-template-columns: 1fr auto;
  gap: 4px;
  color: var(--muted);
  font-size: 11.5px;
  font-weight: 600;
}

.sliders span + span {
  font-family: var(--font-mono);
}

.sliders input {
  grid-column: 1 / -1;
  width: 100%;
  height: 16px;
  margin: 0;
  border-radius: 999px;
  /* 自己画轨道：用 accent-color 时 Chrome 会在浅色主题里把轨道换成黑色 */
  appearance: none;
  background:
    linear-gradient(90deg, var(--accent) var(--filled), var(--line-strong) var(--filled))
    center / 100% 5px no-repeat;
  cursor: pointer;
}

.sliders input::-webkit-slider-thumb {
  width: 16px;
  height: 16px;
  border: 3px solid var(--surface);
  border-radius: 999px;
  appearance: none;
  background: var(--accent);
  box-shadow: 0 0 0 1px var(--accent-border), var(--shadow-pop);
}

.times {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 10px;
}

.times input {
  width: 108px;
  padding: 7px 11px;
  border: 1px solid var(--line-strong);
  border-radius: 8px;
  background: var(--surface);
  color: var(--text);
  font: 600 13.5px/1.5 var(--font-mono);
}

.times input[aria-invalid='true'] {
  border-color: var(--danger);
}

.arrow {
  color: var(--dim);
}

#range-help {
  flex: 1 1 240px;
  /* 预留两行，拖动时提示出现或消失不会让页面跳动 */
  min-height: 34px;
  align-content: center;
  color: var(--muted);
  font-size: 12px;
  line-height: 17px;
}

#range-help.invalid {
  color: var(--danger);
}

/* ---- 格式 ---- */

.formats {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}

/* ---- 保存 ---- */

footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px 16px;
  padding-top: 16px;
  border-top: 1px solid var(--line);
}

footer p {
  display: flex;
  flex: 1 1 220px;
  gap: 7px;
  color: var(--muted);
  font-size: 12.5px;
}

footer svg {
  margin-top: 2px;
}

footer .primary svg {
  margin-top: 0;
}

.primary {
  min-width: 140px;
}

/* 高对比度模式会抹掉背景、阴影和自定义颜色，选中态改用系统色边框；outline 留给焦点环 */
@media (forced-colors: active) {
  .option:has(:checked) {
    border: 2px solid Highlight;
  }

  /* 滑轨是自己画的，也会被抹掉 */
  .sliders input {
    --accent: Highlight;
    --line-strong: GrayText;
    --surface: Canvas;
    forced-color-adjust: none;
  }
}

@media (max-width: 560px) {
  .sliders {
    grid-template-columns: minmax(0, 1fr);
  }

  .primary {
    flex: 1;
  }
}
</style>
