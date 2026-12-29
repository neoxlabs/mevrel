import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { Meter } from './accountInfo.js';
import { neoxUa as getNeoxUserAgent } from './neoxUa.js';

export type ProviderBalance =
  | { ok: true; kind: 'balance'; currency: string; available: number; used?: number; granted?: number; provider?: string; at: number }
  | { ok: false; error: string; at: number };
export type ZcodeQuota =
  | { ok: true; kind: 'zcode'; plan: string | null; planEndsAt?: number; meters: Meter[]; at: number }
  | { ok: false; error: string; at: number };

type Fetch = (url: string, init: { method?: string; headers: Record<string, string>; signal?: AbortSignal }) => Promise<{ status: number; json(): Promise<any> }>;
const num = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};
const r2 = (n: number) => Math.round(n * 100) / 100;
const sec = (v: unknown) => (typeof v === 'number' && v > 0 ? (v < 1e12 ? v * 1000 : v) : undefined);

/* ── ZCode ─────────────────────────────────────────────────────────────── */

/** 客户端 (Electron) 的 userData 目录: 会话 JWT 在 session/Partitions/<分区>/Local Storage/leveldb 里 */
export function zcodeUserData(home = os.homedir(), env: NodeJS.ProcessEnv = process.env, platform = process.platform): string {
  if (env.ZCODE_USER_DATA) return env.ZCODE_USER_DATA;
  if (platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'ZCode');
  if (platform === 'win32') return path.join(env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'ZCode');
  return path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'ZCode');
}

/** 从 JWT 里读 iat (用来挑最新的一份) */
export function jwtIssuedAt(token: string): number | null {
  const m = /^[A-Za-z0-9_-]+\.([A-Za-z0-9_-]+)\.[A-Za-z0-9_-]+$/.exec(token.trim());
  if (!m) return null;
  try {
    const j = JSON.parse(Buffer.from(m[1], 'base64url').toString('utf8'));
    return typeof j?.iat === 'number' ? j.iat * 1000 : null;
  } catch { return null; }
}

/** 在客户端的 Local Storage 里找最新的 zcodejwttoken (纯函数: 给若干文件内容) */
export function newestZcodeJwt(texts: string[]): string | null {
  let best: { t: string; at: number } | null = null;
  for (const text of texts) {
    for (const m of text.matchAll(/eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g)) {
      const at = jwtIssuedAt(m[0]);
      if (at !== null && (!best || at > best.at)) best = { t: m[0], at };
    }
  }
  return best?.t ?? null;
}

function readZcodeJwt(ud: string): string | null {
  const texts: string[] = [];
  const root = path.join(ud, 'session', 'Partitions');
  let parts: fs.Dirent[] = [];
  try { parts = fs.readdirSync(root, { withFileTypes: true }); } catch { return null; }
  for (const p of parts) {
    if (!p.isDirectory()) continue;
    const dir = path.join(root, p.name, 'Local Storage', 'leveldb');
    let files: string[] = [];
    try { files = fs.readdirSync(dir); } catch { continue; }
    for (const f of files) {
      if (!/\.(log|ldb)$/.test(f)) continue;
      try {
        const st = fs.statSync(path.join(dir, f));
        if (st.size > 8 * 1024 * 1024) continue;
        texts.push(fs.readFileSync(path.join(dir, f), 'utf8'));
      } catch { /* 跳过锁住的 */ }
    }
  }
  return newestZcodeJwt(texts);
}

/** billing/balance 回执 → 套餐 + 每个权益的额度 (纯函数) */
export function parseZcodeBilling(j: any, now = Date.now()): Pick<Extract<ZcodeQuota, { ok: true }>, 'plan' | 'planEndsAt' | 'meters'> | null {
  if (j && typeof j === 'object' && typeof j.code === 'number' && j.code !== 0) return null;
  const data = j?.data && typeof j.data === 'object' ? j.data : j;
  if (!data) return null;
  const plans: any[] = Array.isArray(data.plans) ? data.plans : [];
  const active = plans.filter((p) => p?.status === 'active').sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0))[0] ?? plans[0];
  const raw: any[] = Array.isArray(data.balances) ? data.balances : Array.isArray(data.entitlements) ? data.entitlements : [];
  const meters: Meter[] = [];
  for (const b of raw) {
    const total = num(b?.total_units) ?? num(b?.grant_units);
    if (total === null || total <= 0) continue;
    const used = num(b?.used_units) ?? (num(b?.remaining_units) !== null ? Math.max(0, total - (num(b.remaining_units) as number)) : 0);
    const resetAt = sec(b?.period_end) ?? sec(b?.effective_at);
    meters.push({ name: String(b?.show_name ?? b?.name ?? b?.entitlement_id ?? '额度'), used: r2(used), total: r2(total), unit: b?.unit_type === 'credit' ? 'credit' : 'token', ...(resetAt ? { resetAt } : {}) });
  }
  if (!plans.length && !meters.length) return null;
  return {
    plan: typeof active?.name === 'string' ? active.name : null,
    planEndsAt: sec(active?.ends_at),
    meters,
  };
}

