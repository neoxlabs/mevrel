/**
 * 账号卡的额度行 (HubAcctCard) 从各家数据里取「最该一眼看到的那一个」—— 纯函数, 有单测。
 *
 * 规矩 (11-27 晚用户): 账号卡只说「还剩多少 · 什么时候重置 / 到期」; 花了多少钱 (累计已用 / 30 天花费 /
 * 本机累计) 一律不进账号卡, 那是概览和用量页的事。
 */
import type { AcctQuota } from './HubAcctCard';
import { leftTone } from './HubAcctCard';
import { resetAt } from './hubControls';

export type QuotaWin = { label?: string; usedPercent: number; resetsAt: number | null; note?: string };
type Meter = { name: string; used: number; total: number; unit: 'token' | 'credit'; resetAt?: number };
export type AuthModeLike = {
  kind: 'account' | 'apiKey'; loggedIn: boolean; planEndsAt?: number; meters: Meter[];
  percent?: { label: string; used: number; resetAt?: number };
  checkin?: { checkedIn: boolean; credit: number; streak: number; at: number };
};
export type BalanceLike =
  | { ok: true; kind: 'balance'; currency: string; available: number; bonus?: number }
  | { ok: true; kind: 'limit'; currency: 'USD'; available: number; limit: number; expiresAt?: number; tokenName?: string }
  | { ok: true; kind: 'unlimited'; currency: 'USD'; expiresAt?: number; tokenName?: string }
  | { ok: true; kind: 'windows'; windows: Array<{ id: string; label: string; usedPercent: number; resetsAt: number | null }>; booster?: { left: number; total: number; currency: string } }
  | { ok: true; kind: 'credits'; remaining: number; total: number; used: number; groups: Array<{ kind: string; name: string; total: number; used: number; remaining: number }>; plan: string | null }
  | { ok: false; error: string };

const SYM: Record<string, string> = { CNY: '¥', USD: '$' };
export const moneyText = (v: number, cur: string) => `${SYM[cur] ?? '$'}${v >= 100 ? Math.round(v).toLocaleString() : v.toFixed(2)}`;
/** 积分 / 额度数: 上百取整加千分位, 小的留两位 */
export const countText = (v: number) => (v >= 100 ? Math.round(v).toLocaleString() : String(Math.round(v * 100) / 100));
const tokText = (v: number, zh: boolean) => (v >= 1e8 && zh ? `${Math.round(v / 1e7) / 10}亿` : v >= 1e4 && zh ? `${Math.round(v / 1e3) / 10}万` : v >= 1e6 ? `${Math.round(v / 1e5) / 10}M` : v >= 1e3 ? `${Math.round(v / 100) / 10}K` : String(Math.round(v)));
const md = (t: number) => `${new Date(t).getMonth() + 1}/${new Date(t).getDate()}`;
const ends = (t: number | undefined, zh: boolean) => (t ? (zh ? `${md(t)} 到期` : `ends ${md(t)}`) : '');

/** 几个百分比窗口 (5 小时 / 本周 / 各模型组): 主数字是最紧那个的剩余, 悬停列全部 */
export function windowsQuota(wins: QuotaWin[], zh: boolean): AcctQuota | null {
  if (!wins.length) return null;
  const t = wins.reduce((a, w) => (w.usedPercent > a.usedPercent ? w : a));
  const left = Math.max(0, 100 - Math.round(t.usedPercent));
  const when = resetAt(t.resetsAt, zh) || (t.usedPercent <= 0 ? (zh ? '还没开始计' : 'not started') : '');
  return {
    value: String(left), unit: '%', caption: zh ? '剩余' : 'Left', left, tone: leftTone(left),
    foot: [wins.length > 1 && t.label ? t.label : '', when].filter(Boolean).join(' · '),
    detail: wins.map((w) => `${w.label ?? (zh ? '额度' : 'Quota')}  ${zh ? '剩' : ''}${Math.max(0, 100 - Math.round(w.usedPercent))}%${zh ? '' : ' left'}${resetAt(w.resetsAt, zh) ? ` · ${resetAt(w.resetsAt, zh)}` : ''}${w.note ? ` · ${w.note}` : ''}`),
  };
}

