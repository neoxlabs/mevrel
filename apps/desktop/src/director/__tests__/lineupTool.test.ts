import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { registerDirectorBrain } from '../brainSlot.js';
import { __resetOncePins, availableFrom, projectPins, runLineupTool, type LineupCard } from '../lineupTool.js';
import type { VendorOverview } from '../overview.js';
import { CAPABILITIES } from '../capabilities.js';
import type { DirectorVendor } from '../vendors.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'nx-lineup-'));

function ov(vendor: DirectorVendor, opts: { installed?: boolean; loggedIn?: 'yes' | 'no' | 'unknown'; plan?: string } = {}): VendorOverview {
  return {
    vendor,
    install: { vendor, installed: opts.installed ?? true } as never,
    capabilities: CAPABILITIES[vendor],
    accounts: [{
      account: { id: `${vendor}:~/.x`, vendor, configDir: '/x', isDefault: true },
      login: { vendor, loggedIn: opts.loggedIn ?? 'yes', authKind: 'subscription', plan: opts.plan, planSource: 'id_token' },
      rateLimits: null, plan: null,
      advice: { accountId: `${vendor}:~/.x`, plan: null, role: 'backup', quota: 'ok' },
    }],
  };
}

let repo = '';
let memo = '';
beforeEach(() => { repo = tmp(); memo = path.join(tmp(), 'projects.json'); __resetOncePins(); });
afterEach(() => registerDirectorBrain(null));

describe('availableFrom', () => {
  it('没装的不提; 没登录的列进用不了', () => {
    const r = availableFrom([ov('codex'), ov('claude', { loggedIn: 'no' }), ov('antigravity', { installed: false })]);
    expect(r.available.map((a) => [a.vendor, a.dispatchAs])).toEqual([['codex', 'codex']]);
    expect(r.unavailable).toEqual([{ vendor: 'claude', reason: '没登录' }]);
  });
});

describe('director_lineup', () => {
  const three = [ov('codex'), ov('claude'), ov('antigravity')];

  it('开源版 (没有大脑): lineup 为 null, 只给可用的, 模型自己分', async () => {
    const card = JSON.parse(await runLineupTool({ task: '把设置模块重构' }, { cwd: repo, overview: three, memoFile: memo })) as LineupCard;
    expect(card.kind).toBe('director-lineup');
    expect(card.lineup).toBeNull();
    expect(card.available).toHaveLength(3);
  });

  it('运行中改计划 (E-08): revise 沿用第一版的 at, 记下上一版; 不带 revise 是新计划', async () => {
    const first = JSON.parse(await runLineupTool({ task: '加登录' }, { cwd: repo, overview: three, memoFile: memo })) as LineupCard;
    await new Promise((r) => setTimeout(r, 5));
    const second = JSON.parse(await runLineupTool({ task: '加登录, 测试别做了', revise: true }, { cwd: repo, overview: three, memoFile: memo })) as LineupCard;
    expect(second.at).toBe(first.at);
    expect(second.revision).toBe(2);
    expect(second.revisedFrom).toEqual([]);
    expect(second.revisedAt).toBeGreaterThan(first.at);
    const third = JSON.parse(await runLineupTool({ task: '再改', revise: true }, { cwd: repo, overview: three, memoFile: memo })) as LineupCard;
    expect(third.revision).toBe(3);
    const fresh = JSON.parse(await runLineupTool({ task: '另一件事' }, { cwd: repo, overview: three, memoFile: memo })) as LineupCard;
    expect(fresh.revision).toBeUndefined();
    expect(fresh.at).toBeGreaterThan(first.at);
  });

  it('不认识的 agent / role 给人话; 空任务报错', async () => {
    expect(await runLineupTool({ action: 'pin', role: 'test', agent: 'cursor' }, { cwd: repo, overview: three, memoFile: memo })).toContain('没找到');
    expect(await runLineupTool({ action: 'pin', role: 'boss', agent: 'codex' }, { cwd: repo, overview: three, memoFile: memo })).toContain('role 只能是');
    expect(await runLineupTool({ task: ' ' }, { cwd: repo, overview: three, memoFile: memo })).toContain('不能为空');
  });

  it('角色名用中文 / 近义词也认 (11-25 真机: role="实现" 被拒)', async () => {
    expect(await runLineupTool({ action: 'pin', role: '实现', agent: 'antigravity' }, { cwd: repo, overview: three, memoFile: memo })).toContain('implement');
    expect(await runLineupTool({ action: 'pin', role: '审查', agent: 'codex', scope: 'project' }, { cwd: repo, overview: three, memoFile: memo })).toContain('review');
    expect(projectPins(repo, memo).review).toBeTruthy();
  });
});

