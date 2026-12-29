import { describe, it, expect } from 'vitest';
import { nextRunMs } from '../nextRun';

const at = (y: number, mo: number, d: number, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi).getTime();

describe('定时任务 · 下次触发', () => {
  it('每天 9:00: 当天过了就是明天', () => {
    expect(nextRunMs('0 9 * * *', at(2026, 12, 3, 10))).toBe(at(2026, 12, 4, 9));
    expect(nextRunMs('0 9 * * *', at(2026, 12, 3, 8, 30))).toBe(at(2026, 12, 3, 9));
  });
  it('每周五 17:00 (2026-12-03 是周四)', () => {
    expect(nextRunMs('0 17 * * 5', at(2026, 12, 3, 12))).toBe(at(2026, 12, 4, 17));
  });
  it('工作日 / 每 15 分钟 / 每月 1 号', () => {
    expect(nextRunMs('30 8 * * 1-5', at(2026, 12, 4, 9))).toBe(at(2026, 12, 7, 8, 30)); /* 周五过了 → 下周一 */
    expect(nextRunMs('*/15 * * * *', at(2026, 12, 3, 10, 1))).toBe(at(2026, 12, 3, 10, 15));
    expect(nextRunMs('0 10 1 * *', at(2026, 12, 3))).toBe(at(2027, 1, 1, 10));
  });
  it('认不出返回 null', () => {
    expect(nextRunMs('nonsense')).toBeNull();
    expect(nextRunMs('61 * * * *')).toBeNull();
  });
});
