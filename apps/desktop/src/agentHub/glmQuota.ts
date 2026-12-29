import { neoxUa as getNeoxUserAgent } from './neoxUa.js';
import { ms, pct, windowLabel, type QuotaSnapshot, type QuotaWindow, type QuotaWindowKind } from './quotaTypes.js';

type Resp = { status: number; json(): Promise<any> };
type Fetch = (url: string, init: { headers: Record<string, string>; signal?: AbortSignal }) => Promise<Resp>;

export type GlmRegion = 'global' | 'cn';
export const GLM_ORIGINS: Record<GlmRegion, string> = {
  global: 'https://api.z.ai',
  cn: 'https://open.bigmodel.cn',
};

/** 从这把 Key 的配置地址猜区域 (海外 api.z.ai / 国内 bigmodel.cn) */
export function glmRegionFor(baseUrl?: string): GlmRegion {
  return baseUrl && /(^|\.)bigmodel\.cn$/i.test(new URL(baseUrl, 'https://x').hostname) ? 'cn' : 'global';
}

const KIND: Record<string, QuotaWindowKind> = {
  tokens_limit: 'session', token_limit: 'session', tokens: 'session',
  weekly_limit: 'weekly', week_limit: 'weekly', weekly: 'weekly',
  daily_limit: 'daily', daily: 'daily',
  monthly_limit: 'monthly', monthly: 'monthly',
  time_limit: 'monthly', tool_limit: 'monthly', web_search: 'monthly', web_read: 'monthly',
};

/** 纯函数: 官方 quota/limit 响应 → 统一窗口 (单测不联网) */
export function parseGlmQuota(j: any): { level?: string; windows: QuotaWindow[]; planEndsAt?: number } | null {
  if (j && typeof j === 'object' && j.success === false) return null;
  const d = j?.data ?? j;
  if (!d || typeof d !== 'object') return null;
  const raw: any[] = Array.isArray(d.limits) ? d.limits : Array.isArray(d.limit) ? d.limit : [];
  const usedOf = (x: any): number | undefined => {
    const total = typeof x?.usage === 'number' ? x.usage : undefined;
    const cur = typeof x?.currentValue === 'number' ? x.currentValue : undefined;
    const left = typeof x?.remaining === 'number' ? x.remaining : undefined;
    if (total && total > 0 && (cur !== undefined || left !== undefined)) {
      const used = cur ?? total - (left ?? 0);
      return (used / total) * 100;
    }
    if (typeof x?.percentage === 'number') return x.percentage;
    if (typeof x?.used_percent === 'number') return x.used_percent;
    return undefined;
  };
  const countOf = (x: any, unit: string): { count: { used: number; total: number; unit: string } } | Record<string, never> => {
    const total = typeof x?.usage === 'number' ? x.usage : undefined;
    const cur = typeof x?.currentValue === 'number' ? x.currentValue : undefined;
    const left = typeof x?.remaining === 'number' ? x.remaining : undefined;
    if (!total || total <= 0 || (cur === undefined && left === undefined)) return {};
    return { count: { used: Math.max(0, Math.round(cur ?? total - (left ?? 0))), total: Math.round(total), unit } };
  };
  const plans = raw.filter((x) => x?.type === 'TOKENS_LIMIT' || x?.type === 'CREDIT_LIMIT');
  /* 套餐额度按顺序是 5 小时 / 周 (z.ai 的 quota/limit 就这么排); TIME_LIMIT 是 30 天的工具额度 */
  const windows: QuotaWindow[] = [];
  let planEndsAt: number | undefined;
  plans.forEach((x, i) => {
    const used = usedOf(x);
    if (used === undefined) return;
    const kind: QuotaWindowKind = i === 0 ? 'session' : i === 1 ? 'weekly' : 'other';
    const reset = ms(x?.nextResetTime ?? x?.next_reset_time ?? x?.reset_time ?? x?.period_end);
    if (reset && (!planEndsAt || reset > planEndsAt)) planEndsAt = reset;
    windows.push({ id: `plan-${i}`, kind, label: windowLabel(kind, true), usedPercent: pct(used), ...(reset ? { resetsAt: reset } : {}), ...countOf(x, 'prompts') });
  });
  const time = raw.find((x) => x?.type === 'TIME_LIMIT');
  if (time) {
    const used = usedOf(time);
    const reset = ms(time?.nextResetTime ?? time?.next_reset_time ?? time?.reset_time);
    if (used !== undefined) windows.push({ id: 'time', kind: 'monthly', label: '工具额度', usedPercent: pct(used), ...(reset ? { resetsAt: reset } : {}), ...countOf(time, 'MCP') });
  }
  /* 兼容更老的 type 命名 (tokens_limit / weekly_limit …) */
  raw.forEach((x, i) => {
    const type = String(x?.type ?? '').toLowerCase();
    if (['tokens_limit', 'credit_limit', 'time_limit'].includes(type)) return;
    const kind = KIND[type];
    const used = usedOf(x);
    if (!kind || used === undefined) return;
    const reset = ms(x?.nextResetTime ?? x?.next_reset_time ?? x?.reset_time);
    windows.push({ id: `${type}-${i}`, kind, label: typeof x?.label === 'string' && x.label ? x.label : windowLabel(kind, true), usedPercent: pct(used), ...(reset ? { resetsAt: reset } : {}) });
  });
  if (!windows.length) return null;
  return { ...(typeof d.level === 'string' && d.level ? { level: d.level } : {}), windows, ...(planEndsAt ? { planEndsAt } : {}) };
}