/** 只有本机一份的几家 (WorkBuddy / ZCode / DSH / Kimi / OpenCode / Pi) 的一种登录方式 */
export function authModeQuota(m: AuthModeLike, b: BalanceLike | undefined, wantsBal: boolean, zh: boolean): { quota: AcctQuota | null; hint: string } {
  if (!m.loggedIn && m.kind === 'account') return { quota: null, hint: zh ? '登录后可见' : 'Sign in to see' };
  if (b && !b.ok) {
    const expired = /过期|重新登/.test(b.error);
    return { quota: { value: expired ? (zh ? '登录过期' : 'Expired') : (zh ? '查不到' : 'Unavailable'), caption: zh ? '额度' : 'Quota', err: true, foot: expired ? '' : b.error.slice(0, 24), detail: [b.error] }, hint: '' };
  }
  if (b?.ok && b.kind === 'credits') {
    const left = b.total > 0 ? (b.remaining / b.total) * 100 : null;
    return {
      quota: {
        value: countText(b.remaining), unit: zh ? '积分' : 'cr', caption: zh ? '剩余' : 'Left', left, tone: leftTone(left),
        foot: ends(m.planEndsAt, zh) || (b.plan ?? ''),
        detail: [
          ...b.groups.map((g) => `${g.name}  ${zh ? '剩' : ''}${countText(g.remaining)} / ${countText(g.total)}`),
          ...(m.checkin ? [m.checkin.checkedIn ? (zh ? `今天已签到 · 连签 ${m.checkin.streak} 天` : `Checked in · ${m.checkin.streak}d`) : (zh ? `今天签到可领 ${m.checkin.credit}` : `Check-in: +${m.checkin.credit}`)] : []),
        ],
      },
      hint: '',
    };
  }
  if (b?.ok && b.kind === 'windows' && b.windows.length) {
    const q = windowsQuota(b.windows.map((w) => ({ label: w.label, usedPercent: w.usedPercent, resetsAt: w.resetsAt })), zh)!;
    if (b.booster) q.detail = [...(q.detail ?? []), `${zh ? '加油包' : 'Booster'}  ${Math.round((b.booster.left / b.booster.total) * 100)}%`];
    return { quota: q, hint: '' };
  }
  if (b?.ok && b.kind === 'balance') {
    return { quota: { value: moneyText(b.available, b.currency), caption: zh ? '余额' : 'Balance', tone: b.available < 1 ? 'hot' : undefined, foot: b.bonus ? (zh ? `含赠送 ${moneyText(b.bonus, b.currency)}` : `incl. ${moneyText(b.bonus, b.currency)} bonus`) : ends(m.planEndsAt, zh) }, hint: '' };
  }
  if (b?.ok && b.kind === 'limit') {
    const left = b.limit > 0 ? (b.available / b.limit) * 100 : null;
    return { quota: { value: moneyText(b.available, 'USD'), caption: zh ? '剩余' : 'Left', left, tone: leftTone(left), foot: ends(b.expiresAt, zh) || (zh ? `上限 ${moneyText(b.limit, 'USD')}` : `of ${moneyText(b.limit, 'USD')}`), detail: b.tokenName ? [zh ? `令牌「${b.tokenName}」` : `Token "${b.tokenName}"`] : [] }, hint: '' };
  }
  if (b?.ok && b.kind === 'unlimited') {
    return { quota: { value: zh ? '不限' : 'No cap', caption: zh ? '令牌' : 'Token', foot: ends(b.expiresAt, zh) }, hint: '' };
  }
  if (m.meters.length) {
    const x = m.meters[0]!;
    const rest = Math.max(0, x.total - x.used);
    const left = x.total > 0 ? (rest / x.total) * 100 : null;
    const amt = (v: number) => (x.unit === 'credit' ? countText(v) : tokText(v, zh));
    return {
      quota: { value: amt(rest), caption: zh ? `${x.name} 剩` : `${x.name} left`, left, tone: leftTone(left), foot: resetAt(x.resetAt, zh) || ends(m.planEndsAt, zh),
        detail: m.meters.map((y) => `${y.name}  ${zh ? '剩' : ''}${y.unit === 'credit' ? countText(Math.max(0, y.total - y.used)) : tokText(Math.max(0, y.total - y.used), zh)} / ${y.unit === 'credit' ? countText(y.total) : tokText(y.total, zh)}`) },
      hint: '',
    };
  }
  if (m.percent) {
    const left = Math.max(0, 100 - Math.round(m.percent.used));
    return { quota: { value: String(left), unit: '%', caption: zh ? '剩余' : 'Left', left, tone: leftTone(left), foot: resetAt(m.percent.resetAt, zh) || ends(m.planEndsAt, zh) }, hint: '' };
  }
  if (wantsBal && !b) return { quota: null, hint: zh ? '正在查…' : 'Checking…' };
  return { quota: null, hint: m.kind === 'apiKey' ? (zh ? '这个渠道查不到余额' : 'Balance not available') : (zh ? '这家没有公开额度' : 'No public quota') };
}

