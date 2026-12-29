/**
 * Director 分工 (11-29 动态调配)
 *
 *   用户的真实用法: 手上几家订阅, 按各家额度和价钱分活 —— Claude 额度少就只做规划, Codex / Gemini 量大管饱做实现和审查,
 *   DeepSeek 便宜干杂活。所以分工 = 一张「角色 → 一串成员」的表, 不是固定流程:
 *     角色: 名字随便起 (规划 / 实现 / 审查 / 杂活 …) + 一句职责 (原样进任务书)
 *     成员: 本机 Agent (codex / claude_code / deepseek_harness …) 或 Neox 模型 (deepseek-flash …), 排在前的优先, 各自有同时上限
 *   派活时统筹只写 agent(role), 这里现挑: 额度到线 / 没装的跳过, 满员的换下一个, 全满就排在最空的那个后面。
 *   同一角色同时派几块 → 分到不同成员上 (几个 Codex 会话 + DeepSeek 并行)。
 *
 *   存 ~/.neox/director/roster.json; 调度页和 director_roster_edit 读写同一份。成员空着 = 自动 (照原来由阵容 / 统筹自己定)。
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { neoxHome } from '@mevrel/kernel/platform/neoxHome.js';
import { findExternalExecutor, getTeamLedger, listExternalExecutors, registerRolePoolPicker, type RolePick } from '@mevrel/core';
import { sameRole } from './roleNames.js';
import type { DirectorVendor } from './vendors.js';

export type RosterMember = { use: string; max?: number };
export type RosterRole = { name: string; duty?: string; members: RosterMember[]; by?: 'user' | 'agent'; at?: number };
export type Roster = { roles: RosterRole[]; updatedAt: number };

export const MAX_ROLES = 8;
export const MAX_MEMBERS = 6;
/** 成员没写上限时: 本机 Agent 同时 2 个会话, Neox 模型 4 个 */
export const defaultMax = (use: string): number => (findExternalExecutor(use) ? 2 : 4);

export const DEFAULT_ROSTER: Roster = {
  updatedAt: 0,
  roles: [
    { name: '规划', duty: '拆分任务，确定接口与验收标准', members: [] },
    { name: '实现', duty: '按任务书修改代码并通过测试', members: [] },
    { name: '审查', duty: '审查改动，按严重程度列出问题', members: [] },
  ],
};

/** 本机 Agent 的 id 统一成插件里的那个 (「Codex」「dsh」「Claude Code」→ codex / deepseek_harness / claude_code); 别的原样当 Neox 模型 id */
export function memberId(raw: string): string {
  const t = String(raw ?? '').trim();
  return findExternalExecutor(t)?.id ?? t;
}

export function normalizeRoster(j: unknown): Roster {
  const o = (j ?? {}) as { roles?: unknown; updatedAt?: unknown };
  if (!Array.isArray(o.roles)) return DEFAULT_ROSTER;
  const roles: RosterRole[] = [];
  for (const r of o.roles as Array<Record<string, unknown>>) {
    const name = String(r?.name ?? '').trim().slice(0, 16);
    if (!name || roles.some((x) => x.name === name)) continue;
    const members: RosterMember[] = [];
    for (const m of Array.isArray(r.members) ? r.members as Array<Record<string, unknown> | string> : []) {
      const use = memberId(typeof m === 'string' ? m : String(m?.use ?? ''));
      if (!use || members.some((x) => x.use === use)) continue;
      const max = typeof m === 'object' && typeof m.max === 'number' ? Math.max(1, Math.min(8, Math.round(m.max))) : undefined;
      members.push(max ? { use, max } : { use });
      if (members.length >= MAX_MEMBERS) break;
    }
    const duty = typeof r.duty === 'string' && r.duty.trim() ? r.duty.trim().slice(0, 200) : undefined;
    roles.push({ name, ...(duty ? { duty } : {}), members, ...(r.by === 'agent' ? { by: 'agent' as const } : {}), ...(typeof r.at === 'number' ? { at: r.at } : {}) });
    if (roles.length >= MAX_ROLES) break;
  }
  return { roles, updatedAt: typeof o.updatedAt === 'number' ? o.updatedAt : 0 };
}

