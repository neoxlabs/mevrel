/**
 * O-10 / O-11 额度总览: 已全面关闭所有后台定时轮询、外部 CLI 拉起与联网额度/余额探测，
 * 仅保留纯本机文件只读估算（不碰钥匙串、不拉起 CLI、不发任何外部网络请求）。
 */
import * as os from 'node:os';
import * as path from 'node:path';
import { dailyPeaks, recordQuotaSnapshot } from './quotaHistory.js';

export type RosterWindow = {
  label: string; usedPercent: number; resetsAt: number | null; estimated?: boolean;
  /** 反重力: 组名 / 窗口 (周 · 5 小时) / 组里共用这份额度的模型 */
  group?: string; window?: string; models?: string[];
  /** 积分型: 一行小字 (余 493.08 / 500) */
  note?: string;
  /** 窗口有多长 (分钟): 列表迷你双轨用它算「时间过了多少」; 不知道就不传 (按名字猜) */
  windowMinutes?: number;
  /** 按次数计的 (GLM Coding Plan / ZCode 客户端报的桶): 用了 / 一共 —— 界面画计数格 */
  count?: { used: number; total: number; unit?: string };
};
export type RosterRow = {
  agentId: string;
  plan?: string;
  /** 最紧的窗口 (已用最多); null = 没有百分比可说 */
  usedPercent: number | null;
  resetsAt: number | null;
  windows: RosterWindow[];
  /** C-09 近 7 天每天的峰值 % (旧 → 新, 没记录 = null) */
  history?: Array<number | null>;
  /** B-05 钱包型 (DeepSeek 官方账号): 余额 */
  balance?: { currency: string; amount: number };
  /** 11-28 钱包型: 近 30 天每天最后的余额 (旧 → 新, 没记录 = null), 界面画余额跑道 */
  balanceHistory?: Array<number | null>;
  /** 积分型 (WorkBuddy 账户): 剩余 / 总量, 总览条直接显示剩余积分数 */
  credits?: { remaining: number; total: number; unit: 'credit'; packs?: Array<{ name: string; remaining: number; total: number; expiresAt?: number }> };
  /** 没有百分比时的一句: 「余额 ¥0.00」「运行 Kimi 以刷新」 */
  hint?: string;
  /** 失败时的可执行动作: 去设置 / 打开官网 / 重新登录 */
  action?: { kind: 'open-settings' | 'open-url' | 'relogin' | 'refresh'; label: string; url?: string; agentId?: string };
  /** 后台正在问 (界面过几秒再取) */
  pending?: boolean;
  /** 多账号的家: 每个账号最紧的那个 */
  accounts?: Array<{ label: string; usedPercent: number | null; windows?: RosterWindow[]; plan?: string; active?: boolean }>;
  at: number;
};

const winLabel = (min: number | null | undefined): string => (min === 300 ? '5 小时' : min === 10_080 ? '周' : min ? (min % 1440 === 0 ? `${min / 1440} 天` : `${Math.round(min / 60)} 小时`) : '窗口');
const tightest = (ws: RosterWindow[]) => ws.reduce<RosterWindow | null>((a, w) => (!a || w.usedPercent > a.usedPercent ? w : a), null);
const row = (agentId: string, windows: RosterWindow[], extra: Partial<RosterRow> = {}): RosterRow => {
  const t = tightest(windows);
  const credits = extra.credits;
  return { agentId, usedPercent: credits ? null : t ? t.usedPercent : null, resetsAt: t?.resetsAt ?? null, windows, at: Date.now(), ...extra };
};
type Win = { usedPercent: number; windowMinutes: number | null; resetsAt: number | null } | null | undefined;
const fromLimits = (rl: { primary?: Win; secondary?: Win } | null | undefined, estimated = false): RosterWindow[] =>
  [rl?.primary, rl?.secondary].filter((w): w is NonNullable<Win> => !!w).map((w) => ({ label: winLabel(w.windowMinutes), usedPercent: Math.round(w.usedPercent), resetsAt: w.resetsAt, ...(w.windowMinutes ? { windowMinutes: w.windowMinutes } : {}), ...(estimated ? { estimated } : {}) }));

export async function quotaRoster(_force = false): Promise<RosterRow[]> {
  const out: RosterRow[] = [];
  const v = await import('../director/vendors.js');
  /* 仅做纯本地文件只读读取，不启动任何定时轮询、不拉起 CLI、不发起外部网络/IPC 探测 */
  try {
    const { claudeQuotaFor } = await import('./claudeQuota.js');
    const c = await claudeQuotaFor(v.preferredAccount('claude').configDir) as { rateLimits?: { primary?: Win; secondary?: Win; source?: string; planType?: string | null } } | null;
    if (c) {
      const ws = fromLimits(c.rateLimits, c.rateLimits?.source === 'claude-local-estimate');
      out.push(row('claude_code', ws, { ...(c.rateLimits?.planType ? { plan: c.rateLimits.planType } : {}), ...(ws.length ? {} : { hint: '用一次 Claude Code 后显示' }) }));
    }
  } catch { /* 没装 */ }
  try {
    const { zcodeInfo } = await import('./accountInfo.js');
    const z = zcodeInfo();
    if (z.loggedIn) {
      const ws = z.meters.filter((m) => m.total > 0).map((m) => ({ label: m.name, usedPercent: Math.round((m.used / m.total) * 100), resetsAt: m.resetAt ?? null }));
      out.push(row('zcode', ws, { ...(z.plan ? { plan: z.plan } : {}), ...(ws.length ? {} : { hint: '打开一次 ZCode 刷新' }) }));
    }
  } catch { /* 没装 */ }
  try {
    const { workbuddyInfo } = await import('./accountInfo.js');
    if (workbuddyInfo().loggedIn) {
      const { workbuddyQuota } = await import('./authModes.js');
      const q = workbuddyQuota([path.join(os.homedir(), '.workbuddy', 'projects'), path.join(os.homedir(), '.codebuddy', 'projects')]);
      const ws = q.last && typeof q.last.percent === 'number' ? [{ label: '额度', usedPercent: Math.round(q.last.percent), resetsAt: q.last.resetAt ?? null }] : [];
      out.push(row('workbuddy', ws, ws.length ? {} : { hint: '用一次 WorkBuddy 后显示' }));
    }
  } catch { /* 没装 */ }
  try {
    const h = recordQuotaSnapshot(out.filter((r) => !r.pending));
    for (const r of out) { if (r.credits) continue; const d = dailyPeaks(h[r.agentId], 90); if (d.some((x) => x !== null)) r.history = d; }
  } catch { /* 历史不影响主数据 */ }
  return out;
}