describe('C-05 第一次确认就记到仓库', () => {
  it('没记过 → 记下 (只收认得的角色); 记过 → 不动', async () => {
    const { rememberConfirmedLineup } = await import('../lineupTool.js');
    expect(rememberConfirmedLineup(repo, { implement: 'codex:~/.x', review: 'antigravity:~/.x', boss: 'x' }, memo)).toBe(true);
    expect(projectPins(repo, memo)).toEqual({ implement: 'codex:~/.x', review: 'antigravity:~/.x' });
    expect(rememberConfirmedLineup(repo, { implement: 'claude:~/.x' }, memo)).toBe(false);
    expect(projectPins(repo, memo).implement).toBe('codex:~/.x');
  });
});

describe('9.7 调度页规则接进排阵容', () => {
  const withUsed = (o: VendorOverview, used: number, resetsAt: number | null = null): VendorOverview => ({
    ...o, accounts: o.accounts.map((a) => ({ ...a, advice: { ...a.advice!, usedPercent: undefined }, rateLimits: { source: 'codex-token-count', primary: { usedPercent: used, windowMinutes: 300, resetsAt }, secondary: null, planType: null, limitId: null, reached: null, credits: null, at: 0 } })),
  });

  it('额度底线: 剩不到 N% 的列进用不了; 窗口已重置的不算; 0 = 不管', () => {
    const now = 1_000_000;
    const r = availableFrom([withUsed(ov('codex'), 95), withUsed(ov('claude'), 85), withUsed(ov('antigravity'), 99, now - 1)], 10, now);
    expect(r.available.map((a) => a.vendor)).toEqual(['claude', 'antigravity']);
    expect(r.unavailable).toEqual([{ vendor: 'codex', reason: '额度剩不到 10%' }]);
    expect(availableFrom([withUsed(ov('codex'), 95)], 0, now).available).toHaveLength(1);
  });

  it('默认分工垫底: 仓库记住的盖过它; 账号不在了的不算', async () => {
    let seen: Record<string, string> | undefined;
    registerDirectorBrain({
      id: 't', resolvePlan: () => null, advise: () => [], equivalentUsd: () => null,
      planTask: (i) => { seen = i.pins; return { size: 'medium', selfHandle: false, steps: [], reviewer: null, missing: [] }; },
    });
    const { DIRECTOR_DEFAULTS } = await import('../settings.js');
    const settings = { ...DIRECTOR_DEFAULTS, roles: { implement: 'codex:~/.x', test: 'claude:~/.x', docs: 'gone:~/.x' } };
    await runLineupTool({ action: 'pin', role: 'test', agent: 'antigravity', scope: 'project' }, { cwd: repo, overview: [ov('codex'), ov('claude'), ov('antigravity')], memoFile: memo });
    await runLineupTool({ task: '加登录' }, { cwd: repo, overview: [ov('codex'), ov('claude'), ov('antigravity')], memoFile: memo, settings });
    expect(seen).toEqual({ implement: 'codex:~/.x', test: 'antigravity:~/.x' });
  });

  it('分工表 (11-29): 标准角色排第一个能对上账号的本机 Agent 变成 pins; 仓库里说过的仍盖过它; 自定义角色 / Neox 模型不进 pins', async () => {
    let seen: Record<string, string> | undefined;
    registerDirectorBrain({
      id: 't', resolvePlan: () => null, advise: () => [], equivalentUsd: () => null,
      planTask: (i) => { seen = i.pins; return { size: 'medium', selfHandle: false, steps: [], reviewer: null, missing: [] }; },
    });
    const three = [ov('codex'), ov('claude'), ov('antigravity')];
    const roster = { updatedAt: 1, roles: [
      { name: '规划', members: [{ use: 'claude_code' }] },
      { name: '实现', members: [{ use: 'deepseek-flash' }, { use: 'codex' }] },
      { name: '审查', members: [{ use: 'codex' }] },
      { name: '杂活', members: [{ use: 'deepseek_harness' }] },
    ] };
    await runLineupTool({ action: 'pin', role: 'review', agent: 'antigravity', scope: 'project' }, { cwd: repo, overview: three, memoFile: memo });
    await runLineupTool({ task: '修个 bug' }, { cwd: repo, overview: three, memoFile: memo, roster });
    expect(seen).toEqual({ plan: 'claude:~/.x', implement: 'codex:~/.x', review: 'antigravity:~/.x' });
  });

  it('开工时自动记的排在默认分工下面; 用户亲口说的盖过默认分工; 钉过的账号不丢', async () => {
    let seen: Record<string, string> | undefined;
    registerDirectorBrain({
      id: 't', resolvePlan: () => null, advise: () => [], equivalentUsd: () => null,
      planTask: (i) => { seen = i.pins; return { size: 'medium', selfHandle: false, steps: [], reviewer: null, missing: [] }; },
    });
    const { DIRECTOR_DEFAULTS } = await import('../settings.js');
    const { rememberConfirmedLineup, setProjectAccount, setProjectPin, listProjectPins } = await import('../lineupTool.js');
    const three = [ov('codex'), ov('claude'), ov('antigravity')];
    rememberConfirmedLineup(repo, { implement: 'codex:~/.x', plan: 'claude:~/.x' }, memo);
    setProjectAccount(repo, 'codex', 'codex:~/.y', memo);
    const settings = { ...DIRECTOR_DEFAULTS, roles: { implement: 'antigravity:~/.x' } };
    await runLineupTool({ task: '加登录' }, { cwd: repo, overview: three, memoFile: memo, settings });
    expect(seen).toEqual({ implement: 'antigravity:~/.x', plan: 'claude:~/.x' });
    setProjectPin(repo, 'implement', 'codex:~/.x', memo);
    await runLineupTool({ task: '加登录' }, { cwd: repo, overview: three, memoFile: memo, settings });
    expect(seen?.implement).toBe('codex:~/.x');
    expect(listProjectPins(memo).map((r) => [r.role, !!r.auto]).sort()).toEqual([['implement', false], ['plan', true]]);
    expect(JSON.parse(fs.readFileSync(memo, 'utf8'))[fs.realpathSync(repo)].accounts).toEqual({ codex: 'codex:~/.y' });
    /* 「用默认」: 分工清空, 钉的账号留着 */
    const { clearRepoPins } = await import('../lineupTool.js');
    clearRepoPins(fs.realpathSync(repo), memo);
    expect(listProjectPins(memo)).toEqual([]);
    expect(JSON.parse(fs.readFileSync(memo, 'utf8'))[fs.realpathSync(repo)].accounts).toEqual({ codex: 'codex:~/.y' });
  });

  it('你在对话里定的: 列出各仓库, 删一条; 删空了整个仓库去掉', async () => {
    const { listProjectPins, removeProjectPin, setProjectPin } = await import('../lineupTool.js');
    setProjectPin(repo, 'test', 'codex:~/.x', memo, 100);
    setProjectPin(repo, 'review', 'claude:~/.x', memo, 200);
    const rows = listProjectPins(memo);
    expect(rows.map((r) => r.role).sort()).toEqual(['review', 'test']);
    removeProjectPin(rows[0].repo, 'test', memo);
    expect(listProjectPins(memo).map((r) => r.role)).toEqual(['review']);
    removeProjectPin(rows[0].repo, 'review', memo);
    expect(listProjectPins(memo)).toEqual([]);
    expect(JSON.parse(fs.readFileSync(memo, 'utf8'))).toEqual({});
  });
});
