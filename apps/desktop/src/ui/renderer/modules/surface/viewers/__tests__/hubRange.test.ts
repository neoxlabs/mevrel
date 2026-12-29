import { describe, expect, it } from 'vitest';
import { previousRange, rangeBounds, rangeDays, rangeLabel, rangeQuery } from '../hubRange';

const NOW = new Date(2026, 10, 28, 15, 0).getTime();
const day = (m: number, d: number) => new Date(2026, m - 1, d).getTime();

describe('hubRange', () => {
  it('常用范围含今天, 不带 end', () => {
    expect(rangeQuery({ preset: '7d' }, NOW)).toEqual({ days: 7 });
    expect(rangeQuery({ preset: 'today' }, NOW)).toEqual({ days: 1 });
    expect(rangeQuery({ preset: 'month' }, NOW)).toEqual({ days: 28 });
  });
  it('昨天 / 上月结束在过去, 带 end', () => {
    expect(rangeQuery({ preset: 'yesterday' }, NOW)).toEqual({ days: 1, end: day(11, 27) });
    expect(rangeQuery({ preset: 'lastMonth' }, NOW)).toEqual({ days: 31, end: day(10, 31) });
  });
  it('自定义: 顺序反了也认, 超过今天截到今天, 最多 90 天', () => {
    expect(rangeBounds({ preset: 'custom', from: day(11, 15), to: day(11, 2) }, NOW)).toEqual({ from: day(11, 2), to: day(11, 15) });
    expect(rangeBounds({ preset: 'custom', from: day(11, 20), to: day(12, 5) }, NOW).to).toBe(day(11, 28));
    expect(rangeDays({ preset: 'custom', from: day(1, 1), to: day(11, 28) }, NOW)).toBe(90);
  });
  it('上一段同样长, 紧挨在前', () => {
    expect(previousRange({ preset: 'custom', from: day(11, 2), to: day(11, 15) }, NOW)).toEqual({ from: day(10, 19), to: day(11, 1) });
  });
  it('按钮字', () => {
    expect(rangeLabel({ preset: '30d' }, true, NOW)).toBe('近 30 天');
    expect(rangeLabel({ preset: 'custom', from: day(11, 2), to: day(11, 15) }, true, NOW)).toBe('11/2 – 11/15');
    expect(rangeLabel({ preset: 'custom', from: day(11, 9), to: day(11, 9) }, true, NOW)).toBe('11/9');
  });
});
