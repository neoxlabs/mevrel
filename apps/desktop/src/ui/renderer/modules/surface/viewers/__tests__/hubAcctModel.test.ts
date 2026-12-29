/* 账号卡额度行 (11-27 晚): 只说还剩多少 / 何时重置; 花了多少不上账号卡 */
import { describe, expect, it } from 'vitest';
import { authModeQuota, planTier, rosterQuota, rowGauge, windowLength, windowsQuota } from '../hubAcctModel';

const acct = { kind: 'account' as const, loggedIn: true, meters: [] };

describe('hubAcctModel', () => {
  it('几个窗口取最紧的剩余, 悬停列全部', () => {
    const q = windowsQuota([
      { label: '5 小时', usedPercent: 30, resetsAt: null },
      { label: '本周', usedPercent: 82, resetsAt: null },
    ], true)!;
    expect(q.value).toBe('18');
    expect(q.unit).toBe('%');
    expect(q.tone).toBe('warn');
    expect(q.detail).toHaveLength(2);
  });

  it('WorkBuddy 积分: 主数字是剩余积分, 不是 0%', () => {
    const { quota } = authModeQuota(acct, { ok: true, kind: 'credits', remaining: 1993.08, total: 2000, used: 6.92, groups: [{ kind: 'base', name: '套餐', total: 500, used: 6.92, remaining: 493.08 }], plan: '体验版' }, false, true);
    expect(quota?.value).toBe('1,993');
    expect(quota?.unit).toBe('积分');
    expect(quota?.foot).toBe('体验版');
  });

  it('余额不到 1 块标红; 不出「累计已用」这类花费', () => {
    const { quota } = authModeQuota({ ...acct, kind: 'apiKey' }, { ok: true, kind: 'balance', currency: 'USD', available: 0.58 }, true, true);
    expect(quota?.value).toBe('$0.58');
    expect(quota?.tone).toBe('hot');
    expect(JSON.stringify(quota)).not.toMatch(/已用|花费/);
  });

  it('没登录 / 查不到 / 没公开额度 都有一句话, 不留空', () => {
    expect(authModeQuota({ ...acct, loggedIn: false }, undefined, false, true).hint).toBe('登录后可见');
    expect(authModeQuota(acct, { ok: false, error: '登录过期, 请重新登录' }, false, true).quota?.value).toBe('登录过期');
    expect(authModeQuota(acct, undefined, false, true)).toEqual({ quota: null, hint: '这家没有公开额度' });
    expect(authModeQuota(acct, undefined, true, true).hint).toBe('正在查…');
  });

  it('总览那一份: 积分 > 余额 > 窗口 > 一句提示', () => {
    expect(rosterQuota({ usedPercent: null, resetsAt: null, windows: [], credits: { remaining: 5, total: 2000 } }, true).quota?.tone).toBe('hot');
    expect(rosterQuota({ usedPercent: null, resetsAt: null, windows: [], balance: { currency: 'CNY', amount: 12.5 } }, true).quota?.value).toBe('¥12.50');
    expect(rosterQuota({ usedPercent: null, resetsAt: null, windows: [], hint: '用一次后显示' }, true)).toEqual({ quota: null, hint: '用一次后显示' });
  });
});

describe('rowGauge (列表 ④ 迷你仪表)', () => {
  const NOW = 1_800_000_000_000;
  it('窗口: 取最紧那个, 算时间过了多少', () => {
    const g = rowGauge({ usedPercent: 77, resetsAt: null, windows: [
      { label: '5 小时', usedPercent: 77, resetsAt: NOW + 3 * 3_600_000 },
      { label: '本周', usedPercent: 39, resetsAt: NOW + 4 * 86_400_000 },
    ] }, true, NOW);
    expect(g).toEqual({ kind: 'window', left: 23, elapsed: 0.4, tone: undefined });
  });
  it('窗口长度: 主进程给的优先, 否则按名字猜', () => {
    expect(windowLength({ label: '额度', windowMinutes: 300 })).toBe(300);
    expect(windowLength({ label: '本周' })).toBe(10080);
    expect(windowLength({ label: 'Pro · 5h' })).toBe(300);
    expect(windowLength({ label: '额度' })).toBeNull();
  });
  it('积分: 每个包一段', () => {
    const g = rowGauge({ usedPercent: null, resetsAt: null, credits: { remaining: 1993, total: 2000 }, windows: [{ label: '赠送', usedPercent: 1.4, resetsAt: null }, { label: '月包', usedPercent: 0, resetsAt: null }] }, true, NOW);
    expect(g.kind).toBe('credits');
    if (g.kind === 'credits') { expect(g.left).toBe(100); expect(g.packs).toEqual([0.986, 1]); }
  });
  it('余额: 不到 1 块标红', () => {
    expect(rowGauge({ usedPercent: null, resetsAt: null, balance: { currency: 'CNY', amount: 0 }, windows: [] }, true, NOW)).toEqual({ kind: 'money', text: '¥0.00', low: true });
  });
  it('查不到: 给原因', () => {
    expect(rowGauge({ usedPercent: null, resetsAt: null, windows: [], hint: '中转站没开余额接口' }, true, NOW)).toEqual({ kind: 'none', hint: '中转站没开余额接口' });
  });
});

describe('planTier', () => {
  it.each([['Free', 'free'], ['免费档', 'free'], ['体验版', 'free'], ['Max 20×', 'paid'], ['Plus', 'paid'], ['GLM Coding Pro', 'paid'], ['Claude 订阅', 'paid'], ['ZCode Start Plan', 'paid']])('%s → %s', (s, t) => {
    expect(planTier(s)).toBe(t);
  });
  it.each(['relay-h', 'a6', 'Google', 'DeepSeek 官方账号', 'Promax 中转'])('%s 不是套餐', (s) => expect(planTier(s)).toBeNull());
});