let zcCache: { at: number; v: ZcodeQuota } | null = null;

/** ZCode 账户额度: 先用本机 JWT 问真实接口; 401 / 没 token 就回错误, 调用方退回日志 */
export async function fetchZcodeQuota(
  opts: { home?: string; env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform; fetchImpl?: Fetch; timeoutMs?: number; force?: boolean } = {},
): Promise<ZcodeQuota> {
  const now = Date.now();
  if (!opts.force && zcCache && now - zcCache.at < 5 * 60_000) return zcCache.v;
  const env = opts.env ?? process.env;
  const jwt = (env.ZCODE_API_KEY || '').trim() || readZcodeJwt(zcodeUserData(opts.home, env, opts.platform));
  if (!jwt) return { ok: false, error: '没找到 ZCode 登录态 (打开一次 ZCode)', at: now };
  const base = (env.ZCODE_BILLING_URL || 'https://zcode.z.ai/api/v1/zcode-plan/billing/balance').replace(/\/+$/, '');
  const f = opts.fetchImpl ?? (fetch as unknown as Fetch);
  try {
    const r = await f(`${base}?app_version=${encodeURIComponent(env.ZCODE_APP_VERSION || '3.18.2')}`, {
      method: 'GET',
      headers: { Authorization: jwt, Accept: 'application/json', 'User-Agent': getNeoxUserAgent() },
      signal: AbortSignal.timeout(opts.timeoutMs ?? 6_000),
    });
    if (r.status === 401 || r.status === 403) {
      const v: ZcodeQuota = { ok: false, error: 'ZCode 登录态过期 (打开一次客户端)', at: now };
      zcCache = { at: now, v };
      return v;
    }
    if (r.status >= 400) return { ok: false, error: `ZCode 额度接口 ${r.status}`, at: now };
    const p = parseZcodeBilling(await r.json(), now);
    if (!p) return { ok: false, error: 'ZCode 没给额度', at: now };
    const v: ZcodeQuota = { ok: true, kind: 'zcode', ...p, at: now };
    zcCache = { at: now, v };
    return v;
  } catch (e) {
    return { ok: false, error: e instanceof Error && e.name === 'TimeoutError' ? 'ZCode 查询超时' : '连不上 ZCode', at: now };
  }
}

/* ── Pi (默认服务商, 多为 new-api 中转) ───────────────────────────────── */

const resolveKey = (v: unknown, env: NodeJS.ProcessEnv): string => {
  if (typeof v !== 'string') return '';
  const s = v.trim();
  const m = /^\{env:([A-Z0-9_]+)\}$/i.exec(s);
  if (m) return (env[m[1]] || '').trim();
  /* models.json 里也有直接写环境变量名的 */
  if (/^[A-Z0-9_]{3,}$/.test(s) && env[s]) return String(env[s]).trim();
  return s;
};

/** 纯函数: 从 Pi 的 models.json / settings.json / auth.json 里挑出默认服务商的地址和 Key */
export function pickPiProvider(models: any, settings: any, auth: any, env: NodeJS.ProcessEnv = process.env): { name: string; baseUrl: string; key: string } | null {
  const providers: Record<string, any> = models?.providers && typeof models.providers === 'object' ? models.providers : {};
  const pref = typeof settings?.defaultProvider === 'string' ? settings.defaultProvider : null;
  const order = pref && providers[pref] ? [pref, ...Object.keys(providers).filter((k) => k !== pref)] : Object.keys(providers);
  for (const name of order) {
    const p = providers[name];
    const baseUrl = typeof p?.baseUrl === 'string' ? p.baseUrl.trim().replace(/\/+$/, '') : '';
    /* auth.json 的 provider 条目优先 (OAuth 的 access token 也在这里) */
    const a = auth?.[name];
    const key = (typeof a?.key === 'string' && a.key) || (typeof a?.access === 'string' && a.access) || resolveKey(p?.apiKey, env);
    if (baseUrl && key) return { name, baseUrl, key };
  }
  return null;
}

