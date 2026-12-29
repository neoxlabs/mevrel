
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Tool } from '@mevrel/kernel/types/index.js';
import { ToolCategory, ToolPermission } from '@mevrel/kernel/types/permissions.js';
import { neoxHome } from '@mevrel/kernel/platform/neoxHome.js';
import { getDirectorBrain, type BrainLineup } from './brainSlot.js';
import { directorOverview, type VendorOverview } from './overview.js';
import { listAccounts, type AgentAccount, type DirectorVendor } from './vendors.js';
import type { DirectorSettings } from './settings.js';
import type { Roster } from './roster.js';
import { activeFor } from './active.js';
import { roleKey } from './roleNames.js';

export const LINEUP_TOOL_NAME = 'director_lineup';

/** 厂商 → agent 工具里的外部执行者 id (agentHub/catalog.ts 的 id) */
export const DISPATCH_ID: Partial<Record<DirectorVendor, string>> = {
  codex: 'codex', claude: 'claude_code', antigravity: 'antigravity', kimi: 'kimi_code', opencode: 'opencode', pi: 'pi',
};
const VENDOR_OF_NAME: Record<string, DirectorVendor> = {
  codex: 'codex', gpt: 'codex', claude: 'claude', claude_code: 'claude', 'claude-code': 'claude',
  antigravity: 'antigravity', agy: 'antigravity', gemini: 'antigravity', kimi: 'kimi', kimi_code: 'kimi', opencode: 'opencode', pi: 'pi',
};
export const ROLES = ['plan', 'implement', 'frontend', 'test', 'review', 'docs', 'fix', 'science'] as const;

export { roleKey };

/* ── 项目记忆: 「以后都这样」(C-07) ─────────────────────────────────── */

/** pins = 角色 → 账号; accounts = 厂商 → 这个仓库用哪个账号 (V-05: 同一家两个订阅按项目钉) */
type ProjectMemo = { pins: Record<string, string>; auto?: string[]; accounts?: Record<string, string>; updatedAt: number };
const memoFile = () => path.join(neoxHome('director'), 'projects.json');

export function projectKey(cwd: string): string {
  try { return fs.realpathSync(cwd); } catch { return path.resolve(cwd); }
}
function readMemos(file = memoFile()): Record<string, ProjectMemo> {
  try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); return j && typeof j === 'object' ? j : {}; } catch { return {}; }
}
function writeMemos(m: Record<string, ProjectMemo>, file = memoFile()): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(m, null, 2), { mode: 0o600 });
}
export function projectPins(cwd: string, file = memoFile()): Record<string, string> {
  return readMemos(file)[projectKey(cwd)]?.pins ?? {};
}
export function projectPinsSplit(cwd: string, file = memoFile()): { explicit: Record<string, string>; auto: Record<string, string> } {
  const m = readMemos(file)[projectKey(cwd)];
  const autoSet = new Set(m?.auto ?? []);
  const explicit: Record<string, string> = {};
  const auto: Record<string, string> = {};
  for (const [r, a] of Object.entries(m?.pins ?? {})) (autoSet.has(r) ? auto : explicit)[r] = a;
  return { explicit, auto };
}
export function setProjectPin(cwd: string, role: string, accountId: string | null, file = memoFile(), now = Date.now()): Record<string, string> {
  const all = readMemos(file);
  const key = projectKey(cwd);
  const pins = { ...(all[key]?.pins ?? {}) };
  if (accountId) pins[role] = accountId; else delete pins[role];
  /* 用户亲口说的: 不再算自动记的; 别把这个仓库钉的账号 (accounts) 丢了 */
  const auto = (all[key]?.auto ?? []).filter((r) => r !== role);
  all[key] = { ...(all[key] ?? {}), pins, auto, updatedAt: now };
  writeMemos(all, file);
  return pins;
}
/** V-05: 这个仓库用哪个账号派给某一家 (null = 取消, 回到默认账号) */
export function setProjectAccount(cwd: string, vendor: DirectorVendor, accountId: string | null, file = memoFile(), now = Date.now()): void {
  const all = readMemos(file);
  const key = projectKey(cwd);
  const cur = all[key] ?? { pins: {}, updatedAt: now };
  const accounts = { ...(cur.accounts ?? {}) };
  if (accountId) accounts[vendor] = accountId; else delete accounts[vendor];
  all[key] = { ...cur, accounts, updatedAt: now };
  writeMemos(all, file);
}

