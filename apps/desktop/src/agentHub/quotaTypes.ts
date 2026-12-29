
export type QuotaWindowKind = 'session' | 'daily' | 'weekly' | 'monthly' | 'other';
export type QuotaWindow = {
  id: string;
  kind: QuotaWindowKind;
  label: string;
  /** 0~100 */
  usedPercent: number;
  resetsAt?: number;
  /** 按次数计的 (GLM Coding Plan): 用了几次 / 一共几次 —— 界面画计数格「412 / 600 · 剩 188 次」 */
  count?: { used: number; total: number; unit?: string };
};
export type QuotaBalance = {
  /** CNY / USD / credits */
  currency: string;
  available: number;
  used?: number;
  granted?: number;
};
export type QuotaSource = 'official-api' | 'official-cli' | 'local-state' | 'relay-balance' | 'console-session';
export type QuotaRisk = 'safe' | 'ban-risk';
export type QuotaErrorKind =
  | 'not-installed'
  | 'not-signed-in'
  | 'expired'
  | 'no-api'
  | 'risk-blocked'
  | 'timeout'
  | 'network'
  | 'http'
  | 'parse';
export type QuotaActionKind = 'open-settings' | 'open-url' | 'relogin' | 'refresh';
export type QuotaAction = { kind: QuotaActionKind; label: string; url?: string; agentId?: string };
export type QuotaError = { kind: QuotaErrorKind; message: string; action?: QuotaAction };

export type QuotaSnapshot = {
  agentId: string;
  /** 账号标识 (邮箱 / 渠道名 / 本地账号目录), 用于多账号 */
  account?: string;
  plan?: string;
  planEndsAt?: number;
  windows: QuotaWindow[];
  balance?: QuotaBalance;
  source: QuotaSource;
  risk: QuotaRisk;
  error?: QuotaError;
  at: number;
};

/** 额度行最紧的窗口; 没有窗口返回 null (积分 / 钱包型) */
export function tightestWindow(s: Pick<QuotaSnapshot, 'windows'>): QuotaWindow | null {
  return s.windows.reduce<QuotaWindow | null>((a, w) => (!a || w.usedPercent > a.usedPercent ? w : a), null);
}

/** 归一化: 0~100 取整, 越界夹住 */
export function pct(v: unknown): number {
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(100, Math.round(n)));
}

/** 时间戳归一: 秒 / 毫秒 / ISO 字符串 → 毫秒 */
export function ms(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) return v < 1e12 ? v * 1000 : v;
  if (typeof v === 'string' && v.trim()) {
    const n = Number(v);
    if (Number.isFinite(n) && n > 0) return n < 1e12 ? n * 1000 : n;
    const t = Date.parse(v);
    if (Number.isFinite(t)) return t;
  }
  return undefined;
}

/** 窗口类型 → 中文 / 英文标签 (界面不再自己拼) */
export function windowLabel(kind: QuotaWindowKind, zh: boolean): string {
  if (kind === 'session') return zh ? '5 小时' : '5h';
  if (kind === 'daily') return zh ? '今日' : 'Daily';
  if (kind === 'weekly') return zh ? '本周' : 'Weekly';
  if (kind === 'monthly') return zh ? '本月' : 'Monthly';
  return zh ? '额度' : 'Quota';
}

/** 给界面的一句话: 失败时永远是「发生了什么 + 点哪」 */
export function errorSnapshot(agentId: string, e: QuotaError, source: QuotaSource = 'official-api', risk: QuotaRisk = 'safe'): QuotaSnapshot {
  return { agentId, windows: [], source, risk, error: e, at: Date.now() };
}

export function okSnapshot(s: Omit<QuotaSnapshot, 'at'> & { at?: number }): QuotaSnapshot {
  return { ...s, at: s.at ?? Date.now() };
}

/** 风险策略: 封号风险的家只允许这些来源 (用户 11-28: 「反重力明确是封号, 但读中转账号余额没问题」) */
export function allowedSource(risk: QuotaRisk, source: QuotaSource): boolean {
  if (risk === 'safe') return true;
  return source === 'official-cli' || source === 'relay-balance' || source === 'local-state';
}
