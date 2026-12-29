/**
 * Agent Hub「调度」页 (清单 9.7) 的纯数据部分: 主进程 director:overview / director:settings / director:pins 的形状 →
 * 界面要的几行 (谁能派、剩多少、对话里定的规则)。不碰 DOM, 单测直接跑。
 */

import { HUB_NAME } from '../../agentHub/hubNames';

export type DirectorConfig = {
  enabled: boolean;
  confirm: 'always' | 'big' | 'never';
  spread: 'less' | 'balanced' | 'more';
  roles: Record<string, string>;
  review: boolean;
  reviewRounds: 1 | 2 | 3;
  quotaFloor: 5 | 10 | 20;
  failSwitch: 1 | 2 | 3;
  merge: 'auto' | 'ask';
  maxParallel: 0 | 2 | 3 | 4;
};

type Win = { usedPercent: number; resetsAt: number | null } | null;
export type OverviewVendor = {
  vendor: string;
  install: { installed: boolean };
  accounts: Array<{
    account: { id: string; isDefault: boolean; label?: string; configDir?: string; preferred?: boolean };
    login: { loggedIn: 'yes' | 'no' | 'unknown'; authKind?: string; plan?: string };
    rateLimits: { primary: Win; secondary: Win } | null;
    plan: { label: string } | null;
    advice: { role: string; quota: string; reason?: string; usedPercent?: number | null } | null;
  }>;
};

/** auto = 第一次点「开始」自动记的 (排在默认分工下面); 否则是用户在对话里说的 (盖过默认分工) */
export type PinRow = { repo: string; role: string; accountId: string; updatedAt: number; auto?: boolean };

/** 厂商 → Agent Hub id (logo / 名字); 跟 director/lineupTool.ts DISPATCH_ID 同一张表 */
export const VENDOR_HUB: Record<string, string> = { codex: 'codex', claude: 'claude_code', antigravity: 'antigravity', kimi: 'kimi_code', opencode: 'opencode', pi: 'pi' };

/** 页上列的分工 (docs / fix / science 少用, 对话里说) */
export const ROLE_ROWS: Array<{ key: string; zh: string; en: string }> = [
  { key: 'plan', zh: '计划', en: 'Plan' },
  { key: 'implement', zh: '实现', en: 'Build' },
  { key: 'frontend', zh: '前端', en: 'Frontend' },
  { key: 'test', zh: '测试', en: 'Tests' },
  { key: 'review', zh: '审查', en: 'Review' },
];
const ROLE_ALL: Record<string, [string, string]> = {
  plan: ['计划', 'Plan'], implement: ['实现', 'Build'], frontend: ['前端', 'Frontend'], test: ['测试', 'Tests'],
  review: ['审查', 'Review'], docs: ['文档', 'Docs'], fix: ['修复', 'Fixes'], science: ['研究', 'Research'],
};
export const roleLabel = (role: string, zh: boolean): string => ROLE_ALL[role]?.[zh ? 0 : 1] ?? role;

export const vendorOfAccount = (id: string): string => id.split(':')[0] ?? id;
export const hubIdOfAccount = (id: string): string | undefined => VENDOR_HUB[vendorOfAccount(id)];

/** 已用 %: 大脑给的优先, 否则最近一次额度事件里还没重置的窗口取大的 (同 lineupTool.usedPercentOf) */
export function usedPercent(a: OverviewVendor['accounts'][number], now = Date.now()): number | null {
  if (typeof a.advice?.usedPercent === 'number') return a.advice.usedPercent;
  const ws = [a.rateLimits?.primary, a.rateLimits?.secondary].filter((w): w is NonNullable<Win> => !!w && (w.resetsAt == null || w.resetsAt > now));
  return ws.length ? Math.max(...ws.map((w) => w.usedPercent)) : null;
}

export type AccountOption = {
  id: string; hub: string; name: string; plan: string;
  /** 剩余 % (不知道 = null) */
  left: number | null;
  /** 派不了的原因; null = 能派 */
  off: string | null;
  /** 剩的不到底线 (还能选, 但 Director 会先排开它) */
  low: boolean;
};

