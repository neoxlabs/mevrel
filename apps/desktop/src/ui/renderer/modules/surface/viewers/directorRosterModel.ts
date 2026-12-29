/** 「调度」页分工图的数据 (11-29 动态调配): 跟主进程 director/roster.ts 同一份表, 这里只管画和改 */

import type { AccountOption } from './directorConfigModel';
import { defaultIsZh } from '../../../hooks/useI18n';

export type RosterMember = { use: string; max?: number };
export type RosterRole = { name: string; duty?: string; members: RosterMember[]; by?: 'user' | 'agent'; at?: number };
export type Roster = { roles: RosterRole[]; updatedAt: number };
export type LiveRun = { use: string; role?: string; label?: string };
export type LocalAgent = { id: string; name: string; available: boolean };

export const MAX_ROLES = 8;
export const MAX_MEMBERS = 6;

/** 本机 Agent 默认同时 2 个, Neox 模型 4 个 (同主进程 defaultMax) */
export const maxOf = (m: RosterMember, agents: LocalAgent[]): number => m.max ?? (agents.some((a) => a.id === m.use) ? 2 : 4);

/** 成员现在的样子: 额度剩多少 (这一家能派的账号里剩得最多的那个), 用不了的原因 */
export function memberState(use: string, opts: AccountOption[], agents: LocalAgent[], zh = defaultIsZh()): { left: number | null; off: string | null; low: boolean; local: boolean } {
  const local = agents.some((a) => a.id === use);
  if (!local) return { left: null, off: null, low: false, local };
  if (!agents.find((a) => a.id === use)?.available) return { left: null, off: zh ? '未安装' : 'Not installed', low: false, local };
  const accs = opts.filter((o) => o.hub === use);
  const best = accs.find((o) => !o.off) ?? accs[0];
  return { left: best?.left ?? null, off: best?.off ?? null, low: !!best?.low, local };
}

export const runningOf = (use: string, live: LiveRun[]): number => live.filter((l) => l.use === use).length;

/** 改一个角色: 交给 fn 改出新的一行, 标成用户改的 (Agent 改过的亮光随之消失) */
export function editRole(r: Roster, name: string, fn: (role: RosterRole) => RosterRole | null): Roster {
  const roles = r.roles.flatMap((x) => {
    if (x.name !== name) return [x];
    const next = fn(x);
    return next ? [{ ...next, by: 'user' as const, at: Date.now() }] : [];
  });
  return { ...r, roles };
}

export function moveMember(role: RosterRole, use: string, d: -1 | 1): RosterRole {
  const i = role.members.findIndex((m) => m.use === use);
  const j = i + d;
  if (i < 0 || j < 0 || j >= role.members.length) return role;
  const members = [...role.members];
  [members[i], members[j]] = [members[j], members[i]];
  return { ...role, members };
}

/**
 * 拖成员: 放到 to.role 的第 to.index 个位置 (按拖之前的下标算)。
 *   同一角色 = 换顺序; 别的角色 = 从原角色挪过去 (目标里已经有它就只删原角色那个)。两头都标成用户改的。
 */
export function dropMember(r: Roster, from: { role: string; use: string }, to: { role: string; index: number }): Roster {
  const src = r.roles.find((x) => x.name === from.role);
  const dst = r.roles.find((x) => x.name === to.role);
  const m = src?.members.find((x) => x.use === from.use);
  if (!src || !dst || !m) return r;
  const now = Date.now();
  if (src === dst) {
    const i = src.members.indexOf(m);
    const j = to.index > i ? to.index - 1 : to.index;
    if (i === j) return r;
    const members = src.members.filter((x) => x !== m);
    members.splice(Math.max(0, Math.min(j, members.length)), 0, m);
    return { ...r, roles: r.roles.map((x) => (x === src ? { ...x, members, by: 'user' as const, at: now } : x)) };
  }
  const has = dst.members.some((x) => x.use === m.use);
  if (!has && dst.members.length >= MAX_MEMBERS) return r;
  const dstMembers = has ? dst.members : [...dst.members.slice(0, to.index), m, ...dst.members.slice(to.index)];
  return {
    ...r,
    roles: r.roles.map((x) => (x === src ? { ...x, members: x.members.filter((y) => y !== m), by: 'user' as const, at: now }
      : x === dst ? { ...x, members: dstMembers, by: 'user' as const, at: now } : x)),
  };
}

/** 拖角色: 挪到第 index 个位置之前 (按拖之前的下标算) */
export function moveRole(r: Roster, name: string, index: number): Roster {
  const i = r.roles.findIndex((x) => x.name === name);
  if (i < 0) return r;
  const j = index > i ? index - 1 : index;
  if (i === j) return r;
  const roles = r.roles.filter((_, k) => k !== i);
  roles.splice(Math.max(0, Math.min(j, roles.length)), 0, r.roles[i]);
  return { ...r, roles };
}

/** 新角色起个不重名的名字 */
export function newRoleName(r: Roster, zh: boolean): string {
  const base = zh ? '新角色' : 'New role';
  let n = 1;
  while (r.roles.some((x) => x.name === (n === 1 ? base : `${base} ${n}`))) n++;
  return n === 1 ? base : `${base} ${n}`;
}

/** Agent 刚改过 (10 分钟内) 的那行亮一下 */
export const freshByAgent = (role: RosterRole, now = Date.now()): boolean => role.by === 'agent' && !!role.at && now - role.at < 10 * 60_000;