/**
 * 派活时用: 这个仓库钉了这一家的哪个账号 —— 仓库本身或它的上级目录 (worktree 副本在仓库旁边, 按会话目录查)。
 * 没钉 / 账号已经不在了 → null, 用默认账号。
 */
export function projectAccountFor(cwd: string, vendor: DirectorVendor, file = memoFile()): AgentAccount | null {
  const all = readMemos(file);
  let dir = projectKey(cwd);
  for (let i = 0; i < 8; i++) {
    const id = all[dir]?.accounts?.[vendor];
    if (id) return listAccounts(vendor).find((a) => a.id === id) ?? null;
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  /* 仓库没钉: 用户在 Agent Hub 设的派活账号 (G-03), 没设就是默认账号 (不是 CLI 自己的默认目录时才需要换目录) */
  const accs = listAccounts(vendor);
  const pick = accs.find((a) => a.dispatch) ?? accs.find((a) => a.preferred);
  return pick && !pick.isDefault ? pick : null;
}

export function rememberConfirmedLineup(repo: string, roles: Record<string, string>, file = memoFile(), now = Date.now()): boolean {
  const all = readMemos(file);
  const key = projectKey(repo);
  if (Object.keys(all[key]?.pins ?? {}).length) return false;
  const pins = Object.fromEntries(Object.entries(roles).filter(([r, a]) => (ROLES as readonly string[]).includes(r) && typeof a === 'string' && a));
  if (!Object.keys(pins).length) return false;
  all[key] = { ...(all[key] ?? {}), pins, auto: Object.keys(pins), updatedAt: now };
  writeMemos(all, file);
  return true;
}

/** 调度页「你在对话里定的」: 所有仓库记住的分工, 新的在前 */
export type ProjectPinRow = { repo: string; role: string; accountId: string; updatedAt: number; auto?: boolean };
export function listProjectPins(file = memoFile()): ProjectPinRow[] {
  const rows: ProjectPinRow[] = [];
  for (const [repo, m] of Object.entries(readMemos(file))) {
    const auto = new Set(m?.auto ?? []);
    for (const [role, accountId] of Object.entries(m?.pins ?? {})) {
      if (typeof accountId === 'string') rows.push({ repo, role, accountId, updatedAt: m.updatedAt ?? 0, ...(auto.has(role) ? { auto: true } : {}) });
    }
  }
  return rows.sort((a, b) => b.updatedAt - a.updatedAt || a.repo.localeCompare(b.repo));
}
/** 删一条 (repo 是 listProjectPins 给的 key, 不再 realpath —— 仓库可能已经删了) */
export function removeProjectPin(repo: string, role: string, file = memoFile()): void {
  const all = readMemos(file);
  const m = all[repo];
  if (!m?.pins?.[role]) return;
  const pins = { ...m.pins };
  delete pins[role];
  if (!Object.keys(pins).length && !Object.keys(m.accounts ?? {}).length) delete all[repo];
  else all[repo] = { ...m, pins, auto: (m.auto ?? []).filter((r) => r !== role) };
  writeMemos(all, file);
}

/** 调度页「用默认」: 这个仓库记住的分工全清掉 (钉的账号 accounts 留着); repo 是 listProjectPins 给的 key */
export function clearRepoPins(repo: string, file = memoFile()): void {
  const all = readMemos(file);
  const m = all[repo];
  if (!m) return;
  if (Object.keys(m.accounts ?? {}).length) all[repo] = { ...m, pins: {}, auto: [] };
  else delete all[repo];
  writeMemos(all, file);
}

export function clearProjectPins(cwd: string, file = memoFile()): void {
  const all = readMemos(file);
  delete all[projectKey(cwd)];
  writeMemos(all, file);
}

/* 这一轮对话里说的 (once): 按会话目录存在内存, 应用重启就忘 */
const oncePins = new Map<string, Record<string, string>>();

/* ── 排阵容 ─────────────────────────────────────────────────────────── */

export type LineupCard = {
  kind: 'director-lineup';
  task: string;
  /** 排出来的时刻 (时间线计划卡只认这之后派出的成员) */
  at: number;
  /** 这个仓库 (realpath); C-05: 第一次在这个仓库点「开始」就把这套分工记下来 */
  repo: string;
  /** 商业版大脑排的; 开源版为 null (模型自己分) */
  lineup: (BrainLineup & { steps: Array<BrainLineup['steps'][number] & { dispatchAs?: string }>; reviewer: (NonNullable<BrainLineup['reviewer']> & { dispatchAs?: string }) | null }) | null;
  /** 本机能派的 (装了且没明确没登录) */
  /** usedPercent = 现在已用 %; estPercent = 估一次任务吃掉周额度多少 % (M-04, 只有商业版大脑给) */
  available: Array<{ accountId: string; vendor: DirectorVendor; dispatchAs?: string; plan?: string; quota?: string; reason?: string; usedPercent?: number | null; estPercent?: number | null }>;
  /** 用不了的及原因 (没装 / 没登录) */
  unavailable: Array<{ vendor: DirectorVendor; reason: string }>;
  pins: { project: Record<string, string>; once: Record<string, string> };
  /** E-08 运行中改计划: 第几版 (1 起), 上一版的分工 (界面标出改了哪几行), 改的时刻; at 沿用第一版, 已派出的成员接着对得上 */
  revision?: number;
  revisedFrom?: Array<{ role: string; dispatchAs?: string }>;
  revisedAt?: number;
};

/** 每个仓库最近一张阵容卡 (E-08 改计划时拿来对比、沿用 at) */
const lastCards = new Map<string, LineupCard>();

const rowsOf = (c: LineupCard): Array<{ role: string; dispatchAs?: string }> => (c.lineup
  ? [...c.lineup.steps.map((s) => ({ role: s.role, dispatchAs: (s as { dispatchAs?: string }).dispatchAs })),...(c.lineup.reviewer ? [{ role: 'review', dispatchAs: c.lineup.reviewer.dispatchAs }] : [])]
  : []);

/** 改计划: 新卡沿用上一张的 at (计划卡继续跟着已派出的成员走), 记下上一版分工 */
export function reviseFrom(prev: LineupCard | undefined, next: LineupCard, now = Date.now()): LineupCard {
  if (!prev) return next;
  return { ...next, at: prev.at, revision: (prev.revision ?? 1) + 1, revisedFrom: rowsOf(prev), revisedAt: now };
}

/** 现在已用多少 %: 大脑给的优先; 开源版看最近一次额度事件里还没重置的窗口, 取用得多的那个 */
export function usedPercentOf(a: VendorOverview['accounts'][number], now = Date.now()): number | null {
  if (typeof a.advice?.usedPercent === 'number') return a.advice.usedPercent;
  const ws = [a.rateLimits?.primary, a.rateLimits?.secondary].filter((w): w is NonNullable<typeof w> => !!w && (w.resetsAt == null || w.resetsAt > now));
  return ws.length ? Math.max(...ws.map((w) => w.usedPercent)) : null;
}

/** quotaFloor = 调度页「剩不到 N% 就不派新活」; 0 = 不管 */
export function availableFrom(overview: VendorOverview[], quotaFloor = 0, now = Date.now()): Pick<LineupCard, 'available' | 'unavailable'> {
  const available: LineupCard['available'] = [];
  const unavailable: LineupCard['unavailable'] = [];
  for (const v of overview) {
    if (!v.install.installed) continue; /* 没装的不提, 免得一屏「没装」 */
    for (const a of v.accounts) {
      if (a.login.loggedIn === 'no') { unavailable.push({ vendor: v.vendor, reason: '没登录' }); continue; }
      if (a.advice?.role === 'unavailable') { unavailable.push({ vendor: v.vendor, reason: a.advice.reason ?? '用不了' }); continue; }
      const used = usedPercentOf(a, now);
      if (quotaFloor > 0 && used != null && 100 - used < quotaFloor) { unavailable.push({ vendor: v.vendor, reason: `额度剩不到 ${quotaFloor}%` }); continue; }
      available.push({
        accountId: a.account.id, vendor: v.vendor, dispatchAs: DISPATCH_ID[v.vendor],
        plan: a.plan?.label ?? a.login.plan, quota: a.advice?.quota, reason: a.advice?.reason,
        usedPercent: a.advice?.usedPercent ?? null, estPercent: a.advice?.estPercent ?? null,
      });
    }
  }
  return { available, unavailable };
}

export async function proposeLineupCard(
  task: string, cwd: string,
  opts: { filesTouched?: number; overview?: VendorOverview[]; memoFile?: string; settings?: DirectorSettings; roster?: Roster } = {},
): Promise<LineupCard> {
  const overview = opts.overview ?? await directorOverview();
  /* 这个项目用的方案: 它的规则和分工 (不同项目可以不一样) */
  const active = !opts.settings || !opts.roster ? activeFor(cwd) : null;
  const settings = opts.settings ?? active!.settings;
  const roster = opts.roster ?? active!.roster;
  const { available, unavailable } = availableFrom(overview, settings.quotaFloor);
  const project = projectPins(cwd, opts.memoFile);
  const once = oncePins.get(projectKey(cwd)) ?? {};
  const split = projectPinsSplit(cwd, opts.memoFile);
  const known = new Set(overview.flatMap((v) => v.accounts.map((a) => a.account.id)));
  const global = Object.fromEntries(Object.entries(settings.roles).filter(([, id]) => known.has(id)));
  const fromRoster = Object.fromEntries(roster.roles.flatMap((r) => {
    const key = roleKey(r.name);
    if (!(ROLES as readonly string[]).includes(key)) return [];
    for (const m of r.members) { const acc = resolveAccount(m.use, overview); if (acc) return [[key, acc] as const]; }
    return [];
  }));
  const pins = { ...split.auto, ...global, ...fromRoster, ...split.explicit, ...once };
  const brain = getDirectorBrain();
  let lineup: LineupCard['lineup'] = null;
  if (brain?.planTask) {
    /* 额度到底线的照样交给大脑, 但标成用不了 —— 它自己会排开并在 missing 里说 */
    const floored = (a: VendorOverview['accounts'][number]) => { const u = usedPercentOf(a); return settings.quotaFloor > 0 && u != null && 100 - u < settings.quotaFloor; };
    const accounts = overview.flatMap((v) => v.accounts.filter((a) => v.install.installed && a.advice).map((a) => ({
      accountId: a.account.id, vendor: v.vendor,
      advice: floored(a) ? { ...a.advice!, role: 'unavailable' as const, reason: `额度剩不到 ${settings.quotaFloor}%` } : a.advice!,
    })));
    const l = brain.planTask({ text: task, filesTouched: opts.filesTouched, accounts, pins });
    lineup = {
      ...l,
      steps: l.steps.map((s) => ({ ...s, dispatchAs: DISPATCH_ID[s.vendor] })),
      reviewer: l.reviewer ? { ...l.reviewer, dispatchAs: DISPATCH_ID[l.reviewer.vendor] } : null,
    };
  }
  return {
    kind: 'director-lineup', task, at: Date.now(), repo: projectKey(cwd), lineup, available, unavailable, pins: { project, once },
  };
}

/* ── 工具 ───────────────────────────────────────────────────────────── */

type Args = { action?: 'propose' | 'pin' | 'clear'; task?: string; files_touched?: number; role?: string; agent?: string; scope?: 'once' | 'project'; revise?: boolean };

function resolveAccount(agent: string, overview: VendorOverview[]): string | null {
  const v = VENDOR_OF_NAME[agent.toLowerCase().trim()];
  if (v) {
    const ov = overview.find((x) => x.vendor === v);
    return ov?.accounts.find((a) => a.account.preferred)?.account.id ?? ov?.accounts.find((a) => a.account.isDefault)?.account.id ?? ov?.accounts[0]?.account.id ?? null;
  }
  /* 直接给了账号 id (多账号) */
  return overview.some((x) => x.accounts.some((a) => a.account.id === agent)) ? agent : null;
}

export async function runLineupTool(args: Args, ctx: { cwd: string; overview?: VendorOverview[]; memoFile?: string; settings?: DirectorSettings; roster?: Roster }): Promise<string> {
  const action = args?.action ?? 'propose';
  try {
    if (action === 'clear') {
      clearProjectPins(ctx.cwd, ctx.memoFile);
      oncePins.delete(projectKey(ctx.cwd));
      return '这个仓库记住的阵容已清掉, 下次按默认规则排。';
    }
    if (action === 'pin') {
      const role = roleKey(String(args.role ?? ''));
      if (!(ROLES as readonly string[]).includes(role) && role !== 'all') return `role 只能是 ${ROLES.join(' / ')} 或 all`;
      const overview = ctx.overview ?? await directorOverview();
      const acc = args.agent ? resolveAccount(args.agent, overview) : null;
      if (args.agent && !acc) return `没找到「${args.agent}」—— 本机没装或没有这个账号。`;
      const roles = role === 'all' ? ROLES.filter((r) => r !== 'review') : [role];
      if ((args.scope ?? 'once') === 'project') {
        for (const r of roles) setProjectPin(ctx.cwd, r, acc, ctx.memoFile);
        /* 点名的是这家的非默认账号 (多账号) → 这个仓库派给这家时都用它 (V-05) */
        const owner = acc ? overview.find((v) => v.accounts.some((a) => a.account.id === acc)) : undefined;
        if (owner && acc) setProjectAccount(ctx.cwd, owner.vendor, owner.accounts.find((a) => a.account.id === acc)?.account.isDefault ? null : acc, ctx.memoFile);
        return acc ? `记住了: 这个仓库以后 ${roles.join(' / ')} 都给 ${args.agent}。` : `已取消这个仓库 ${roles.join(' / ')} 的指定。`;
      }
      const key = projectKey(ctx.cwd);
      const cur = { ...(oncePins.get(key) ?? {}) };
      for (const r of roles) { if (acc) cur[r] = acc; else delete cur[r]; }
      oncePins.set(key, cur);
      return acc ? `这次 ${roles.join(' / ')} 给 ${args.agent} (只管这一次, 说「以后都这样」才记到仓库)。` : `这次不再指定 ${roles.join(' / ')}。`;
    }
    const task = String(args.task ?? '').trim();
    if (!task) return 'task 不能为空: 一句话说要做什么。';
    const key = projectKey(ctx.cwd);
    let card = await proposeLineupCard(task, ctx.cwd, { filesTouched: args.files_touched, overview: ctx.overview, memoFile: ctx.memoFile, settings: ctx.settings, roster: ctx.roster });
    if (args.revise) card = reviseFrom(lastCards.get(key), card);
    lastCards.set(key, card);
    return JSON.stringify(card);
  } catch (err: any) {
    return `没排成: ${err?.message ?? err}`;
  }
}

export function __resetOncePins(): void { oncePins.clear(); lastCards.clear(); }

export function createLineupTool(getCwd: () => string): Tool {
  return {
    name: LINEUP_TOOL_NAME,
    description:
      'Director: plan who does what among the coding agents installed on this machine (Codex / Claude Code / Antigravity / …, each on the user\'s own subscription). '
      + 'action="propose" with a one-line task returns the suggested lineup — task size, steps (role · agent · why), a reviewer from a different vendor, what is missing — '
      + 'plus which agents are available and what the user pinned. The UI shows it as a card the user confirms or edits; for medium/large tasks propose first and wait for the confirm before dispatching. '
      + 'Small tasks (lineup.selfHandle=true): just do them yourself. Dispatch each step with agent(model: step.dispatchAs, prompt: <self-contained brief>), respecting order (plan → implement/frontend/test in parallel when independent → review by the reviewer). '
      + 'Roles that have members in the user\'s roster (director_roster) are dispatched with agent(role: <role name>) and no model instead — the runtime picks the member by quota and free slots. '
      + 'If lineup is null (no scheduling brain in this edition) split the work yourself among `available`. '
      + 'action="pin" when the user changes the lineup in chat: "这次全给 Codex" → role="all", agent="codex", scope="once"; "以后测试都给 Codex" → role="test", scope="project". Omit agent to unpin. action="clear" forgets this repo\'s pins. '
      + 'If the user changes the plan while agents are running ("测试别做了" / "加一步文档" / "实现换给 agy"), pin if needed, then propose again with revise=true and the updated task: the card updates in place and keeps tracking the members already dispatched — do not redo finished steps.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['propose', 'pin', 'clear'] },
        task: { type: 'string', description: 'propose: the task in one sentence, as the user means it.' },
        files_touched: { type: 'number', description: 'propose: rough number of files the change touches, if you know.' },
        role: { type: 'string', enum: [...ROLES, 'all'], description: 'pin: which role.' },
        agent: { type: 'string', description: 'pin: codex / claude / antigravity / kimi / opencode / pi, or an account id. Omit to unpin.' },
        scope: { type: 'string', enum: ['once', 'project'], description: 'pin: once = this conversation only; project = remember for this repo ("以后都…").' },
        revise: { type: 'boolean', description: 'propose: true when this replaces the plan already running in this repo (the user changed it mid-run).' },
      },
      additionalProperties: false,
    },
    group: 'agent',
    isReadOnly: false,
    parallelSafety: 'safe',
    resultType: 'contextual',
    timeoutMs: 20_000,
    permission: {
      category: ToolCategory.SYSTEM,
      defaultPermission: ToolPermission.ALLOW,
      permissionReason: '读本机各编码 Agent 的状态并排阵容 (只读本机, 记住的阵容存在本机)',
      allowInAskMode: true,
    },
    function: (args: Args) => runLineupTool(args, { cwd: getCwd() }),
  };
}