/** 能出现在「选谁」里的账号: Hub 接好的几家里装了的; 同一家多个账号都列 (名字后面带账号名) */
export function accountOptions(ov: OverviewVendor[], zh: boolean, floor: number, now = Date.now()): AccountOption[] {
  const out: AccountOption[] = [];
  for (const v of ov) {
    const hub = VENDOR_HUB[v.vendor];
    if (!hub || !v.install.installed) continue;
    const base = (HUB_NAME as Record<string, string>)[hub] ?? v.vendor;
    for (const a of v.accounts) {
      const tail = v.accounts.length > 1 ? ` · ${a.account.label ?? (a.account.configDir ?? '').split(/[\\/]/).filter(Boolean).pop() ?? ''}` : '';
      const used = usedPercent(a, now);
      const left = used == null ? null : Math.max(0, Math.round(100 - used));
      const off = a.login.loggedIn === 'no' ? (zh ? '未登录' : 'Signed out')
        : a.advice?.role === 'unavailable' ? (a.advice.reason ?? (zh ? '用不了' : 'Unavailable'))
          : null;
      const plan = a.plan?.label ?? a.login.plan ?? (a.login.authKind === 'apiKey' ? 'API Key' : '');
      out.push({ id: a.account.id, hub, name: base + tail, plan, left, off, low: !off && left != null && left < floor });
    }
  }
  /* 能派的在前, 剩得多的在前 (不知道剩多少的排在能派的最后) */
  return out.sort((x, y) => Number(!!x.off) - Number(!!y.off) || (y.left ?? -1) - (x.left ?? -1));
}

/** 仓库路径 → 显示用的短名 (最后一段) */
export const repoName = (repo: string): string => repo.split(/[\\/]/).filter(Boolean).pop() ?? repo;

export function pinText(p: PinRow, opts: AccountOption[], zh: boolean): string {
  const who = opts.find((o) => o.id === p.accountId)?.name
    ?? (HUB_NAME as Record<string, string>)[hubIdOfAccount(p.accountId) ?? ''] ?? vendorOfAccount(p.accountId);
  /* 自动记的不说「都」(用户没这么说过) */
  return zh ? `${roleLabel(p.role, true)}${p.auto ? '给' : '都给'} ${who}` : `${roleLabel(p.role, false)} → ${who}`;
}

const ROLE_ORDER = ['plan', 'implement', 'frontend', 'test', 'review', 'docs', 'fix', 'science'];
/** 按仓库分组, 最近改过的仓库在前; 组内按角色的工序排 */
export function groupPins(pins: PinRow[]): Array<{ repo: string; at: number; rows: PinRow[] }> {
  const m = new Map<string, PinRow[]>();
  for (const p of pins) m.set(p.repo, [...(m.get(p.repo) ?? []), p]);
  const rank = (r: string) => { const i = ROLE_ORDER.indexOf(r); return i < 0 ? 99 : i; };
  return [...m.entries()]
    .map(([repo, rows]) => ({ repo, at: Math.max(...rows.map((r) => r.updatedAt)), rows: rows.sort((a, b) => rank(a.role) - rank(b.role)) }))
    .sort((a, b) => b.at - a.at || a.repo.localeCompare(b.repo));
}


/** 一条线三站; 执行站一次管 实现 / 前端 / 测试 / 修复 / 文档 (用户想的是「谁干活」, 不是五个角色) */
export const LANES: Array<{ key: 'plan' | 'build' | 'review'; roles: string[]; zh: string; en: string }> = [
  { key: 'plan', roles: ['plan'], zh: '规划', en: 'Plan' },
  { key: 'build', roles: ['implement', 'frontend', 'test', 'fix', 'docs'], zh: '执行', en: 'Build' },
  { key: 'review', roles: ['review'], zh: '审查', en: 'Review' },
];
export type LaneKey = (typeof LANES)[number]['key'];
const laneOf = (k: LaneKey) => LANES.find((l) => l.key === k)!;

/** 这一站给了谁 (没给 = null = 自动) */
export const laneValue = (roles: Record<string, string>, k: LaneKey): string | null => roles[laneOf(k).roles[0]] ?? null;

/** 改一站: 这一站的几个角色一起改; 其它站不动 */
export function setLane(roles: Record<string, string>, k: LaneKey, id: string | null): Record<string, string> {
  const next = { ...roles };
  for (const r of laneOf(k).roles) { if (id) next[r] = id; else delete next[r]; }
  return next;
}

