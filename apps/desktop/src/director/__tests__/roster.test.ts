import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { registerExternalExecutor, __resetExternalExecutorsForTest } from '@mevrel/core';
import { DEFAULT_ROSTER, normalizeRoster, patchRoster, pickFromRole, readLiveRuns, renderRoster, type RosterRole } from '../roster.js';
import { bindProject, createPlan, deletePlan, effectiveSettings, planFor, projectsOf, readPlans, setPlanRules } from '../plans.js';
import { runRosterEdit, runRosterRead } from '../rosterTool.js';
import { DIRECTOR_DEFAULTS, directorPromptSection } from '../settings.js';

const fake = (id: string, name: string, aliases: string[], available = true) => registerExternalExecutor({
  id, name, aliases, available: () => available, run: async () => ({ ok: true }) as never,
});

let f = '';
beforeEach(() => {
  f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'nx-roster-')), 'roster.json');
  fake('codex', 'Codex', ['codex', 'gpt']);
  fake('claude_code', 'Claude Code', ['claude', 'claude code']);
  fake('deepseek_harness', 'DeepSeek Harness', ['dsh', 'deepseek']);
});
afterEach(() => __resetExternalExecutorsForTest());

describe('方案 (plans.json)', () => {
  const pf = () => path.join(path.dirname(f), 'plans.json');
  it('第一次: 按本机装了的填建议 (审查换一家) 并落盘; 一个都没装就给空的、不落盘', () => {
    const s = readPlans(pf(), () => ['codex', 'claude_code', 'antigravity']);
    const roles = Object.fromEntries(s.plans[0].roles.map((r) => [r.name, r.members.map((m) => m.use)]));
    expect(roles).toEqual({ 规划: ['claude_code', 'codex'], 实现: ['codex', 'claude_code'], 审查: ['antigravity', 'claude_code'] });
    expect(fs.existsSync(pf())).toBe(true);
    const other = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'nx-plans-')), 'plans.json');
    expect(readPlans(other, () => []).plans[0].roles.every((r) => r.members.length === 0)).toBe(true);
    expect(fs.existsSync(other)).toBe(false);
  });
  it('只有 Codex: 审查也只能是 Codex (排在最后的兜底)', () => {
    const s = readPlans(pf(), () => ['codex']);
    expect(s.plans[0].roles.find((r) => r.name === '审查')!.members).toEqual([{ use: 'codex' }]);
  });
  it('旧的 roster.json 并进「默认」', () => {
    fs.writeFileSync(f, JSON.stringify({ roles: [{ name: '杂活', members: ['dsh'] }] }));
    expect(readPlans(pf(), () => ['codex']).plans[0].roles).toEqual([{ name: '杂活', members: [{ use: 'deepseek_harness' }] }]);
  });
  it('项目绑方案: 没绑的用默认; 新方案复制规则; 删方案项目回到默认', () => {
    let s = readPlans(pf(), () => ['codex']);
    const base = { ...DIRECTOR_DEFAULTS, quotaFloor: 20 as const };
    const r = createPlan(s, '省钱', 'default', base);
    if ('error' in r) throw new Error(r.error);
    s = bindProject(r.store, '/tmp', r.plan.id);
    expect(planFor(s, '/tmp').name).toBe('省钱');
    expect(planFor(s, '/somewhere-else').id).toBe('default');
    expect(effectiveSettings(DIRECTOR_DEFAULTS, planFor(s, '/tmp')).quotaFloor).toBe(20);
    s = setPlanRules(s, r.plan.id, { quotaFloor: 5 });
    expect(effectiveSettings(base, planFor(s, '/tmp')).quotaFloor).toBe(5);
    expect(projectsOf(s, r.plan.id)).toHaveLength(1);
    s = deletePlan(s, r.plan.id);
    expect(planFor(s, '/tmp').id).toBe('default');
    expect(deletePlan(s, 'default').plans).toHaveLength(1);
    const dup = createPlan(s, '默认');
    expect('plan' in dup && dup.plan.name).toBe('默认 2');
  });
  it('成员说法统一成执行者 id, 去重; 上限夹在 1~8; 同名角色只留第一个', () => {
    const r = normalizeRoster({ roles: [
      { name: '实现', members: ['Codex', 'gpt', { use: 'dsh', max: 20 }, 'deepseek-flash'] },
      { name: '实现', members: [] },
    ] });
    expect(r.roles).toHaveLength(1);
    expect(r.roles[0].members).toEqual([{ use: 'codex' }, { use: 'deepseek_harness', max: 8 }, { use: 'deepseek-flash' }]);
  });
  it('patch: 同名 (含别名) 替换、没给的字段沿用、remove 删掉、Agent 改的标 by=agent', () => {
    const next = patchRoster(DEFAULT_ROSTER, { roles: [{ name: '写代码', members: ['codex'] }, { name: '杂活', duty: '改文案', members: ['deepseek'] }], remove: ['审查'] }, 'agent', 5);
    expect(next.roles.map((r) => r.name)).toEqual(['规划', '实现', '杂活']);
    const impl = next.roles.find((r) => r.name === '实现')!;
    expect(impl.duty).toBe(DEFAULT_ROSTER.roles[1].duty);
    expect(impl.members).toEqual([{ use: 'codex' }]);
    expect(impl.by).toBe('agent');
    expect(next.roles.find((r) => r.name === '杂活')!.members).toEqual([{ use: 'deepseek_harness' }]);
  });
});

