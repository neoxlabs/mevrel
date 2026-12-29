import { describe, it, expect } from 'vitest';
import { accountOptions, groupPins, laneValue, pinText, presetMatch, presetsOf, repoLanes, rulesSummary, setLane, usedPercent, type AccountOption, type OverviewVendor } from '../directorConfigModel';

const acc = (id: string, o: { loggedIn?: 'yes' | 'no'; used?: number; resetsAt?: number | null; label?: string; adviceUsed?: number; unavailable?: string } = {}) => ({
  account: { id, isDefault: true, label: o.label, configDir: id.split(':')[1] },
  login: { loggedIn: o.loggedIn ?? 'yes', plan: 'Plus' },
  rateLimits: o.used == null ? null : { primary: { usedPercent: o.used, resetsAt: o.resetsAt ?? null }, secondary: null },
  plan: null,
  advice: o.unavailable ? { role: 'unavailable', quota: 'unknown', reason: o.unavailable } : o.adviceUsed != null ? { role: 'main', quota: 'ok', usedPercent: o.adviceUsed } : null,
});
const vendor = (v: string, accounts: ReturnType<typeof acc>[], installed = true): OverviewVendor => ({ vendor: v, install: { installed }, accounts });

describe('调度页数据', () => {
  it('已用 %: 大脑优先; 已重置的窗口不算', () => {
    expect(usedPercent(acc('codex:~/.codex', { used: 40, adviceUsed: 70 }))).toBe(70);
    expect(usedPercent(acc('codex:~/.codex', { used: 40, resetsAt: 5 }), 10)).toBeNull();
    expect(usedPercent(acc('codex:~/.codex', { used: 40, resetsAt: 50 }), 10)).toBe(40);
  });

  it('选谁: 没装 / Hub 没接的不列; 能派的在前按剩余排; 没登录的排后带原因; 剩的不到底线标低', () => {
    const ov = [
      vendor('codex', [acc('codex:~/.codex', { used: 95 })]),
      vendor('claude', [acc('claude:~/.claude', { used: 20 }), acc('claude:~/.claude-b', { loggedIn: 'no' })]),
      vendor('antigravity', [acc('antigravity:~/.gemini')], false),
      vendor('cline', [acc('cline:~/.cline')]),
    ];
    const o = accountOptions(ov, true, 10, 0);
    expect(o.map((x) => [x.id, x.left, x.off, x.low])).toEqual([
      ['claude:~/.claude', 80, null, false],
      ['codex:~/.codex', 5, null, true],
      ['claude:~/.claude-b', null, '未登录', false],
    ]);
    /* 同一家两个账号: 名字带账号名 */
    expect(o[0].name).toBe('Claude Code · .claude');
    expect(o[1].name).toBe('Codex');
  });

  it('对话里定的: 按仓库分组, 最近的仓库在前, 组内按工序; 文案', () => {
    const g = groupPins([
      { repo: '/a/old', role: 'test', accountId: 'codex:~/.codex', updatedAt: 1 },
      { repo: '/a/new', role: 'review', accountId: 'claude:~/.claude', updatedAt: 5 },
      { repo: '/a/new', role: 'plan', accountId: 'codex:~/.codex', updatedAt: 5 },
    ]);
    expect(g.map((x) => [x.repo, x.rows.map((r) => r.role)])).toEqual([['/a/new', ['plan', 'review']], ['/a/old', ['test']]]);
    expect(pinText(g[1].rows[0], [], true)).toBe('测试都给 Codex');
    expect(pinText(g[0].rows[1], [], false)).toBe('Review → Claude Code');
    expect(pinText({ ...g[1].rows[0], auto: true }, [], true)).toBe('测试给 Codex');
  });
});

describe('首页一条线 (11-29 改版)', () => {
  const opt = (id: string, hub: string, left: number | null, extra: Partial<AccountOption> = {}): AccountOption => ({ id, hub, name: hub, plan: '', left, off: null, low: false, ...extra });

  it('执行站一次改 实现 / 前端 / 测试 / 修复 / 文档; 自动 = 删掉这几项, 别的站不动', () => {
    let r = setLane({ plan: 'claude:~/.claude' }, 'build', 'codex:~/.codex');
    expect(r).toEqual({ plan: 'claude:~/.claude', implement: 'codex:~/.codex', frontend: 'codex:~/.codex', test: 'codex:~/.codex', fix: 'codex:~/.codex', docs: 'codex:~/.codex' });
    expect(laneValue(r, 'build')).toBe('codex:~/.codex');
    r = setLane(r, 'build', null);
    expect(r).toEqual({ plan: 'claude:~/.claude' });
    expect(laneValue(r, 'review')).toBeNull();
  });

  it('常用搭配: 全自动 + Claude/Codex 互为规划审查 + 剩得最多的那家全包; 没有 Claude 就不出成对的; 能认出现在是哪个', () => {
    const opts = [opt('claude:~/.claude', 'claude_code', 90), opt('codex:~/.codex', 'codex', 40), opt('antigravity:~/.gemini', 'antigravity', 100)];
    const ps = presetsOf(opts);
    expect(ps.map((p) => p.zh)).toEqual(['全自动', 'Claude 规划 · Codex 审查', 'Codex 规划 · Claude 审查', 'Antigravity 全包']);
    expect(ps[1].roles).toEqual({ plan: 'claude:~/.claude', review: 'codex:~/.codex' });
    expect(presetMatch(ps[1].roles, ps)).toBe(ps[1].id);
    expect(presetMatch({}, ps)).toBe('auto');
    expect(presetMatch(setLane(ps[1].roles, 'build', 'codex:~/.codex'), ps)).toBeNull();
    expect(presetsOf([opt('codex:~/.codex', 'codex', 40)]).map((p) => p.zh)).toEqual(['全自动', 'Codex 全包']);
    /* 同一家剩得不够的账号不挑, 换同家另一个 */
    const two = presetsOf([opt('claude:a', 'claude_code', 5, { low: true }), opt('claude:b', 'claude_code', 60), opt('codex:~/.codex', 'codex', 50)]);
    expect(two[1].roles.plan).toBe('claude:b');
  });

  it('仓库记住的 → 三站; 全是自动记的才标', () => {
    const r = repoLanes([
      { repo: '/a', role: 'test', accountId: 'codex:x', updatedAt: 1, auto: true },
      { repo: '/a', role: 'review', accountId: 'claude:x', updatedAt: 1, auto: true },
    ]);
    expect(r.lanes.map((l) => [l.key, l.accountId])).toEqual([['plan', null], ['build', 'codex:x'], ['review', 'claude:x']]);
    expect(r.auto).toBe(true);
    expect(repoLanes([{ repo: '/a', role: 'plan', accountId: 'x', updatedAt: 1 }]).auto).toBe(false);
  });

  it('规则摘要三样', () => {
    const c = { enabled: true, confirm: 'big', spread: 'balanced', roles: {}, review: true, reviewRounds: 3, quotaFloor: 10, failSwitch: 2, merge: 'auto', maxParallel: 3 } as const;
    expect(rulesSummary({ ...c, roles: {} }, true)).toBe('大任务确认 · 审查 3 轮 · 并发 3');
    expect(rulesSummary({ ...c, roles: {}, review: false, maxParallel: 0 }, true)).toBe('大任务确认 · 不审查 · 并发不限');
  });
});
