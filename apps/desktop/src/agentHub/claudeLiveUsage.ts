import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { RateLimitInfo, RateLimitWindow } from '../director/usageMeter.js';

export type UsageGateInput = {
  egress: { country: string | null; ip: string | null } | null;
  lastRunCountry: string | null;
  deny: string[];
  expectCountry?: string;
  lockIp?: string;
  hasToken: boolean;
  timeZone?: string;
};
export type UsageGate = { allow: true; notes: string[] } | { allow: false; reason: string; notes: string[] };

/** 时区 → 国家 (只放常见的; 认不出就不提醒) */
const TZ_COUNTRY: Record<string, string> = {
  'Asia/Shanghai': 'CN', 'Asia/Chongqing': 'CN', 'Asia/Urumqi': 'CN', 'Asia/Hong_Kong': 'HK', 'Asia/Taipei': 'TW', 'Asia/Tokyo': 'JP', 'Asia/Seoul': 'KR',
  'Asia/Singapore': 'SG', 'Europe/London': 'GB', 'Europe/Berlin': 'DE', 'Europe/Paris': 'FR', 'America/New_York': 'US', 'America/Chicago': 'US',
  'America/Denver': 'US', 'America/Los_Angeles': 'US', 'America/Phoenix': 'US', 'America/Toronto': 'CA', 'Australia/Sydney': 'AU',
};

export function usageGate(i: UsageGateInput): UsageGate {
  const notes: string[] = [];
  const country = i.egress?.country?.toUpperCase() ?? null;
  const tzc = i.timeZone ? TZ_COUNTRY[i.timeZone] : undefined;
  if (tzc && country && tzc !== country) notes.push(`系统时区是 ${i.timeZone}, 出口在 ${country} —— Claude Code 平时也是这样跑的, 不额外拦`);
  if (!i.hasToken) return { allow: false, reason: '读不到 Claude Code 的登录 (先在终端里跑一次 claude 登录)', notes };
  if (!i.egress || !country) return { allow: false, reason: '测不出现在的出口, 为稳妥没有去问', notes };
  if (i.deny.map((x) => x.toUpperCase()).includes(country)) return { allow: false, reason: `出口在 ${country}, 是你设的禁止地区`, notes };
  if (i.expectCountry && country !== i.expectCountry.toUpperCase()) return { allow: false, reason: `出口在 ${country}, 你设了只从 ${i.expectCountry.toUpperCase()} 出去`, notes };
  if (i.lockIp && i.egress.ip && i.egress.ip.toLowerCase() !== i.lockIp.toLowerCase()) return { allow: false, reason: `出口 IP 变了 (锁定的是 ${i.lockIp})`, notes };
  if (i.lastRunCountry && i.lastRunCountry.toUpperCase() !== country) {
    return { allow: false, reason: `出口从 ${i.lastRunCountry.toUpperCase()} 变成了 ${country}, 跟你平时用 Claude Code 的不一样, 先不问`, notes };
  }
  return { allow: true, notes };
}

type UsageWin = { utilization?: number; used_percentage?: number; resets_at?: string | number | null };
/** 接口回包 → 跟账本同一个形状 (5 小时 = primary, 7 天 = secondary); 认不出返回 null (纯函数) */
export function parseOAuthUsage(j: unknown, at: number): RateLimitInfo | null {
  if (!j || typeof j !== 'object') return null;
  const o = j as Record<string, unknown>;
  const win = (raw: unknown, minutes: number): RateLimitWindow | null => {
    if (!raw || typeof raw !== 'object') return null;
    const w = raw as UsageWin;
    const used = typeof w.utilization === 'number' ? w.utilization : typeof w.used_percentage === 'number' ? w.used_percentage : null;
    if (used === null || !Number.isFinite(used)) return null;
    let resetsAt: number | null = null;
    if (typeof w.resets_at === 'number') resetsAt = w.resets_at > 1e10 ? w.resets_at : w.resets_at * 1000;
    else if (typeof w.resets_at === 'string' && w.resets_at) { const t = Date.parse(w.resets_at); resetsAt = Number.isFinite(t) ? t : null; }
    return { usedPercent: Math.max(0, Math.min(100, used)), windowMinutes: minutes, resetsAt };
  };
  const primary = win(o.five_hour, 300);
  const secondary = win(o.seven_day, 10_080);
  if (!primary && !secondary) return null;
  return { source: 'claude-oauth-usage', primary, secondary, planType: null, limitId: null, reached: null, credits: null, at };
}

