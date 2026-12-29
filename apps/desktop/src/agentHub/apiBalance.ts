import { neoxUa as getNeoxUserAgent } from './neoxUa.js';
import { safeError } from './redact.js';

/** O-06 new-api 令牌自己的信息: 令牌名 / 这个令牌一共用了多少 ($) / 到期 */
type TokenExtra = { tokenName?: string; usedTotal?: number; expiresAt?: number };
export type Balance =
  | { ok: true; kind: 'balance'; currency: string; available: number; /** 其中赠送的 (DeepSeek bonus_wallets) */ bonus?: number; used?: number; granted?: number; at: number }
  | ({ ok: true; kind: 'limit'; currency: 'USD'; available: number; limit: number; used30d?: number; at: number } & TokenExtra)
  | ({ ok: true; kind: 'unlimited'; currency: 'USD'; used30d?: number; at: number } & TokenExtra)
  | { ok: false; error: string; at: number };

type Fetch = (url: string, init: { headers: Record<string, string>; signal?: AbortSignal }) => Promise<{ status: number; json(): Promise<any> }>;

const UNLIMITED = 1e7;
const ymd = (t: number) => new Date(t).toISOString().slice(0, 10);

export async function fetchBalance(baseUrl: string, key: string, f: Fetch = fetch as unknown as Fetch, now = Date.now()): Promise<Balance> {
  let u: URL;
  try { u = new URL(baseUrl); } catch { return { ok: false, error: '地址不对', at: now }; }
  /* E-03 自己发的请求老实写 Neox, 不冒充谁 */
  const headers = { Authorization: `Bearer ${key}`, 'User-Agent': getNeoxUserAgent() };
  const get = async (url: string) => {
    const r = await f(url, { headers, signal: AbortSignal.timeout(12_000) });
    if (r.status === 401 || r.status === 403) throw new Error('Key 无效或没权限查余额');
    if (r.status >= 400) throw new Error(`查不了 (${r.status})`);
    return r.json();
  };
  try {
    if (/(^|\.)deepseek\.com$/.test(u.hostname)) {
      const j = await get(`${u.origin}/user/balance`);
      const b = (j?.balance_infos ?? [])[0];
      if (!b) return { ok: false, error: '没有余额信息', at: now };
      return { ok: true, kind: 'balance', currency: String(b.currency ?? 'CNY'), available: Number(b.total_balance ?? 0), at: now };
    }
    if (/(^|\.)moonshot\.(cn|ai)$/.test(u.hostname)) {
      const j = await get(`${u.origin}/v1/users/me/balance`);
      return { ok: true, kind: 'balance', currency: u.hostname.endsWith('.cn') ? 'CNY' : 'USD', available: Number(j?.data?.available_balance ?? 0), at: now };
    }
    if (/(^|\.)openrouter\.ai$/.test(u.hostname)) {
      const j = await get(`${u.origin}/api/v1/credits`);
      const total = Number(j?.data?.total_credits ?? 0), used = Number(j?.data?.total_usage ?? 0);
      return { ok: true, kind: 'balance', currency: 'USD', available: Math.round((total - used) * 100) / 100, at: now };
    }
    /* 11-28 通用中转账户余额 (New API / One API / Sub2API): 先问 credit_grants, 再问 Sub2API 的 user/balance。
     * 这两个接口回的是**账户级**余额, 比令牌上限更接近用户想看的「还剩多少钱」。 */
    try {
      const j = await get(`${u.origin}/v1/dashboard/billing/credit_grants`);
      const av = Number(j?.total_available);
      if (Number.isFinite(av)) {
        const used = Number(j?.total_used), granted = Number(j?.total_granted);
        return { ok: true, kind: 'balance', currency: 'USD', available: Math.round(av * 100) / 100, ...(Number.isFinite(used) ? { used: Math.round(used * 100) / 100 } : {}), ...(Number.isFinite(granted) ? { granted: Math.round(granted * 100) / 100 } : {}), at: now };
      }
    } catch { /* 不是 new-api, 或这个 Key 没权限 */ }
    try {
      const { parseSub2Api } = await import('./relayQuota.js');
      for (const url of [`${u.origin}/v1/user/balance`, `${u.origin}/api/v1/user/balance`]) {
        const b = parseSub2Api(await get(url));
        if (b) return { ok: true, kind: 'balance', ...b, at: now };
      }
    } catch { /* 不是 Sub2API */ }
    /* O-06 new-api / one-api 中转: 先问令牌自己的 /api/usage/token (令牌名 / 已用 / 可用 / 是否不限 / 到期);
     * 额度单位是 quota, 500000 = $1。账户总余额要后台的系统访问令牌才查得到, Key 查不了 —— 界面照实说。 */
    try {
      const j = await get(`${u.origin}/api/usage/token`);
      const d = j?.data;
      if ((j?.code === true || j?.success === true) && d && typeof d.total_used === 'number') {
        const usd = (q: number) => Math.round((q / 500_000) * 100) / 100;
        const extra = { usedTotal: usd(d.total_used), ...(typeof d.name === 'string' && d.name ? { tokenName: d.name } : {}), ...(d.expires_at > 0 ? { expiresAt: d.expires_at * 1000 } : {}) };
        if (d.unlimited_quota) return { ok: true, kind: 'unlimited', currency: 'USD', ...extra, at: now };
        return { ok: true, kind: 'limit', currency: 'USD', available: usd(d.total_available ?? 0), limit: usd(d.total_granted ?? 0), ...extra, at: now };
      }
    } catch { /* 不是 new-api, 走下面的 OpenAI 计费接口 */ }
    /* OpenAI 兼容中转 */
    const base = baseUrl.replace(/\/+$/, '');
    const sub = await get(`${base}/dashboard/billing/subscription`);
    const limit = Number(sub?.hard_limit_usd ?? 0);
    let used30d: number | undefined;
    try {
      const use = await get(`${base}/dashboard/billing/usage?start_date=${ymd(now - 30 * 86_400_000)}&end_date=${ymd(now + 86_400_000)}`);
      if (typeof use?.total_usage === 'number') used30d = Math.round(use.total_usage) / 100;
    } catch { /* 有的中转不给 usage */ }
    if (!limit || limit >= UNLIMITED) return { ok: true, kind: 'unlimited', currency: 'USD', ...(used30d != null ? { used30d } : {}), at: now };
    return { ok: true, kind: 'limit', currency: 'USD', limit, available: Math.max(0, Math.round((limit - (used30d ?? 0)) * 100) / 100), ...(used30d != null ? { used30d } : {}), at: now };
  } catch (e) {
    return { ok: false, error: safeError(e), at: now };
  }
}