/* 存取在 plans.ts (11-29 起分工属于某个方案, 方案按项目选) */

export function findRole(r: Roster, name: string): RosterRole | undefined {
  return r.roles.find((x) => x.name === name.trim()) ?? r.roles.find((x) => sameRole(x.name, name));
}

/** 合并改动: 同名角色整行替换 (没给的字段沿用), remove 里的删掉; by 标谁改的 (调度页把 Agent 改的那行亮一下) */
export function patchRoster(
  base: Roster,
  patch: { roles?: Array<{ name: string; duty?: string; members?: Array<RosterMember | string>; rename?: string }>; remove?: string[] },
  by: 'user' | 'agent', now = Date.now(),
): Roster {
  let roles = [...base.roles];
  for (const name of patch.remove ?? []) {
    const hit = findRole({ roles, updatedAt: 0 }, name);
    if (hit) roles = roles.filter((x) => x !== hit);
  }
  for (const p of patch.roles ?? []) {
    const hit = findRole({ roles, updatedAt: 0 }, p.name);
    const next: RosterRole = {
      name: (p.rename ?? hit?.name ?? p.name).trim(),
      duty: p.duty !== undefined ? p.duty : hit?.duty,
      members: p.members !== undefined ? p.members.map((m) => (typeof m === 'string' ? { use: m } : m)) : hit?.members ?? [],
      by, at: now,
    };
    roles = hit ? roles.map((x) => (x === hit ? next : x)) : [...roles, next];
  }
  return normalizeRoster({ roles, updatedAt: now });
}

/* ── 现挑一个成员 ───────────────────────────────────────────────── */

export type MemberState = { ok: boolean; why?: string; left?: number | null };

/**
 * 纯函数 (好测): 按顺序挑第一个「能用且没满」的; 都满了挑最空的那个 (到它那排队);
 * 一个能用的都没有 → error, 写清每个为什么用不了。成员为空 → null (自动)。
 */
export function pickFromRole(
  role: RosterRole,
  deps: { state: (use: string) => MemberState; running: (use: string) => number; maxOf: (m: RosterMember) => number; nameOf: (use: string) => string },
): RolePick | null {
  if (!role.members.length) return null;
  const usable = role.members.map((m) => ({ m, s: deps.state(m.use) })).filter((x) => x.s.ok);
  if (!usable.length) {
    const why = role.members.map((m) => `${deps.nameOf(m.use)} ${deps.state(m.use).why ?? '用不了'}`).join('; ');
    return { error: `「${role.name}」的成员现在都用不了: ${why}。可以这次用 model 指定, 或用 director_roster_edit 加人。` };
  }
  const note = (x: { m: RosterMember; s: MemberState }, extra?: string) =>
    [x.s.left != null ? `剩 ${Math.round(x.s.left)}%` : '', extra ?? ''].filter(Boolean).join(', ') || undefined;
  const free = usable.find((x) => deps.running(x.m.use) < deps.maxOf(x.m));
  const skipped = role.members.length > 1 && free && free.m !== role.members[0] ? `${deps.nameOf(role.members[0].use)} ${deps.state(role.members[0].use).why ?? '满了'}` : '';
  if (free) return { model: free.m.use, note: note(free, skipped ? `${skipped}, 换下一个` : undefined) };
  const least = [...usable].sort((a, b) => deps.running(a.m.use) / deps.maxOf(a.m) - deps.running(b.m.use) / deps.maxOf(b.m))[0];
  return { model: least.m.use, note: note(least, '都满了, 排队') };
}

/* ── 运行时: 谁在跑 (所有会话合计) + 额度缓存 ─────────────────────── */

