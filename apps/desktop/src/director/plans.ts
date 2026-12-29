
import * as fs from 'node:fs';
import * as path from 'node:path';
import { neoxHome } from '@mevrel/kernel/platform/neoxHome.js';
import { listExternalExecutors } from '@mevrel/core';
import { DEFAULT_ROSTER, normalizeRoster, type Roster, type RosterRole } from './roster.js';
import type { DirectorSettings } from './settings.js';

export const RULE_KEYS = ['confirm', 'spread', 'review', 'reviewRounds', 'quotaFloor', 'failSwitch', 'merge', 'maxParallel'] as const;
export type RuleKey = (typeof RULE_KEYS)[number];
export type PlanRules = Partial<Pick<DirectorSettings, RuleKey>>;
export type Plan = { id: string; name: string; roles: RosterRole[]; rules?: PlanRules; updatedAt: number; by?: 'user' | 'agent' };
export type PlanStore = { plans: Plan[]; projects: Record<string, string> };

export const DEFAULT_PLAN_ID = 'default';
export const MAX_PLANS = 12;

const dir = () => neoxHome('director');
export const plansFile = () => path.join(dir(), 'plans.json');

/** 项目的键: 真实路径 (/tmp 和 /private/tmp 是同一个) */
export function repoKey(cwd: string): string {
  try { return fs.realpathSync(cwd); } catch { return path.resolve(cwd); }
}

/* ── 第一次的建议 ─────────────────────────────────────────────────── */

const PREFER: Record<string, string[]> = {
  规划: ['claude_code', 'codex', 'antigravity', 'kimi_code'],
  实现: ['codex', 'claude_code', 'opencode', 'kimi_code', 'pi', 'deepseek_harness'],
  审查: ['antigravity', 'codex', 'claude_code', 'kimi_code'],
};

/** 按本机能用的 Agent 给三个默认角色各填 1~2 个; 审查优先换一家 (不跟实现的第一个同一家) */
export function seedRoles(available: readonly string[]): RosterRole[] {
  const take = (name: string) => (PREFER[name] ?? []).filter((id) => available.includes(id));
  const impl = take('实现');
  return DEFAULT_ROSTER.roles.map((r) => {
    let list = take(r.name);
    if (r.name === '审查' && impl[0]) list = [...list.filter((x) => x !== impl[0]), ...list.filter((x) => x === impl[0])];
    return { ...r, members: list.slice(0, 2).map((use) => ({ use })) };
  });
}

/* ── 读写 ─────────────────────────────────────────────────────────── */

function normalizeRules(j: unknown): PlanRules | undefined {
  if (!j || typeof j !== 'object') return undefined;
  const o = j as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const k of RULE_KEYS) if (o[k] !== undefined) out[k] = o[k];
  return Object.keys(out).length ? out as PlanRules : undefined;
}

export function normalizeStore(j: unknown): PlanStore | null {
  const o = (j ?? {}) as { plans?: unknown; projects?: unknown };
  if (!Array.isArray(o.plans)) return null;
  const plans: Plan[] = [];
  for (const p of o.plans as Array<Record<string, unknown>>) {
    const id = String(p?.id ?? '').trim();
    const name = String(p?.name ?? '').trim().slice(0, 24);
    if (!id || !name || plans.some((x) => x.id === id)) continue;
    const rules = normalizeRules(p.rules);
    plans.push({
      id, name, roles: normalizeRoster({ roles: p.roles }).roles, updatedAt: typeof p.updatedAt === 'number' ? p.updatedAt : 0,
      ...(rules ? { rules } : {}), ...(p.by === 'agent' ? { by: 'agent' as const } : {}),
    });
    if (plans.length >= MAX_PLANS) break;
  }
  if (!plans.some((p) => p.id === DEFAULT_PLAN_ID)) plans.unshift({ id: DEFAULT_PLAN_ID, name: '默认', roles: DEFAULT_ROSTER.roles, updatedAt: 0 });
  const projects: Record<string, string> = {};
  if (o.projects && typeof o.projects === 'object') {
    for (const [k, v] of Object.entries(o.projects as Record<string, unknown>)) {
      if (typeof v === 'string' && plans.some((p) => p.id === v) && v !== DEFAULT_PLAN_ID) projects[k] = v;
    }
  }
  return { plans, projects };
}

/**
 * 读方案。文件还没有: 旧 roster.json 有就并进「默认」; 都没有就按本机装了的 Agent 填建议 ——
 * 本机一个都还没探到 (插件没登记完) 时只在内存里给一份空的, 不落盘, 下次再填。
 */
export function readPlans(f = plansFile(), available?: () => string[]): PlanStore {
  try {
    const s = normalizeStore(JSON.parse(fs.readFileSync(f, 'utf8')));
    if (s) return s;
  } catch { /* 没有 / 坏了 */ }
  let roles: RosterRole[] | null = null;
  try {
    const legacy = path.join(path.dirname(f), 'roster.json');
    if (fs.existsSync(legacy)) roles = normalizeRoster(JSON.parse(fs.readFileSync(legacy, 'utf8'))).roles;
  } catch { /* ignore */ }
  const avail = (available ?? (() => listExternalExecutors().filter((e) => e.available()).map((e) => e.id)))();
  if (!roles && avail.length) roles = seedRoles(avail);
  const store: PlanStore = { plans: [{ id: DEFAULT_PLAN_ID, name: '默认', roles: roles ?? DEFAULT_ROSTER.roles, updatedAt: roles ? Date.now() : 0 }], projects: {} };
  if (roles) writePlans(store, f);
  return store;
}

