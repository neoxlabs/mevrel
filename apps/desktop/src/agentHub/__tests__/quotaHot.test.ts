import { describe, expect, it } from 'vitest';
import { hotWindow, newerLimits } from '../quotaHot.js';

const now = 1_000_000;
const w = (usedPercent: number, resetsAt: number | null = now + 3_600_000, windowMinutes: number | null = 300) => ({ usedPercent, resetsAt, windowMinutes });

describe('hotWindow (H-03)', () => {
  it('取没重置的窗口里用得最多的; 到 80% 才算', () => {
    expect(hotWindow({ primary: w(40), secondary: w(86, now + 5e6, 10_080) }, now)).toEqual({ pct: 86, windowMinutes: 10_080, resetsAt: now + 5e6 });
    expect(hotWindow({ primary: w(79.4), secondary: null }, now)).toBeNull();
    expect(hotWindow({ primary: w(80), secondary: null }, now)?.pct).toBe(80);
  });
  it('已经重置过的窗口不算 (旧数据里的 99% 不报)', () => {
    expect(hotWindow({ primary: w(99, now - 1), secondary: w(20) }, now)).toBeNull();
  });
  it('没有重置时间的照算; 超 100 按 100; 没数据 null', () => {
    expect(hotWindow({ primary: w(120, null), secondary: null }, now)?.pct).toBe(100);
    expect(hotWindow(null, now)).toBeNull();
  });
});

describe('newerLimits', () => {
  it('按 .at 取新的, 空的跳过', () => {
    expect(newerLimits({ at: 1, k: 'a' }, null, { at: 3, k: 'b' }, undefined)?.k).toBe('b');
    expect(newerLimits(null, undefined)).toBeNull();
  });
});