/** 中转 (new-api / one-api) 的账户余额: GET {base}/dashboard/billing/credit_grants */
export async function fetchNewApiBalance(baseUrl: string, key: string, f: Fetch = fetch as unknown as Fetch, now = Date.now()): Promise<ProviderBalance> {
  const base = baseUrl.replace(/\/+$/, '');
  const url = `${/\/v1$/i.test(base) ? base : `${base}/v1`}/dashboard/billing/credit_grants`;
  try {
    const r = await f(url, { headers: { Authorization: `Bearer ${key}`, Accept: 'application/json', 'User-Agent': getNeoxUserAgent() }, signal: AbortSignal.timeout(10_000) });
    if (r.status === 401 || r.status === 403) return { ok: false, error: 'Key 无效', at: now };
    if (r.status === 404) return { ok: false, error: '这个服务商没有余额接口', at: now };
    if (r.status >= 400) return { ok: false, error: `查不了 (${r.status})`, at: now };
    const j = await r.json();
    const available = num(j?.total_available);
    if (available === null) return { ok: false, error: '这个服务商没给余额', at: now };
    return {
      ok: true, kind: 'balance', currency: /^CNY$/i.test(String(j?.currency ?? '')) ? 'CNY' : 'USD',
      available: r2(available), ...(num(j?.total_used) !== null ? { used: r2(num(j.total_used) as number) } : {}),
      ...(num(j?.total_granted) !== null ? { granted: r2(num(j.total_granted) as number) } : {}), at: now,
    };
  } catch (e) {
    return { ok: false, error: e instanceof Error && e.name === 'TimeoutError' ? '查询超时' : '连不上服务商', at: now };
  }
}

let piCache: { at: number; v: ProviderBalance & { provider?: string } } | null = null;

export async function fetchPiQuota(opts: { home?: string; env?: NodeJS.ProcessEnv; fetchImpl?: Fetch; now?: number; force?: boolean } = {}): Promise<ProviderBalance & { provider?: string }> {
  const home = opts.home ?? os.homedir();
  const env = opts.env ?? process.env;
  const hit = piCache && Date.now() - piCache.at < 2 * 60_000 ? piCache.v : null;
  if (hit && !opts.force && opts.now === undefined) return hit;
  const dir = env.PI_CODING_AGENT_DIR || path.join(home, '.pi', 'agent');
  const read = (n: string) => { try { return JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8')); } catch { return {}; } };
  const pick = pickPiProvider(read('models.json'), read('settings.json'), read('auth.json'), env);
  const now = opts.now ?? Date.now();
  if (!pick) return { ok: false, error: 'Pi 没配服务商', at: now };
  const b = await fetchNewApiBalance(pick.baseUrl, pick.key, opts.fetchImpl, now);
  const v = b.ok ? { ...b, provider: pick.name } : b;
  if (b.ok && opts.now === undefined) piCache = { at: now, v };
  return v;
}

/* ── OpenCode / Kimi 的说明 ─────────────────────────────────────────── */

/** OpenCode: Zen 余额只在 Console 网页 (客户端没有查余额的接口) */
export function opencodeQuotaHint(home = os.homedir(), env: NodeJS.ProcessEnv = process.env): { site: string; hint: string } {
  const data = env.XDG_DATA_HOME ? path.join(env.XDG_DATA_HOME, 'opencode') : path.join(home, '.local', 'share', 'opencode');
  try {
    const auth = JSON.parse(fs.readFileSync(path.join(data, 'auth.json'), 'utf8'));
    if (auth?.['opencode-go'] || auth?.opencode) return { site: 'https://opencode.ai/console', hint: '余额在 OpenCode Console' };
  } catch { /* 没登 */ }
  return { site: 'https://opencode.ai/console', hint: '登录 OpenCode Console 后可在网页看余额' };
}