const cache = new Map<string, QuotaSnapshot>();

export async function fetchGlmQuota(key: string, opts: { region?: GlmRegion; fetchImpl?: Fetch; now?: number; force?: boolean; timeoutMs?: number } = {}): Promise<QuotaSnapshot> {
  const now = opts.now ?? Date.now();
  const region = opts.region ?? 'global';
  const ck = `${region}:${key.slice(-8)}`;
  const hit = cache.get(ck);
  if (hit && !opts.force && now - hit.at < 5 * 60_000) return hit;
  const base = { agentId: 'zcode', source: 'official-api' as const, risk: 'safe' as const, at: now };
  if (!key.trim()) {
    return { ...base, windows: [], error: { kind: 'not-signed-in', message: '没填 GLM Coding Plan Key', action: { kind: 'open-settings', label: '去填 Key', agentId: 'zcode' } } };
  }
  const origin = GLM_ORIGINS[region];
  const f = opts.fetchImpl ?? (fetch as unknown as Fetch);
  try {
    const r = await f(`${origin}/api/monitor/usage/quota/limit`, {
      headers: { Authorization: `Bearer ${key.trim()}`, Accept: 'application/json', 'User-Agent': getNeoxUserAgent() },
      signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000),
    });
    if (r.status === 401 || r.status === 403) {
      return { ...base, windows: [], error: { kind: 'not-signed-in', message: 'GLM Key 无效或不是 Coding Plan Key', action: { kind: 'open-settings', label: '检查 Key', agentId: 'zcode' } } };
    }
    if (r.status >= 400) {
      return { ...base, windows: [], error: { kind: 'http', message: `GLM 额度接口 ${r.status}`, action: { kind: 'open-url', label: '打开用量页', url: region === 'cn' ? 'https://open.bigmodel.cn/usercenter/resourcepack' : 'https://z.ai/manage-apikey/subscription' } } };
    }
    const p = parseGlmQuota(await r.json());
    if (!p) {
      return { ...base, windows: [], error: { kind: 'parse', message: 'GLM 没返回额度 (Key 可能不是 Coding Plan)', action: { kind: 'open-settings', label: '检查 Key', agentId: 'zcode' } } };
    }
    const v: QuotaSnapshot = {
      ...base, agentId: 'zcode', windows: p.windows,
      ...(p.level ? { plan: `GLM Coding Plan ${p.level}` } : { plan: 'GLM Coding Plan' }),
      ...(p.planEndsAt ? { planEndsAt: p.planEndsAt } : {}),
    };
    cache.set(ck, v);
    return v;
  } catch (e: any) {
    const timeout = e?.name === 'TimeoutError';
    return { ...base, windows: [], error: { kind: timeout ? 'timeout' : 'network', message: timeout ? 'GLM 查询超时' : '连不上 GLM', action: { kind: 'refresh', label: '重试' } } };
  }
}