const runningByTeam = new Map<string, Array<{ model?: string; role?: string; label?: string }>>();
/** 刚挑出去、账本里还没登记的 (同一轮连派几块时别都挑到同一个); 10 秒后作废 */
const pending: Array<{ use: string; at: number }> = [];
let ledgerHooked = false;

function hookLedger(): void {
  if (ledgerHooked) return;
  ledgerHooked = true;
  getTeamLedger().subscribe((teamId, view) => {
    const live = [...view.members.values()].filter((m) => !m.isLead && m.status === 'running')
      .map((m) => ({ model: m.model, role: m.role, label: m.description }));
    if (live.length) runningByTeam.set(teamId, live); else runningByTeam.delete(teamId);
    /* 账本里出现了 → 对应的预占去掉一个 */
    for (const x of live) {
      const i = pending.findIndex((p) => p.use === x.model);
      if (i >= 0) pending.splice(i, 1);
    }
    scheduleLiveWrite();
  });
}

/* ── 谁在跑: 跨进程 ──
 * 派活跑在 runtime worker 线程里, 调度页的 IPC 在主进程 —— 两边各一份模块, 内存不通。
 * worker 这边账本一变就把「谁在跑」写进一个小文件 (250ms 合并一次; 有人在跑时每 20 秒续一次心跳), 主进程读它;
 * 心跳超过 60 秒没续的当作没在跑 (worker 崩了不能一直显示在跑)。 */
const liveFile = () => path.join(neoxHome('director'), 'live.json');
let liveTimer: ReturnType<typeof setTimeout> | null = null;
let beat: ReturnType<typeof setInterval> | null = null;
function localLive(): LiveRun[] {
  const out: LiveRun[] = [];
  for (const list of runningByTeam.values()) for (const x of list) if (x.model) out.push({ use: x.model, role: x.role, label: x.label });
  return out;
}
function writeLive(): void {
  const runs = localLive();
  try {
    fs.mkdirSync(path.dirname(liveFile()), { recursive: true });
    fs.writeFileSync(`${liveFile()}.tmp`, JSON.stringify({ at: Date.now(), runs }));
    fs.renameSync(`${liveFile()}.tmp`, liveFile());
  } catch { /* 写不了只影响调度页的「在跑」 */ }
  if (runs.length && !beat) { beat = setInterval(writeLive, 20_000); (beat as { unref?: () => void }).unref?.(); }
  if (!runs.length && beat) { clearInterval(beat); beat = null; }
}
function scheduleLiveWrite(): void {
  if (liveTimer) return;
  liveTimer = setTimeout(() => { liveTimer = null; writeLive(); }, 250);
  (liveTimer as { unref?: () => void }).unref?.();
}
export type LiveRun = { use: string; role?: string; label?: string };
export function readLiveRuns(file = liveFile(), now = Date.now()): LiveRun[] {
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8')) as { at?: number; runs?: LiveRun[] };
    if (!j.at || now - j.at > 60_000 || !Array.isArray(j.runs)) return [];
    return j.runs.filter((r) => r && typeof r.use === 'string');
  } catch { return []; }
}

export function runningCount(use: string, now = Date.now()): number {
  let n = 0;
  for (const list of runningByTeam.values()) n += list.filter((x) => x.model === use).length;
  return n + pending.filter((p) => p.use === use && now - p.at < 10_000).length;
}

/** 调度页「正在跑」: 本进程有就用本进程的 (派活的那个进程), 否则读 worker 写的文件 */
export function liveRuns(): LiveRun[] {
  const local = localLive();
  return local.length ? local : readLiveRuns();
}

const HUB_VENDOR: Record<string, DirectorVendor> = { codex: 'codex', claude_code: 'claude', antigravity: 'antigravity', kimi_code: 'kimi', opencode: 'opencode', pi: 'pi' };

type QuotaLeft = Map<string, number | null>;
let quota: { at: number; left: QuotaLeft } | null = null;
let quotaLoading: Promise<void> | null = null;