/** 本机 Claude Code 的登录令牌: mac 钥匙串 (security 命令, 跟 Claude Code 存的时候同一个工具) / 其他系统 .credentials.json */
export function readClaudeAccessToken(configDir: string, service: string, run = execFile): Promise<string | null> {
  if (process.platform !== 'darwin') {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(configDir, '.credentials.json'), 'utf8'));
      return Promise.resolve(typeof j?.claudeAiOauth?.accessToken === 'string' ? j.claudeAiOauth.accessToken : null);
    } catch { return Promise.resolve(null); }
  }
  return new Promise((resolve) => {
    run('/usr/bin/security', ['find-generic-password', '-s', service, '-w'], { timeout: 4000, encoding: 'utf8' }, (e, out) => {
      if (e) { resolve(null); return; }
      try { const t = JSON.parse(String(out).trim())?.claudeAiOauth?.accessToken; resolve(typeof t === 'string' && t ? t : null); } catch { resolve(null); }
    });
  });
}

export type LiveUsage =
  | { ok: true; rateLimits: RateLimitInfo; at: number; notes: string[] }
  | { ok: false; off?: true; reason: string; at: number; notes: string[] };

export type LiveUsageDeps = {
  enabled: () => boolean;
  token: () => Promise<string | null>;
  egress: () => Promise<{ country: string | null; ip: string | null } | null>;
  gateExtra: () => Omit<UsageGateInput, 'egress' | 'hasToken'>;
  /** 走这家自己的出口发请求: 回 HTTP 状态和正文 */
  get: (url: string, headers: Record<string, string>) => Promise<{ status: number; body: string } | null>;
  version: () => Promise<string | null>;
  now?: () => number;
};

const MIN_GAP_MS = 5 * 60_000;
const cache = new Map<string, LiveUsage>();

export async function claudeLiveUsage(key: string, deps: LiveUsageDeps, force = false): Promise<LiveUsage> {
  const now = (deps.now ?? Date.now)();
  if (!deps.enabled()) return { ok: false, off: true, reason: '没开「现查额度」', at: now, notes: [] };
  const hit = cache.get(key);
  /* 最快 5 分钟问一次; 「刷新」也不例外 (Orca 的下限同样是 5 分钟) */
  if (hit && now - hit.at < MIN_GAP_MS && (!force || hit.ok)) return hit;
  const [token, egress] = await Promise.all([deps.token(), deps.egress()]);
  const gate = usageGate({ ...deps.gateExtra(), egress, hasToken: !!token });
  if (!gate.allow) { const r: LiveUsage = { ok: false, reason: gate.reason, at: now, notes: gate.notes }; cache.set(key, r); return r; }
  const ver = (await deps.version().catch(() => null)) ?? '2.1.0';
  const res = await deps.get('https://api.anthropic.com/api/oauth/usage', {
    Authorization: `Bearer ${token}`,
    'anthropic-beta': 'oauth-2025-04-20',
    'User-Agent': `claude-code/${ver}`,
    Accept: 'application/json',
  }).catch(() => null);
  let r: LiveUsage;
  if (!res) r = { ok: false, reason: '没连上 Anthropic (出口网络不通)', at: now, notes: gate.notes };
  else if (res.status === 401) r = { ok: false, reason: '登录令牌过期了 —— 下次用 Claude Code 时它会自己续上, Mevrel 不替它续', at: now, notes: gate.notes };
  else if (res.status === 429) r = { ok: false, reason: '问得太勤被限流了, 过一会儿再看', at: now, notes: gate.notes };
  else if (res.status < 200 || res.status >= 300) r = { ok: false, reason: `接口回了 ${res.status}`, at: now, notes: gate.notes };
  else {
    let parsed: RateLimitInfo | null = null;
    try { parsed = parseOAuthUsage(JSON.parse(res.body), now); } catch { /* 回包不是 JSON */ }
    r = parsed ? { ok: true, rateLimits: parsed, at: now, notes: gate.notes } : { ok: false, reason: '回包认不出', at: now, notes: gate.notes };
  }
  cache.set(key, r);
  return r;
}

export function __resetClaudeLiveUsage(): void { cache.clear(); }