const cache = new Map<string, Balance>();
export async function cachedBalance(cacheKey: string, baseUrl: string, key: string, force = false): Promise<Balance> {
  const c = cache.get(cacheKey);
  if (!force && c && Date.now() - c.at < 5 * 60_000) return c;
  const b = await fetchBalance(baseUrl, key);
  cache.set(cacheKey, b);
  return b;
}

/**
 * O-05 DeepSeek 官方账号余额 (DSH 桌面客户端里登的那个账号, 不是 API Key):
 *   照 DSH 自己的做法 (@deepseek-ai/dsh-deepseek-account: details.ts / protocol.ts) ——
 *   GET {issuer}/api/v0/users/get_user_summary, 头 x-dsh-auth-token = ~/.dsh/.credentials.yaml 里
 *   deepseek-account-platform/default 的 token; 回 {code, data:{biz_code, biz_data:{normal_wallets, bonus_wallets}}}。
 *   token 只在内存里用这一次, 不落盘不打日志; issuer 必须是 platform.deepseek.com (别处的 token 不往外送)。
 */
export function dshAccountGrant(yaml: string): { token: string; issuer: string } | null {
  const lines = yaml.split('\n');
  const at = lines.findIndex((l) => /^ {2}deepseek-account-platform\/default:\s*$/.test(l));
  if (at < 0) return null;
  let token = '', issuer = '';
  for (let i = at + 1; i < lines.length && !/^ {2}\S/.test(lines[i]) && !/^\S/.test(lines[i]); i++) {
    const m = /^\s+(token|issuer):\s*["']?([^"'\s]+)["']?\s*$/.exec(lines[i]);
    if (m) { if (m[1] === 'token') token = m[2]; else issuer = m[2]; }
  }
  return token && issuer ? { token, issuer } : null;
}

export async function fetchDshAccountBalance(yaml: string, f: Fetch = fetch as unknown as Fetch, now = Date.now()): Promise<Balance & { bonus?: number }> {
  const g = dshAccountGrant(yaml);
  if (!g) return { ok: false, error: '没登 DeepSeek 账号', at: now };
  let origin: string;
  try { const u = new URL(g.issuer); if (u.protocol !== 'https:' || !/(^|\.)deepseek\.com$/.test(u.hostname)) throw new Error(); origin = u.origin; } catch { return { ok: false, error: '登录来源不是 DeepSeek 官方, 不查', at: now }; }
  try {
    const r = await f(`${origin}/api/v0/users/get_user_summary`, {
      headers: { 'x-dsh-auth-token': g.token, 'x-client-platform': process.platform === 'win32' ? 'desktop-win' : 'desktop-mac', accept: 'application/json', 'User-Agent': getNeoxUserAgent() },
      signal: AbortSignal.timeout(15_000),
    });
    if (r.status === 401) return { ok: false, error: '登录过期了, 在客户端里重新登', at: now };
    if (r.status >= 400) return { ok: false, error: `查不了 (${r.status})`, at: now };
    const j = await r.json();
    if (j?.code === 40003) return { ok: false, error: '登录过期了, 在客户端里重新登', at: now };
    const d = j?.data;
    if (!d || d.biz_code !== 0) return { ok: false, error: '官方接口没给余额', at: now };
    const sum = (ws: unknown) => (Array.isArray(ws) ? ws : []).reduce((a: { cur: string; v: number }, w: any) => ({ cur: a.cur || String(w?.currency ?? ''), v: a.v + (Number(w?.balance) || 0) }), { cur: '', v: 0 });
    const n = sum(d.biz_data?.normal_wallets), b = sum(d.biz_data?.bonus_wallets);
    return { ok: true, kind: 'balance', currency: n.cur || b.cur || 'CNY', available: Math.round((n.v + b.v) * 100) / 100, ...(b.v > 0 ? { bonus: Math.round(b.v * 100) / 100 } : {}), at: now };
  } catch (e) {
    return { ok: false, error: e instanceof Error && e.name === 'TimeoutError' ? '查询超时' : '连不上 DeepSeek 官方', at: now };
  }
}