async function refreshQuota(): Promise<void> {
  const [{ directorOverview }, { usedPercentOf }] = await Promise.all([import('./overview.js'), import('./lineupTool.js')]);
  const ov = await directorOverview();
  const left: QuotaLeft = new Map();
  for (const [hub, vendor] of Object.entries(HUB_VENDOR)) {
    const v = ov.find((x) => x.vendor === vendor);
    const a = v?.accounts.find((x) => x.account.preferred) ?? v?.accounts.find((x) => x.account.isDefault) ?? v?.accounts[0];
    if (!a) continue;
    if (a.login.loggedIn === 'no') { left.set(hub, -1); continue; }
    const used = usedPercentOf(a);
    left.set(hub, used == null ? null : Math.max(0, 100 - used));
  }
  quota = { at: Date.now(), left };
}

/** 60 秒内用缓存; 过期了后台刷, 第一次最多等 4 秒 (探测慢就先不看额度) */
async function quotaLeft(): Promise<QuotaLeft> {
  const stale = !quota || Date.now() - quota.at > 60_000;
  if (stale && !quotaLoading) quotaLoading = refreshQuota().catch(() => {}).finally(() => { quotaLoading = null; });
  if (!quota && quotaLoading) await Promise.race([quotaLoading, new Promise((r) => setTimeout(r, 4_000))]);
  return quota?.left ?? new Map();
}

export function memberName(use: string): string {
  return findExternalExecutor(use)?.name ?? use;
}

/** 登记给 core: agent(role) 没点名模型时来这里挑 */
/**
 * 登记给 core: agent(role) 没点名模型时来这里挑。
 * resolve(cwd) = 这个项目用的那个方案的分工 + 额度下限 (方案按项目选, 见 plans.ts); null = 不管 (Director 关着)
 */
export function registerRosterPicker(opts: { resolve: (cwd?: string) => { roster: Roster; floor: number } | null }): void {
  hookLedger();
  registerRolePoolPicker(async (roleName, ctx) => {
    const r = opts.resolve(ctx.cwd);
    if (!r) return null;
    const role = findRole(r.roster, roleName);
    if (!role || !role.members.length) return null;
    const left = await quotaLeft();
    const floor = r.floor;
    const pick = pickFromRole(role, {
      state: (use) => {
        const ex = findExternalExecutor(use);
        if (ex && !ex.available()) return { ok: false, why: '未安装' };
        const l = ex ? left.get(ex.id) : undefined;
        if (l === -1) return { ok: false, why: '未登录' };
        if (l != null && floor > 0 && l < floor) return { ok: false, why: `额度剩 ${Math.round(l)}%`, left: l };
        return { ok: true, left: l ?? null };
      },
      running: (use) => runningCount(use),
      maxOf: (m) => m.max ?? defaultMax(m.use),
      nameOf: memberName,
    });
    if (pick && 'model' in pick) pending.push({ use: pick.model, at: Date.now() });
    return pick;
  });
}

/** 调度页「加成员」能选的本机 Agent (装了的) */
export function localAgents(): Array<{ id: string; name: string; available: boolean }> {
  return listExternalExecutors().map((e) => ({ id: e.id, name: e.name, available: e.available() }));
}

/** 给提示词 / 工具: 一行一个角色 */
export function renderRoster(r: Roster, zh: boolean): string {
  return r.roles.map((x) => {
    const who = x.members.length
      ? x.members.map((m) => `${memberName(m.use)}${(m.max ?? defaultMax(m.use)) > 1 ? ` ×${m.max ?? defaultMax(m.use)}` : ''}`).join(' → ')
      : (zh ? '自动' : 'auto');
    return `${x.name} — ${who}${x.duty ? (zh ? `。${x.duty}` : `. ${x.duty}`) : ''}`;
  }).join('\n');
}

export function __resetRosterRuntime(): void { runningByTeam.clear(); pending.length = 0; quota = null; }
