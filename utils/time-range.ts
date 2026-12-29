/**
 * 用户选的时间段 ↔ 分片区间，以及时间的显示和输入。
 */
import type { Segment } from './m3u8';

/**
 * 选出与 [from, to) 有重叠的分片。
 *
 * 只能按整片取，所以实际范围会向两侧扩到分片边界。分片长度以播放列表为准：
 * Kick 名义上每片 10 秒，实测在 10 到 12.5 秒之间浮动，不能直接用秒数除以 10。
 */
export function selectSegments(segments: Segment[], from: number, to: number): Segment[] {
  // 留 1 毫秒容差，避免浮点累加误差让恰好落在边界上的时间多带进一片
  const epsilon = 0.001;
  return segments.filter(
    (segment) => segment.start + segment.duration > from + epsilon && segment.start < to - epsilon,
  );
}

/** 由码率估算文件大小（字节） */
export function estimateBytes(bandwidth: number, seconds: number): number {
  return (bandwidth * seconds) / 8;
}

/** 12345 → "3:25:45"，不足一小时显示 "25:45" */
export function formatClock(totalSeconds: number): string {
  const seconds = Math.max(0, Math.round(totalSeconds));
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = String(seconds % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

/** "1:02:03" / "62:03" / "90" → 秒；格式不对返回 null */
export function parseClock(text: string): number | null {
  const trimmed = text.trim();
  if (!/^\d+(:\d{1,2}){0,2}$/.test(trimmed)) return null;
  return trimmed.split(':').reduce((total, part) => total * 60 + Number(part), 0);
}

/**
 * 拖动时间轴的一端，返回新的起止整数秒。
 * 两端至少隔 1 秒：时间按整秒显示和提交，相等就成了空范围。
 */
export function moveRangeEnd(
  current: { from: number; to: number },
  end: 'from' | 'to',
  value: number,
  max: number,
): { from: number; to: number } {
  if (end === 'from') return { from: Math.max(0, Math.min(value, current.to - 1)), to: current.to };
  const from = Math.min(current.from, max - 1);
  return { from, to: Math.min(max, Math.max(value, from + 1)) };
}

export function formatBytes(bytes: number): string {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  if (bytes >= 1e6) return `${Math.round(bytes / 1e6)} MB`;
  return `${Math.max(1, Math.round(bytes / 1e3))} KB`;
}

/** 去掉文件系统不允许的字符并限制长度。标题只有标点时，结尾剩下的连接符也一并去掉 */
export function toFileName(title: string, extension: string): string {
  const base = title
    .replace(/[\\/:*?"<>|~\p{Cc}\p{Cf}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const short = [...base].slice(0, 100).join('').replace(/^[.\s]+|[-.\s]+$/g, '');
  return `${short || 'kick-video'}.${extension}`;
}
