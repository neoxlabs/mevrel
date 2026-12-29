/**
 * 11-28 晚 安卓遥控第一步 (内部设计文档): 手机桥的 hub.roster。
 *   跟桌面 Agent 列表同一份数据 (agentHub:list + quotaRoster + CLI 新版), 瘦成手机要的几个字段:
 *   不带任何密钥 / 令牌 / 配置目录, 账号只给「名字 + 套餐 + 剩多少」。纯函数 slimRoster 有单测。
 */
import type { RosterRow } from './quotaRoster.js';

export type MobileRosterItem = {
  id: string;
  name: string;
  installed: boolean;
  running: number;
  /** 第二行那个词 (套餐或账号来源) */
  sub: string;
  /** 套餐标签: free / paid; 账号来源不是套餐 = null */
  tier: 'free' | 'paid' | null;
  /** 迷你仪表: 剩 %、余额、积分; 都没有 = none */
  gauge: { kind: 'left'; percent: number } | { kind: 'money'; currency: string; amount: number } | { kind: 'credits'; remaining: number; total: number } | { kind: 'none' };
  enabled: boolean;
  update?: { current: string; latest: string };
};

type ListItem = { id: string; name: string; installed: boolean; procs?: number; account: { kind: string; label: string }; settings: { enabled?: boolean } };

/** 跟界面 hubAcctModel.planTier 同一条规则 (单测里对过两边一致) */
export function tierOf(s: string): 'free' | 'paid' | null {
  if (/free|免费|体验|试用|trial/i.test(s)) return 'free';
  if (/\b(plus|pro|max|team|business|enterprise|ultra|premium)\b|会员|订阅|coding plan|start plan/i.test(s)) return 'paid';
  return null;
}

const PLAN_NAME: Record<string, string> = { plus: 'Plus', pro: 'Pro', team: 'Team', free: 'Free', business: 'Business', enterprise: 'Enterprise', max: 'Max' };

/** hub.agent: 那一家的额度窗口 + 最近会话 + 最近派活 (各 5 条), 同样不带账号细节 / 配置目录 */
export type MobileAgentDetail = {
  id: string;
  windows: Array<{ label: string; leftPercent: number; resetsAt: number | null; count?: { used: number; total: number; unit?: string } }>;
  balance?: { currency: string; amount: number };
  credits?: { remaining: number; total: number };
  hint?: string;
  sessions: Array<{ id: string; title: string; folder: string | null; lastAt: number; running: boolean }>;
  runs: Array<{ at: number; ok: boolean; task: string | null; durationMs: number; tokens: number | null }>;
};

export function slimAgentDetail(
  id: string,
  row: RosterRow | undefined,
  sessions: Array<{ id: string; title: string; cwd: string | null; lastAt: number; running: boolean }>,
  runs: Array<{ at: number; ok: boolean; task?: string; durationMs: number; tokens: number | null }>,
): MobileAgentDetail {
  return {
    id,
    windows: (row?.windows ?? []).map((w) => ({
      label: w.label,
      leftPercent: Math.max(0, Math.min(100, Math.round(100 - w.usedPercent))),
      resetsAt: w.resetsAt,
      ...(w.count ? { count: w.count } : {}),
    })),
    ...(row?.balance ? { balance: row.balance } : {}),
    ...(row?.credits ? { credits: { remaining: row.credits.remaining, total: row.credits.total } } : {}),
    ...(row?.hint ? { hint: row.hint } : {}),
    /* 目录只给最后一段 (项目名), 不给整条路径 */
    sessions: sessions.slice(0, 5).map((s) => ({ id: s.id, title: s.title, folder: s.cwd ? s.cwd.split(/[\\/]/).filter(Boolean).pop() ?? null : null, lastAt: s.lastAt, running: s.running })),
    runs: runs.slice(0, 5).map((r) => ({ at: r.at, ok: r.ok, task: r.task ?? null, durationMs: r.durationMs, tokens: r.tokens })),
  };
}

/** hub.sessions: 一家的会话分页 (标题 · 项目名 · 几时 · 在跑), 目录只给最后一段 */
export function pageSessions(
  sessions: Array<{ id: string; title: string; cwd: string | null; lastAt: number; running: boolean }>,
  offset: number,
  limit: number,
): { total: number; items: MobileAgentDetail['sessions'] } {
  const o = Math.max(0, Math.floor(offset) || 0);
  const l = Math.max(1, Math.min(100, Math.floor(limit) || 30));
  return {
    total: sessions.length,
    items: sessions.slice(o, o + l).map((s) => ({ id: s.id, title: s.title, folder: s.cwd ? s.cwd.split(/[\\/]/).filter(Boolean).pop() ?? null : null, lastAt: s.lastAt, running: s.running })),
  };
}

export function slimRoster(list: ListItem[], rows: RosterRow[], updates: Record<string, { current: string; latest: string }>): MobileRosterItem[] {
  return list.map((a) => {
    const r = rows.find((x) => x.agentId === a.id);
    const sub = r?.plan ? (PLAN_NAME[r.plan.toLowerCase()] ?? r.plan) : (a.account.kind === 'none' ? '' : a.account.label.split(' · ')[0]);
    const gauge: MobileRosterItem['gauge'] = r?.usedPercent != null ? { kind: 'left', percent: Math.max(0, Math.min(100, Math.round(100 - r.usedPercent))) }
      : r?.balance ? { kind: 'money', currency: r.balance.currency, amount: r.balance.amount }
      : r?.credits ? { kind: 'credits', remaining: r.credits.remaining, total: r.credits.total }
      : { kind: 'none' };
    const u = updates[a.id];
    return {
      id: a.id, name: a.name, installed: a.installed, running: a.procs ?? 0,
      sub, tier: sub ? tierOf(sub) : null, gauge, enabled: a.settings.enabled !== false,
      ...(u ? { update: { current: u.current, latest: u.latest } } : {}),
    };
  });
}
