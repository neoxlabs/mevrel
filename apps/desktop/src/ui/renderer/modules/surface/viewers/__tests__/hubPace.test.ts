import { describe, expect, it } from 'vitest';
import { paceModel, runwayModel, winPace } from '../HubPace';

describe('runwayModel', () => {
  it('spend per day ignores top-ups; days left = balance / pace', () => {
    /* 8 → 3.4 (花 4.6), 充值到 30.2, 再花到 26.2 (花 4) —— 近 7 天 8 个点 */
    const m = runwayModel([8, 6.9, 5.1, 3.4, 30.2, 28.9, 27.4, 26.2], 26.2);
    expect(m.topups).toEqual([4]);
    expect(m.perDay).toBeCloseTo((4.6 + 4) / 7, 5);
    expect(m.daysLeft).toBeCloseTo(26.2 / ((4.6 + 4) / 7), 5);
  });
  it('today replaced by the live amount; one point = no pace', () => {
    expect(runwayModel([null, null, 5], 4.5).pts).toEqual([{ i: 2, v: 4.5 }]);
    expect(runwayModel(undefined, 3).perDay).toBeNull();
  });
});

describe('winPace', () => {
  const H = 3_600_000;
  it('short window burning faster than time says N× faster', () => {
    /* 5 小时窗口过了 2.1 小时 (42%), 用了 77% → 比时间快 1.8× */
    const p = winPace({ usedPercent: 77, resetsAt: now + 2.9 * H, minutes: 300 }, true, now);
    expect(p.tone).toBe('warn');
    expect(p.text).toBe('比时间快 1.8×');
    expect(Math.round(p.time * 100)).toBe(42);
  });
  it('long window that runs out says which day', () => {
    const p = winPace({ usedPercent: 66, resetsAt: now + 3.5 * 86_400_000, minutes: 10_080 }, true, now);
    expect(p.tone).toBe('warn');
    expect(p.text).toMatch(/^照这个速度周.用完$/);
  });
  it('slow burn lasts to reset; unused says nothing', () => {
    expect(winPace({ usedPercent: 10, resetsAt: now + 3.5 * 86_400_000, minutes: 10_080 }, true, now).text).toBe('够用到重置');
    expect(winPace({ usedPercent: 0, resetsAt: now + 2 * H, minutes: 300 }, true, now).text).toBeNull();
  });
});

const DAY = 86_400_000;
const now = new Date(2026, 10, 28, 12, 0).getTime();

describe('paceModel', () => {
  it('projects remaining at reset from the pace so far', () => {
    /* 一周窗口过了一半, 用了 20% → 到重置约剩 60% */
    const m = paceModel({ usedPercent: 20, resetsAt: now + 3.5 * DAY, minutes: 10_080 }, undefined, now);
    expect(m.remain).toBe(80);
    expect(Math.round(m.projected!)).toBe(60);
    expect(m.emptyAt).toBeNull();
    expect(m.points[0]).toEqual({ t: now - 3.5 * DAY, remain: 100 });
    expect(m.points.at(-1)).toEqual({ t: now, remain: 80 });
  });

  it('gives an empty-by time when the pace runs out before reset', () => {
    const m = paceModel({ usedPercent: 80, resetsAt: now + 3.5 * DAY, minutes: 10_080 }, undefined, now);
    expect(m.projected).toBe(0);
    expect(m.emptyAt).not.toBeNull();
    expect(m.emptyAt!).toBeLessThan(now + 3.5 * DAY);
  });

  it('caps daily peaks at the current usage and never goes back up', () => {
    /* 峰值里混了 5 小时窗口的 90%: 不能超过现在这一窗的 30% */
    const m = paceModel({ usedPercent: 30, resetsAt: now + 3.5 * DAY, minutes: 10_080 }, [null, 10, 90, 5, 30], now);
    const mid = m.points.slice(1, -1).map((p) => p.remain);
    expect(mid).toEqual([90, 70, 70]);
  });

  it('does not project in the first hour', () => {
    const m = paceModel({ usedPercent: 5, resetsAt: now + 7 * DAY - 30 * 60_000, minutes: 10_080 }, undefined, now);
    expect(m.projected).toBeNull();
  });
});
