/**
 * 11-28 晚 Claude 额度现查: 网络闸 (该拦的拦、不该拦的不拦) + 回包解析 + 开关 / 频率 / 状态码。全是假依赖, 不出网。
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { usageGate, parseOAuthUsage, claudeLiveUsage, __resetClaudeLiveUsage, type LiveUsageDeps } from '../claudeLiveUsage.js';

const ok = { country: 'US', ip: '1.2.3.4' };
const base = { egress: ok, lastRunCountry: 'US', deny: [], hasToken: true };

describe('usageGate', () => {
  it('跟平时一致 → 放行', () => expect(usageGate(base).allow).toBe(true));
  it('没登录 / 测不出出口 → 不问', () => {
    expect(usageGate({ ...base, hasToken: false }).allow).toBe(false);
    expect(usageGate({ ...base, egress: null }).allow).toBe(false);
    expect(usageGate({ ...base, egress: { country: null, ip: null } }).allow).toBe(false);
  });
  it('禁止地区 / 只从某国 / 锁 IP 对不上 → 不问, 原因写清楚', () => {
    const d = usageGate({ ...base, deny: ['us'] });
    expect(d.allow).toBe(false);
    if (!d.allow) expect(d.reason).toContain('禁止地区');
    expect(usageGate({ ...base, expectCountry: 'JP' }).allow).toBe(false);
    expect(usageGate({ ...base, lockIp: '9.9.9.9' }).allow).toBe(false);
    expect(usageGate({ ...base, lockIp: '1.2.3.4' }).allow).toBe(true);
  });
  it('出口国家跟上次跑 Claude Code 时不一样 → 不问; 从没跑过 → 不拦', () => {
    const g = usageGate({ ...base, lastRunCountry: 'JP' });
    expect(g.allow).toBe(false);
    if (!g.allow) expect(g.reason).toContain('JP');
    expect(usageGate({ ...base, lastRunCountry: null }).allow).toBe(true);
  });
  it('时区对不上只提醒不拦', () => {
    const g = usageGate({ ...base, timeZone: 'Asia/Shanghai' });
    expect(g.allow).toBe(true);
    expect(g.notes[0]).toContain('Asia/Shanghai');
  });
});

describe('parseOAuthUsage', () => {
  it('5 小时 = primary, 7 天 = secondary; 秒 / 毫秒 / ISO 的重置时间都认', () => {
    const r = parseOAuthUsage({ five_hour: { utilization: 23.4, resets_at: '2026-11-28T15:00:00Z' }, seven_day: { utilization: 61, resets_at: 1795900000 } }, 1)!;
    expect(r.source).toBe('claude-oauth-usage');
    expect(r.primary).toEqual({ usedPercent: 23.4, windowMinutes: 300, resetsAt: Date.parse('2026-11-28T15:00:00Z') });
    expect(r.secondary?.resetsAt).toBe(1795900000 * 1000);
  });
  it('认不出 → null', () => {
    expect(parseOAuthUsage({}, 1)).toBeNull();
    expect(parseOAuthUsage('x', 1)).toBeNull();
  });
});

describe('claudeLiveUsage', () => {
  beforeEach(() => __resetClaudeLiveUsage());
  let calls = 0;
  const deps = (over: Partial<LiveUsageDeps> = {}): LiveUsageDeps => ({
    enabled: () => true,
    token: async () => 'tok',
    egress: async () => ok,
    gateExtra: () => ({ lastRunCountry: 'US', deny: [] }),
    get: async (_u, h) => { calls++; expect(h.Authorization).toBe('Bearer tok'); expect(h['User-Agent']).toBe('claude-code/2.1.322'); return { status: 200, body: JSON.stringify({ five_hour: { utilization: 10 } }) }; },
    version: async () => '2.1.322',
    now: () => 1_000_000,
    ...over,
  });

  it('开关关着 → 一个请求都不发', async () => {
    calls = 0;
    const r = await claudeLiveUsage('a', deps({ enabled: () => false }));
    expect(r.ok).toBe(false);
    expect(calls).toBe(0);
  });
  it('闸挡下 → 不发请求', async () => {
    calls = 0;
    const r = await claudeLiveUsage('a', deps({ gateExtra: () => ({ lastRunCountry: 'JP', deny: [] }) }));
    expect(r.ok).toBe(false);
    expect(calls).toBe(0);
  });
  it('放行 → 问到; 5 分钟内再问 (含刷新) 用缓存', async () => {
    calls = 0;
    const r = await claudeLiveUsage('a', deps());
    expect(r.ok).toBe(true);
    await claudeLiveUsage('a', deps(), true);
    expect(calls).toBe(1);
  });
  it('401 → 说令牌过期且不续; 429 → 说限流', async () => {
    const r = await claudeLiveUsage('b', deps({ get: async () => ({ status: 401, body: '' }) }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain('不替它续');
    const q = await claudeLiveUsage('c', deps({ get: async () => ({ status: 429, body: '' }) }));
    if (!q.ok) expect(q.reason).toContain('限流');
  });
});
