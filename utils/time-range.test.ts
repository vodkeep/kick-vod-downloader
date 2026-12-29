import { describe, expect, it } from 'vitest';
import type { Segment } from './m3u8';
import { formatClock, moveRangeEnd, parseClock, selectSegments, toFileName } from './time-range';

function segmentsOf(durations: number[]): Segment[] {
  let start = 0;
  return durations.map((duration, i) => {
    const segment = { url: `${i}`, start, duration };
    start += duration;
    return segment;
  });
}
const pick = (segments: Segment[], from: number, to: number) => selectSegments(segments, from, to).map((s) => s.url);

describe('selectSegments', () => {
  const segments = segmentsOf([10, 10, 10, 4.918]);

  it('全选、边界对齐、边界不对齐', () => {
    expect(pick(segments, 0, 34.918)).toEqual(['0', '1', '2', '3']);
    expect(pick(segments, 10, 20)).toEqual(['1']);
    expect(pick(segments, 9, 21)).toEqual(['0', '1', '2']);
  });

  it('最后一片较短', () => {
    expect(pick(segments, 30, 35)).toEqual(['3']);
    expect(pick(segments, 34, 34.918)).toEqual(['3']);
  });

  it('范围为空或超出总时长', () => {
    expect(pick(segments, 20, 20)).toEqual([]);
    expect(pick(segments, 40, 50)).toEqual([]);
  });

  it('分片长度不固定时按实际起止时间计算，而不是除以 10', () => {
    const varied = segmentsOf([12.466, 12.084, 11.3, 10]);
    expect(pick(varied, 20, 30)).toEqual(['1', '2']);
  });

  it('恰好落在累加边界上时不会因浮点误差多带一片', () => {
    const many = segmentsOf(Array<number>(1000).fill(10.1));
    expect(pick(many, many[500]!.start, many[600]!.start)).toHaveLength(100);
    expect(pick(many, 5050, 6060)).toHaveLength(100);
  });
});

describe('时间与文件名', () => {
  it('时间格式互转', () => {
    expect(formatClock(32659.334)).toBe('9:04:19');
    expect(formatClock(65)).toBe('1:05');
    expect(parseClock('9:04:19')).toBe(32659);
    expect(parseClock('90')).toBe(90);
    expect(parseClock('1:2:3:4')).toBeNull();
    expect(parseClock('abc')).toBeNull();
  });

  it('文件名去掉非法字符，保留表情，过长时截断', () => {
    expect(toFileName('👁️ LIVE: a/b\\c? <x>|"y"*', 'mp4')).toBe('👁️ LIVE a b c x y.mp4');
    expect(toFileName('...', 'ts')).toBe('kick-video.ts');
    expect(toFileName('xQc - .', 'mp4')).toBe('xQc.mp4');
    expect(toFileName('xQc - ???', 'mp4')).toBe('xQc.mp4');
    expect(toFileName('xQc - a-b', 'mp4')).toBe('xQc - a-b.mp4');
    expect([...toFileName('长'.repeat(300), 'mp4')]).toHaveLength(104);
  });
});

describe('moveRangeEnd', () => {
  it.each([34.918, 42, 123, 600.4, 600.5])('总时长 %s 秒：两端都拖得到头，任何位置都选得到分片', (duration) => {
    const max = Math.round(duration);
    const segments = segmentsOf([...Array<number>(Math.floor(duration / 10)).fill(10), duration % 10]);
    const whole = { from: 0, to: max };
    expect(moveRangeEnd({ from: 0, to: 1 }, 'to', max, max)).toEqual(whole);
    expect(moveRangeEnd(whole, 'from', max, max)).toEqual({ from: max - 1, to: max });
    for (let value = 0; value <= max; value++) {
      for (const next of [moveRangeEnd(whole, 'from', value, max), moveRangeEnd(whole, 'to', value, max)]) {
        expect(next.from).toBeLessThan(next.to);
        expect(pick(segments, next.from, next.to === max ? duration : next.to)).not.toEqual([]);
      }
    }
  });

  it('越过另一端时停在 1 秒之外', () => {
    expect(moveRangeEnd({ from: 100, to: 200 }, 'from', 300, 600)).toEqual({ from: 199, to: 200 });
    expect(moveRangeEnd({ from: 100, to: 200 }, 'to', 50, 600)).toEqual({ from: 100, to: 101 });
  });

  it('手动输入的起点等于取整后的总时长时，拖终点会让出 1 秒', () => {
    expect(moveRangeEnd({ from: 600, to: 600 }, 'to', 600, 600)).toEqual({ from: 599, to: 600 });
  });
});