export type Preset = { id: string; zh: string; en: string; roles: Record<string, string>; hubs: string[] };

/** 一家里挑一个最适合的账号 (能派、剩得多) */
const bestOf = (opts: AccountOption[], hub: string) => opts.find((o) => o.hub === hub && !o.off && !o.low) ?? opts.find((o) => o.hub === hub && !o.off);

/**
 * 常用搭配 (点一下整条线就配好): 全自动 / Claude 规划 · Codex 审查 / Codex 规划 · Claude 审查 / 剩得最多的那家全包。
 *   只给本机能派的; 名字用家名 (不带账号尾巴)。
 */
export function presetsOf(opts: AccountOption[]): Preset[] {
  const out: Preset[] = [{ id: 'auto', zh: '全自动', en: 'All auto', roles: {}, hubs: [] }];
  const claude = bestOf(opts, 'claude_code');
  const codex = bestOf(opts, 'codex');
  const short = (h: string) => (h === 'claude_code' ? 'Claude' : (HUB_NAME as Record<string, string>)[h] ?? h);
  const pair = (a: AccountOption, b: AccountOption): Preset => ({
    id: `pair:${a.hub}:${b.hub}`, zh: `${short(a.hub)} 规划 · ${short(b.hub)} 审查`, en: `${short(a.hub)} plans · ${short(b.hub)} reviews`,
    roles: { ...setLane({}, 'plan', a.id), ...setLane({}, 'review', b.id) }, hubs: [a.hub, b.hub],
  });
  if (claude && codex) { out.push(pair(claude, codex)); out.push(pair(codex, claude)); }
  /* 剩得最多的一家: 规划 + 执行都给它, 审查自动 (自动会换家) */
  const top = opts.filter((o) => !o.off && !o.low && o.left != null).sort((a, b) => (b.left ?? 0) - (a.left ?? 0))[0];
  if (top) {
    const n = short(top.hub);
    out.push({ id: `solo:${top.hub}`, zh: `${n} 全包`, en: `${n} does it all`, roles: { ...setLane({}, 'plan', top.id), ...setLane({}, 'build', top.id) }, hubs: [top.hub] });
  }
  return out;
}

/** 现在的分工正好是哪个搭配 (只看三站) */
export function presetMatch(roles: Record<string, string>, presets: Preset[]): string | null {
  const key = (r: Record<string, string>) => LANES.map((l) => laneValue(r, l.key) ?? '').join('|');
  const cur = key(roles);
  return presets.find((p) => key(p.roles) === cur)?.id ?? null;
}

/** 一个仓库记住的分工 → 跟首页一样的三站 (这一站没记 = null = 跟调度页); auto = 全是开工时自动记的 */
export function repoLanes(rows: PinRow[]): { lanes: Array<{ key: LaneKey; accountId: string | null }>; auto: boolean } {
  const by = new Map(rows.map((r) => [r.role, r.accountId]));
  return {
    lanes: LANES.map((l) => ({ key: l.key, accountId: l.roles.map((r) => by.get(r)).find(Boolean) ?? null })),
    auto: rows.length > 0 && rows.every((r) => r.auto),
  };
}

/** 「规则」那一行的摘要: 只说最影响体验的三样 */
export function rulesSummary(c: DirectorConfig, zh: boolean): string {
  const confirm = { always: zh ? '每次确认' : 'Always confirm', big: zh ? '大任务确认' : 'Confirm large', never: zh ? '不确认' : 'No confirm' }[c.confirm];
  const review = c.review ? (zh ? `审查 ${c.reviewRounds} 轮` : `${c.reviewRounds} review rounds`) : (zh ? '不审查' : 'No review');
  const par = c.maxParallel ? (zh ? `并发 ${c.maxParallel}` : `Max ${c.maxParallel}`) : (zh ? '并发不限' : 'No cap');
  return [confirm, review, par].join(' · ');
}

export const shortDate =(ms: number, zh: boolean): string => {
  if (!ms) return '';
  const d = new Date(ms);
  return zh ? `${d.getMonth() + 1}-${d.getDate()}` : d.toLocaleDateString('en', { month: 'short', day: 'numeric' });
};