export function writePlans(s: PlanStore, f = plansFile()): PlanStore {
  const next = normalizeStore(s) ?? s;
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const tmp = `${f}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2));
  fs.renameSync(tmp, f);
  return next;
}

/* ── 查 ───────────────────────────────────────────────────────────── */

export function findPlan(s: PlanStore, nameOrId: string): Plan | undefined {
  const t = nameOrId.trim();
  return s.plans.find((p) => p.id === t) ?? s.plans.find((p) => p.name === t) ?? s.plans.find((p) => p.name.includes(t) && t.length >= 2);
}

/** 这个项目用哪个方案 (没绑 = 默认) */
export function planFor(s: PlanStore, cwd?: string | null): Plan {
  const id = cwd ? s.projects[repoKey(cwd)] : undefined;
  return s.plans.find((p) => p.id === id) ?? s.plans.find((p) => p.id === DEFAULT_PLAN_ID)!;
}

export const rosterOf = (p: Plan): Roster => ({ roles: p.roles, updatedAt: p.updatedAt });

/** 方案的规则 = 全局设置 (默认方案的规则) 上叠这个方案自己的 */
export function effectiveSettings(base: DirectorSettings, p: Plan): DirectorSettings {
  return p.id === DEFAULT_PLAN_ID || !p.rules ? base : { ...base, ...p.rules };
}

export function projectsOf(s: PlanStore, id: string): string[] {
  return Object.entries(s.projects).filter(([, v]) => v === id).map(([k]) => k);
}

/* ── 改 (都是纯函数: 进旧 store, 出新 store; 落盘由调用方) ─────────────── */

const newId = (s: PlanStore) => { let i = s.plans.length + 1; while (s.plans.some((p) => p.id === `p${i}`)) i++; return `p${i}`; };

export function setPlanRoles(s: PlanStore, id: string, r: Roster, by: 'user' | 'agent', now = Date.now()): PlanStore {
  return { ...s, plans: s.plans.map((p) => (p.id === id ? { ...p, roles: normalizeRoster(r).roles, updatedAt: now, ...(by === 'agent' ? { by } : { by: undefined }) } : p)) };
}

/** 新方案: 从 from (默认 = 默认方案) 复制分工和规则; 名字重了自动加序号 */
export function createPlan(s: PlanStore, name: string, from: string = DEFAULT_PLAN_ID, base?: DirectorSettings, by: 'user' | 'agent' = 'user', now = Date.now()): { store: PlanStore; plan: Plan } | { error: string } {
  if (s.plans.length >= MAX_PLANS) return { error: `最多 ${MAX_PLANS} 个方案` };
  const src = s.plans.find((p) => p.id === from) ?? planFor(s);
  let n = name.trim().slice(0, 24) || '新方案';
  if (s.plans.some((p) => p.name === n)) { let i = 2; while (s.plans.some((p) => p.name === `${n} ${i}`)) i++; n = `${n} ${i}`; }
  /* 规则整份拷过来 (默认方案的规则在 settings.json 里, 由调用方传 base) */
  const rules = src.id === DEFAULT_PLAN_ID ? (base ? Object.fromEntries(RULE_KEYS.map((k) => [k, base[k]])) as PlanRules : undefined) : src.rules;
  const plan: Plan = { id: newId(s), name: n, roles: src.roles.map((r) => ({ ...r, members: r.members.map((m) => ({ ...m })), by: undefined, at: undefined })), updatedAt: now, ...(rules ? { rules: { ...rules } } : {}), ...(by === 'agent' ? { by } : {}) };
  return { store: { ...s, plans: [...s.plans, plan] }, plan };
}

export function renamePlan(s: PlanStore, id: string, name: string): PlanStore {
  const n = name.trim().slice(0, 24);
  if (!n || id === DEFAULT_PLAN_ID || s.plans.some((p) => p.name === n && p.id !== id)) return s;
  return { ...s, plans: s.plans.map((p) => (p.id === id ? { ...p, name: n } : p)) };
}

/** 删方案: 默认不能删; 用它的项目回到默认 */
export function deletePlan(s: PlanStore, id: string): PlanStore {
  if (id === DEFAULT_PLAN_ID) return s;
  return { plans: s.plans.filter((p) => p.id !== id), projects: Object.fromEntries(Object.entries(s.projects).filter(([, v]) => v !== id)) };
}

/** 项目改用某个方案; id = 默认 / null = 解绑 (回到默认) */
export function bindProject(s: PlanStore, repo: string, id: string | null): PlanStore {
  const k = repoKey(repo);
  const projects = { ...s.projects };
  if (!id || id === DEFAULT_PLAN_ID || !s.plans.some((p) => p.id === id)) delete projects[k]; else projects[k] = id;
  return { ...s, projects };
}

/** 非默认方案的规则 (默认方案的规则写 settings.json, 由调用方处理) */
export function setPlanRules(s: PlanStore, id: string, patch: PlanRules): PlanStore {
  if (id === DEFAULT_PLAN_ID) return s;
  return { ...s, plans: s.plans.map((p) => (p.id === id ? { ...p, rules: { ...(p.rules ?? {}), ...normalizeRules(patch) } } : p)) };
}