describe('pickFromRole (动态调配)', () => {
  const role: RosterRole = { name: '实现', members: [{ use: 'codex', max: 2 }, { use: 'deepseek_harness', max: 1 }] };
  const deps = (running: Record<string, number>, state: Record<string, { ok: boolean; why?: string; left?: number }> = {}) => ({
    state: (u: string) => state[u] ?? { ok: true },
    running: (u: string) => running[u] ?? 0,
    maxOf: (m: { use: string; max?: number }) => m.max ?? 2,
    nameOf: (u: string) => u,
  });
  it('成员空 = 自动 (null)', () => {
    expect(pickFromRole({ name: 'x', members: [] }, deps({}))).toBeNull();
  });
  it('排前面的没满就用它; 满了换下一个', () => {
    expect(pickFromRole(role, deps({ codex: 1 }))).toMatchObject({ model: 'codex' });
    expect(pickFromRole(role, deps({ codex: 2 }))).toMatchObject({ model: 'deepseek_harness' });
  });
  it('额度到线的跳过, note 里说剩多少 / 为什么换', () => {
    const p = pickFromRole(role, deps({}, { codex: { ok: false, why: '额度剩 3%' }, deepseek_harness: { ok: true, left: 80 } }));
    expect(p).toMatchObject({ model: 'deepseek_harness' });
    expect((p as { note: string }).note).toContain('codex 额度剩 3%');
  });
  it('都满了排到最空的那个后面', () => {
    expect(pickFromRole(role, deps({ codex: 4, deepseek_harness: 1 }))).toMatchObject({ model: 'deepseek_harness', note: expect.stringContaining('排队') });
  });
  it('一个都用不了: 报错写清每个原因', () => {
    const p = pickFromRole(role, deps({}, { codex: { ok: false, why: '没登录' }, deepseek_harness: { ok: false, why: '没装' } }));
    expect(p).toEqual({ error: expect.stringContaining('codex 没登录; deepseek_harness 没装') });
  });
});

describe('谁在跑 (跨进程文件)', () => {
  it('读 worker 写的文件; 心跳超过 60 秒当没在跑; 坏文件当空', () => {
    const lf = path.join(path.dirname(f), 'live.json');
    fs.writeFileSync(lf, JSON.stringify({ at: 1_000, runs: [{ use: 'codex', role: '实现' }, { bad: 1 }] }));
    expect(readLiveRuns(lf, 30_000)).toEqual([{ use: 'codex', role: '实现' }]);
    expect(readLiveRuns(lf, 70_000)).toEqual([]);
    fs.writeFileSync(lf, '{');
    expect(readLiveRuns(lf, 2_000)).toEqual([]);
  });
});

describe('工具 + 提示词', () => {
  it('director_roster_edit 改这个项目用的方案, director_roster 读回来', () => {
    const pf = path.join(path.dirname(f), 'plans.json');
    const out = runRosterEdit({ roles: [{ name: '规划', members: ['claude'] }] }, '/tmp', pf);
    expect(out).toContain('规划 — Claude Code');
    const read = JSON.parse(runRosterRead({}, '/tmp', pf));
    expect(read).toMatchObject({ plan: '默认', thisProjectUses: '默认' });
    expect(read.roles[0]).toMatchObject({ name: '规划', auto: false, members: [{ use: 'claude_code', name: 'Claude Code', max: 2, running: 0 }] });
    expect(runRosterEdit({}, '/tmp', pf)).toContain('至少');
  });
  it('只改这个项目: 新建方案 + 这个项目改用它, 别的项目不受影响', () => {
    const pf = path.join(path.dirname(f), 'plans.json');
    const out = runRosterEdit({ create_plan: '严格审查', use_for_this_project: true, roles: [{ name: '审查', members: ['codex', 'claude_code'] }] }, '/tmp', pf);
    expect(out).toContain('新建了方案「严格审查」');
    expect(JSON.parse(runRosterRead({}, '/tmp', pf)).plan).toBe('严格审查');
    expect(JSON.parse(runRosterRead({}, '/var', pf)).plan).toBe('默认');
    expect(runRosterEdit({ plan: '没有的', roles: [{ name: 'x' }] }, '/tmp', pf)).toContain('没有叫「没有的」');
  });
  it('提示词: 全自动时只给怎么改; 有成员时列分工 + 按 role 派', () => {
    const auto = directorPromptSection('zh', DIRECTOR_DEFAULTS, DEFAULT_ROSTER);
    expect(auto).toContain('director_roster_edit');
    expect(auto).not.toContain('用户定的分工');
    const r = normalizeRoster({ roles: [{ name: '实现', duty: '写代码', members: [{ use: 'codex', max: 3 }, 'deepseek_harness'] }, { name: '审查', members: [] }] });
    const s = directorPromptSection('zh', DIRECTOR_DEFAULTS, r);
    expect(s).toContain('实现 — Codex ×3 → DeepSeek Harness ×2。写代码');
    expect(s).toContain('审查 — 自动');
    expect(s).toContain('agent(role:');
    expect(renderRoster(r, false)).toContain('审查 — auto');
  });
});
