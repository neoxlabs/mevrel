/**
 * O-08 Kimi Code 订阅额度 (Kimi For Coding / Coding Plan): Kimi CLI 自己的做法 (main.mjs managed-usage.ts, Orca kimi-fetcher 同款) ——
 *   GET {KIMI_CODE_BASE_URL | https://api.kimi.com/coding/v1}/usages, Bearer = ~/.kimi-code/credentials/kimi-code.json 的 access_token。
 *   回 { usages: { limit_5h, limit_7d, limit_month_total, limit_month_code: {used_ratio, reset_time} }, boosterWallet }。
 *   只读: token 过期不刷新 (刷新会轮换它的 refresh token, 把 CLI 自己的登录挤掉) —— 让用户跑一次 kimi 再看。
 *   token 只在主进程内存里用这一次, 不落盘不打日志。
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { neoxUa as getNeoxUserAgent } from './neoxUa.js';

export type QuotaWindow = { id: string; label: string; usedPercent: number; resetsAt: number | null };
export type KimiQuota =
  | { ok: true; kind: 'windows'; windows: QuotaWindow[]; booster?: { left: number; total: number; currency: string }; at: number }
  | { ok: false; error: string; at: number };

export function kimiHome(env: NodeJS.ProcessEnv = process.env): string {
  return env.KIMI_CODE_HOME || path.join(os.homedir(), '.kimi-code');
}
export function kimiCredentialsFile(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(kimiHome(env), 'credentials', 'kimi-code.json');
}
export function kimiLoggedIn(env: NodeJS.ProcessEnv = process.env): boolean {
  try { return typeof JSON.parse(fs.readFileSync(kimiCredentialsFile(env), 'utf8'))?.access_token === 'string'; } catch { return false; }
}

const LABEL: Record<string, string> = { limit_5h: '5 小时', limit_7d: '7 天', limit_month_total: '本月', limit_month_code: '本月 Code' };

/** /usages 回执 → 窗口 (纯函数) */
export function parseKimiUsages(j: any): { windows: QuotaWindow[]; booster?: { left: number; total: number; currency: string } } {
  const u = j?.usages ?? {};
  const windows: QuotaWindow[] = [];
  for (const k of ['limit_5h', 'limit_7d', 'limit_month_total', 'limit_month_code']) {
    const e = u[k];
    const r = Number(e?.used_ratio);
    if (!e || !Number.isFinite(r)) continue;
    const t = Date.parse(String(e.reset_time ?? ''));
    windows.push({ id: k, label: LABEL[k], usedPercent: Math.max(0, Math.min(100, Math.round(r * 100))), resetsAt: Number.isFinite(t) ? t : null });
  }
  /* 加油包: amount / amountLeft 是定点数 (Kimi 自己除 FIXED_POINT_CENTS 再 /100) —— 这里只给比例够用 */
  const b = j?.boosterWallet?.balance;
  const total = Number(b?.amount), left = Number(b?.amountLeft);
  const booster = b?.type === 'BOOSTER' && total > 0 ? { left: Number.isFinite(left) ? left : 0, total, currency: String(j?.boosterWallet?.monthlyChargeLimit?.currency || 'USD') } : undefined;
  return { windows, ...(booster ? { booster } : {}) };
}

type Fetch = (url: string, init: { headers: Record<string, string>; signal?: AbortSignal }) => Promise<{ status: number; json(): Promise<any> }>;

export async function fetchKimiQuota(env: NodeJS.ProcessEnv = process.env, f: Fetch = fetch as unknown as Fetch, now = Date.now()): Promise<KimiQuota> {
  let cred: any;
  try { cred = JSON.parse(fs.readFileSync(kimiCredentialsFile(env), 'utf8')); } catch { return { ok: false, error: '没登 Kimi 账号 (kimi login)', at: now }; }
  if (typeof cred?.access_token !== 'string') return { ok: false, error: '登录文件不完整, 跑一次 kimi login', at: now };
  if (typeof cred.expires_at === 'number' && cred.expires_at - now / 1000 < 5) return { ok: false, error: '登录过期了, 跑一次 Kimi 刷新', at: now };
  const base = (env.KIMI_CODE_BASE_URL || 'https://api.kimi.com/coding/v1').replace(/\/+$/, '');
  try {
    const r = await f(`${base}/usages`, { headers: { Authorization: `Bearer ${cred.access_token}`, Accept: 'application/json', 'User-Agent': getNeoxUserAgent() }, signal: AbortSignal.timeout(10_000) });
    if (r.status === 401) return { ok: false, error: '登录过期了, 跑一次 Kimi 刷新', at: now };
    if (r.status === 404) return { ok: false, error: '这个账号没开 Kimi For Coding', at: now };
    if (r.status >= 400) return { ok: false, error: `查不了 (${r.status})`, at: now };
    const p = parseKimiUsages(await r.json());
    return p.windows.length || p.booster ? { ok: true, kind: 'windows', ...p, at: now } : { ok: false, error: '官方没给额度', at: now };
  } catch (e) {
    return { ok: false, error: e instanceof Error && e.name === 'TimeoutError' ? '查询超时' : '连不上 Kimi', at: now };
  }
}