/** 概览 / 列表行用的那一份 (主进程 quotaRoster 每家一行) */
export type RosterLike = {
  usedPercent: number | null; resetsAt: number | null; windows: QuotaWin[]; hint?: string; pending?: boolean;
  balance?: { currency: string; amount: number };
  balanceHistory?: Array<number | null>;
  credits?: { remaining: number; total: number };
};
export function rosterQuota(r: RosterLike, zh: boolean): { quota: AcctQuota | null; hint: string } {
  if (r.credits) {
    const left = r.credits.total > 0 ? (r.credits.remaining / r.credits.total) * 100 : null;
    return { quota: { value: countText(r.credits.remaining), unit: zh ? '积分' : 'cr', caption: zh ? '剩余' : 'Left', left, tone: leftTone(left), foot: zh ? `共 ${countText(r.credits.total)}` : `of ${countText(r.credits.total)}`, detail: r.windows.map((w) => `${w.label ?? ''}  ${w.note ?? ''}`.trim()) }, hint: '' };
  }
  if (r.balance) return { quota: { value: moneyText(r.balance.amount, r.balance.currency), caption: zh ? '余额' : 'Balance', tone: r.balance.amount < 1 ? 'hot' : undefined }, hint: '' };
  const q = windowsQuota(r.windows, zh);
  if (q) return { quota: q, hint: '' };
  return { quota: null, hint: r.pending ? (zh ? '正在查…' : 'Checking…') : r.hint ?? (zh ? '没有额度信息' : 'No quota info') };
}

/* ── 列表行 ④ 迷你仪表 (11-28 设计稿) ──
 *   window  → 迷你双轨: elapsed = 最紧那个窗口的时间过了多少 (0~1), left = 还剩多少 %
 *   credits → 迷你包条: 每个包一段 (剩多少比例), 数字 = 总剩余 %
 *   money   → 金额 (见底标红)
 *   none    → —  */
export type RowGauge =
  | { kind: 'window'; left: number; elapsed: number | null; tone?: 'warn' | 'hot' }
  | { kind: 'credits'; left: number; packs: number[]; tone?: 'warn' | 'hot' }
  /** spark: 近几天的余额 (旧 → 新, 至少两点才有), 列表行画一根小走势 */
  | { kind: 'money'; text: string; low: boolean; spark?: number[] }
  | { kind: 'none'; hint: string };

/** 窗口长度: 主进程给了就用; 没给按名字猜 (5 小时 / 周 / 月 / 天) */
export function windowLength(w: { label?: string; windowMinutes?: number }): number | null {
  if (w.windowMinutes && w.windowMinutes > 0) return w.windowMinutes;
  const l = (w.label ?? '').toLowerCase();
  const h = l.match(/(\d+)\s*(小时|h\b|hour)/); if (h) return Number(h[1]) * 60;
  if (/周|week/.test(l)) return 7 * 1440;
  if (/月|month/.test(l)) return 30 * 1440;
  if (/天|日|day/.test(l)) return 1440;
  return null;
}

export function rowGauge(r: RosterLike & { windows: Array<QuotaWin & { windowMinutes?: number }> }, zh: boolean, now = Date.now()): RowGauge {
  if (r.credits) {
    const left = r.credits.total > 0 ? Math.round((r.credits.remaining / r.credits.total) * 100) : 0;
    const packs = r.windows.length > 1 ? r.windows.map((w) => Math.max(0, 1 - w.usedPercent / 100)) : [left / 100];
    return { kind: 'credits', left, packs, tone: leftTone(left) };
  }
  if (r.balance) {
    /* 11-28 设计稿: 钱包行尾 = 一根近 14 天的余额小走势 + 金额 (见底红) */
    const pts = (r.balanceHistory ?? []).slice(-14).filter((v): v is number => v != null);
    if (pts.length) pts[pts.length - 1] = r.balance.amount;
    return { kind: 'money', text: moneyText(r.balance.amount, r.balance.currency), low: r.balance.amount < 1, ...(pts.length >= 2 ? { spark: pts } : {}) };
  }
  if (r.windows.length) {
    const t = r.windows.reduce((a, w) => (w.usedPercent > a.usedPercent ? w : a));
    const left = Math.max(0, 100 - Math.round(t.usedPercent));
    const len = windowLength(t);
    const elapsed = len && t.resetsAt ? Math.min(1, Math.max(0, 1 - (t.resetsAt - now) / (len * 60_000))) : null;
    return { kind: 'window', left, elapsed, tone: leftTone(left) };
  }
  return { kind: 'none', hint: r.pending ? (zh ? '正在查…' : 'Checking…') : r.hint ?? (zh ? '没有额度信息' : 'No quota info') };
}

/** 余额的货币符号: 只看那家接口回的币种 (CNY → ¥, 其它 → $), 跟界面语言无关 */
const CUR_SYM: Record<string, string> = { CNY: '¥', RMB: '¥', USD: '$' };
export function curSym(code: string | undefined): string {
  return CUR_SYM[(code ?? '').toUpperCase()] ?? '$';
}

/** 列表第二行那个词是不是套餐、免费还是付费 (11-28 晚: 「Codex 下面一个灰字 Free 看不出来」→ 做成小标签);
 *  账号来源 (relay-h / a6 / Google) 返回 null, 照旧灰字 */
export function planTier(s: string): 'free' | 'paid' | null {
  if (/free|免费|体验|试用|trial/i.test(s)) return 'free';
  if (/\b(plus|pro|max|team|business|enterprise|ultra|premium)\b|会员|订阅|coding plan|start plan/i.test(s)) return 'paid';
  return null;
}
