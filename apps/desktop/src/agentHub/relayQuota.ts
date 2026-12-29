import { neoxUa as getNeoxUserAgent } from './neoxUa.js';
import { ms, okSnapshot, type QuotaBalance, type QuotaSnapshot } from './quotaTypes.js';
import { safeError } from './redact.js';

type Resp = { status: number; json(): Promise<any> };
type Fetch = (url: string, init: { headers: Record<string, string>; signal?: AbortSignal }) => Promise<Resp>;

const USD_Q = 500_000;
const round2 = (n: number) => Math.round(n * 100) / 100;
const num = (v: unknown): number | undefined => {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : undefined;
};

/** base 去掉尾部斜杠; 「计费接口」要带 /v1, 所以给出两种形态 */
export function relayBases(baseUrl: string): { origin: string; v1: string } | null {
  try {
    const u = new URL(baseUrl.trim());
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    const origin = u.origin;
    const path = u.pathname.replace(/\/+$/, '');
    const v1 = /\/v1$/i.test(path) ? `${origin}${path}` : `${origin}/v1`;
    return { origin, v1 };
  } catch {
    return null;
  }
}

function pickBalance(d: any): QuotaBalance | null {
  if (!d || typeof d !== 'object') return null;
  /* 常见字段: total_available / available / balance / remaining / quota / credits */
  const cur = String(d.currency ?? d.unit ?? '').toUpperCase();
  const currency = /^CNY$|^RMB$/.test(cur) ? 'CNY' : cur === 'CREDITS' ? 'credits' : 'USD';
  const available = num(d.total_available) ?? num(d.available) ?? num(d.balance) ?? num(d.remaining) ?? num(d.remaining_quota) ?? num(d.quota) ?? num(d.credits);
  if (available === undefined) return null;
  const used = num(d.total_used) ?? num(d.used) ?? num(d.used_quota);
  const granted = num(d.total_granted) ?? num(d.total) ?? num(d.granted);
  return { currency, available: round2(available), ...(used !== undefined ? { used: round2(used) } : {}), ...(granted !== undefined ? { granted: round2(granted) } : {}) };
}

/** Sub2API: 响应形状在不同版本里差一层, 兼容 {data:{...}} / {data:{user:{...}}} / 顶层 */
export function parseSub2Api(j: any): QuotaBalance | null {
  const cands = [j?.data?.balance, j?.data?.user, j?.data, j?.balance, j?.user, j];
  for (const d of cands) {
    const b = pickBalance(d);
    if (b) return b;
  }
  return null;
}

