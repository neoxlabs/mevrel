import { describe, it, expect, afterEach } from 'vitest';
import { autoCompactThresholdFor } from '../autoCompactThreshold.js';
import { getAutoCompactThreshold } from '../autoCompactGuard.js';

afterEach(() => { delete process.env.NEOX_AUTOCOMPACT_PCT; });

describe('自动压缩触发点 (V-08: 界面和内核同一个数)', () => {
  it('小窗口按绝对预留, 超大窗口(1M)默认封顶 200K 避免长上下文 2x 加价, 极小窗口 60%', () => {
    expect(autoCompactThresholdFor(128_000)).toBe(95_000);
    expect(autoCompactThresholdFor(200_000)).toBe(167_000);
    expect(autoCompactThresholdFor(1_000_000)).toBe(200_000);
    expect(autoCompactThresholdFor(30_000)).toBe(18_000);
    expect(autoCompactThresholdFor(0)).toBe(0);
  });
  it('「占用达到 N%」可显式覆盖默认上限，但不超过 85% 安全线', () => {
    expect(autoCompactThresholdFor(200_000, 50)).toBe(100_000);
    expect(autoCompactThresholdFor(200_000, 99)).toBe(167_000);
    expect(autoCompactThresholdFor(1_000_000, 50)).toBe(500_000);
  });
  it('内核的 getAutoCompactThreshold 就是它 (含环境变量覆盖)', () => {
    for (const w of [30_000, 128_000, 200_000, 400_000, 1_000_000]) expect(getAutoCompactThreshold(w)).toBe(autoCompactThresholdFor(w));
    process.env.NEOX_AUTOCOMPACT_PCT = '50';
    expect(getAutoCompactThreshold(200_000)).toBe(100_000);
  });
});
