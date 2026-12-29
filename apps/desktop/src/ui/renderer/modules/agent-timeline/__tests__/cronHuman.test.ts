import { describe, expect, it } from 'vitest';
import { cronToHuman } from '../cronHuman';

describe('cronToHuman', () => {
  it('常见周期都说人话', () => {
    expect(cronToHuman('*/10 * * * *', true)).toBe('每 10 分钟');
    expect(cronToHuman('5 * * * *', true)).toBe('每小时第 5 分');
    expect(cronToHuman('0 */2 * * *', true)).toBe('每 2 小时');
    expect(cronToHuman('0 9 * * *', true)).toBe('每天 09:00');
    expect(cronToHuman('0 18 * * 1-5', true)).toBe('工作日 18:00');
    expect(cronToHuman('0 17 * * 5', true)).toBe('每周五 17:00');
    expect(cronToHuman('0 9 15 * *', true)).toBe('每月 15 号 09:00');
    expect(cronToHuman('0 3 1 1 *', true)).toBe('每年 1 月 1 日 03:00');
  });
  it('认不出的原样给', () => {
    expect(cronToHuman('0 9 * 1-3 *', true)).toBe('0 9 * 1-3 *');
  });
});