export async function fetchRelayQuota(baseUrl: string, key: string, opts: { fetchImpl?: Fetch; now?: number; timeoutMs?: number } = {}): Promise<QuotaSnapshot> {
  const bases = relayBases(baseUrl);
  const now = opts.now ?? Date.now();
  const err = (kind: 'not-signed-in' | 'no-api' | 'timeout' | 'network' | 'http', message: string) =>
    ({ agentId: 'relay', windows: [], source: 'relay-balance' as const, risk: 'safe' as const, at: now, error: { kind, message, action: { kind: 'open-settings' as const, label: '检查渠道设置', agentId: 'pi' } } });
  if (!bases) return err('no-api', '渠道地址不对 (要是 http/https 的 Base URL)');
  if (!key) return err('not-signed-in', '没填渠道 Key');
  const f = opts.fetchImpl ?? (fetch as unknown as Fetch);
  const headers = { Authorization: `Bearer ${key}`, Accept: 'application/json', 'User-Agent': getNeoxUserAgent() };
  const get = async (url: string) => {
    const r = await f(url, { headers, signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000) });
    if (r.status === 401 || r.status === 403) throw Object.assign(new Error('key'), { kind: 'not-signed-in' });
    if (r.status === 404) throw Object.assign(new Error('404'), { kind: 'no-api' });
    if (r.status >= 400) throw Object.assign(new Error(String(r.status)), { kind: 'http', status: r.status });
    return r.json();
  };
  const tried: string[] = [];
  try {
    /* ① credit_grants: New API / One API 的账户级余额 */
    for (const u of [`${bases.v1}/dashboard/billing/credit_grants`]) {
      tried.push(u);
      try {
        const j = await get(u);
        const b = pickBalance(j);
        if (b) return okSnapshot({ agentId: 'relay', windows: [], balance: b, source: 'relay-balance', risk: 'safe', at: now });
      } catch (e: any) {
        if (e?.kind === 'not-signed-in') return err('not-signed-in', 'Key 无效或没有余额权限');
      }
    }
    /* ② New API 令牌: /api/usage/token (不限 / 已用 / 到期) */
    tried.push(`${bases.origin}/api/usage/token`);
    try {
      const j = await get(`${bases.origin}/api/usage/token`);
      const d = j?.data;
      if ((j?.code === true || j?.success === true) && d && typeof d.total_used === 'number') {
        const usd = (q: number) => round2(q / USD_Q);
        const avail = usd(d.total_available ?? 0);
        const limit = usd(d.total_granted ?? 0);
        const windows = d.unlimited_quota || !limit
          ? []
          : [{ id: 'token', kind: 'monthly' as const, label: '令牌额度', usedPercent: Math.max(0, Math.min(100, limit > 0 ? Math.round(((limit - avail) / limit) * 100) : 0)), ...(d.expires_at > 0 ? { resetsAt: ms(d.expires_at) } : {}) }];
        return okSnapshot({
          agentId: 'relay', windows, balance: { currency: 'USD', available: avail, ...(limit ? { granted: limit } : {}), used: usd(d.total_used) },
          source: 'relay-balance', risk: 'safe', at: now,
        });
      }
    } catch { /* 不是 new-api */ }
    /* ③ Sub2API: /v1/user/balance, /api/v1/user/balance */
    for (const u of [`${bases.v1}/user/balance`, `${bases.origin}/api/v1/user/balance`]) {
      tried.push(u);
      try {
        const b = parseSub2Api(await get(u));
        if (b) return okSnapshot({ agentId: 'relay', windows: [], balance: b, source: 'relay-balance', risk: 'safe', at: now });
      } catch (e: any) {
        if (e?.kind === 'not-signed-in') return err('not-signed-in', 'Key 无效或没有余额权限');
      }
    }
    /* ④ OpenAI 兼容账单 (有的中转只给令牌级上限) */
    tried.push(`${bases.v1}/dashboard/billing/subscription`);
    try {
      const sub = await get(`${bases.v1}/dashboard/billing/subscription`);
      const limit = num(sub?.hard_limit_usd) ?? 0;
      const ymd = (t: number) => new Date(t).toISOString().slice(0, 10);
      let used30d: number | undefined;
      try {
        const use = await get(`${bases.v1}/dashboard/billing/usage?start_date=${ymd(now - 30 * 86_400_000)}&end_date=${ymd(now + 86_400_000)}`);
        if (typeof use?.total_usage === 'number') used30d = round2(use.total_usage / 100);
      } catch { /* 不给 usage 就算了 */ }
      if (limit > 0 && limit < 1e7) {
        const available = Math.max(0, round2(limit - (used30d ?? 0)));
        return okSnapshot({
          agentId: 'relay', windows: [{ id: 'token', kind: 'monthly', label: '令牌上限', usedPercent: Math.round(((limit - available) / limit) * 100) }],
          balance: { currency: 'USD', available, granted: limit, ...(used30d !== undefined ? { used: used30d } : {}) },
          source: 'relay-balance', risk: 'safe', at: now,
        });
      }
      if (used30d !== undefined) return okSnapshot({ agentId: 'relay', windows: [], balance: { currency: 'USD', available: 0, used: used30d }, source: 'relay-balance', risk: 'safe', at: now });
    } catch { /* 最后一步也不行 */ }
    return err('no-api', '这个渠道没有公开的余额接口');
  } catch (e: any) {
    if (e?.kind === 'not-signed-in') return err('not-signed-in', 'Key 无效或没有余额权限');
    if (e?.kind === 'no-api') return err('no-api', '这个渠道没有公开的余额接口');
    if (e?.name === 'TimeoutError') return err('timeout', '查询超时, 检查网络或代理');
    if (e?.kind === 'http') return err('http', `渠道返回 ${e.status}`);
    return err('network', safeError(e));
  }
}
