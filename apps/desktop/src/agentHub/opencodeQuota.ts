import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { neoxUa as getNeoxUserAgent } from './neoxUa.js';
import { ms, pct, windowLabel, type QuotaSnapshot, type QuotaWindow } from './quotaTypes.js';

type Resp = { status: number; ok: boolean; text(): Promise<string>; json(): Promise<any> };
type Fetch = (url: string, init: { method?: string; headers: Record<string, string>; signal?: AbortSignal }) => Promise<Resp>;

const USAGE_URL = 'https://opencode.ai/zen/go/v1/usage';
const CONSOLE_STATUS_URL = 'https://opencode.ai/console/api/go/status';
const BILLING_URL = 'https://opencode.ai/zen/go/v1/billing/status';
/* Console 的 Go 额度要带 workspace id; Orca 的做法是先调 _server 函数拿列表 (SST server-function id) */
const SERVER_URL = 'https://opencode.ai/_server';
const WORKSPACES_SERVER_ID = 'def39973159c7f0483d8793a822b8dbb10d067e12c65455fcb4608459ba0234f';

/** 从 JS/JSON 混合响应里抠出第一个完整 JSON 对象 */
export function extractJsonObject(text: string): any | null {
  const t = text.trim();
  try { return JSON.parse(t); } catch { /* 可能是 text/javascript 包着 */ }
  const i = t.indexOf('{');
  if (i < 0) return null;
  let depth = 0, inStr = false, esc = false;
  for (let j = i; j < t.length; j++) {
    const c = t[j];
    if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') { inStr = true; continue; }
    if (c === '{') depth++;
    else if (c === '}' && --depth === 0) { try { return JSON.parse(t.slice(i, j + 1)); } catch { return null; } }
  }
  return null;
}

async function discoverWorkspaces(cookie: string, f: Fetch, timeoutMs: number): Promise<string[]> {
  const instance = `server-fn:${crypto.randomUUID()}`;
  try {
    const r = await f(`${SERVER_URL}?id=${WORKSPACES_SERVER_ID}`, {
      method: 'GET',
      headers: {
        Accept: 'text/javascript, application/json', Cookie: cookie,
        'X-Server-Id': WORKSPACES_SERVER_ID, 'X-Server-Instance': instance,
        'User-Agent': getNeoxUserAgent(),
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!r.ok) return [];
    const text = await r.text();
    return [...new Set((text.match(/wrk_[A-Za-z0-9]+/g) ?? []))].slice(0, 10);
  } catch { return []; }
}

/** auth.json 里的 OpenCode Key (先 Go, 再普通 Zen) */
export function opencodeStoredKey(home = os.homedir(), env: NodeJS.ProcessEnv = process.env): { key: string; kind: 'go' | 'zen' } | null {
  if (env.OPENCODE_API_KEY?.trim()) return { key: env.OPENCODE_API_KEY.trim(), kind: 'go' };
  const data = env.XDG_DATA_HOME ? path.join(env.XDG_DATA_HOME, 'opencode') : path.join(home, '.local', 'share', 'opencode');
  try {
    const auth = JSON.parse(fs.readFileSync(path.join(data, 'auth.json'), 'utf8'));
    const go = auth?.['opencode-go']?.key, zen = auth?.opencode?.key;
    if (typeof go === 'string' && go) return { key: go, kind: 'go' };
    if (typeof zen === 'string' && zen) return { key: zen, kind: 'zen' };
  } catch { /* 没登 */ }
  return null;
}

/** 纯函数: /zen/go/v1/usage 的 roll 窗口 → 统一窗口 */
export function parseOpenCodeGoUsage(j: any): QuotaWindow[] {
  const u = j?.usage;
  if (!u || typeof u !== 'object') return [];
  const one = (m: any, id: string, kind: QuotaWindow['kind'], label: string): QuotaWindow | null => {
    const p = typeof m?.percent === 'number' ? m.percent : undefined;
    if (p === undefined) return null;
    const resetsAt = ms(m?.resetsAt ?? m?.resets_at);
    return { id, kind, label, usedPercent: pct(p), ...(resetsAt ? { resetsAt } : {}) };
  };
  return [
    one(u.rolling, 'rolling', 'session', windowLabel('session', true)),
    one(u.weekly, 'weekly', 'weekly', windowLabel('weekly', true)),
    one(u.monthly, 'monthly', 'monthly', windowLabel('monthly', true)),
  ].filter((w): w is QuotaWindow => !!w);
}

const cache = new Map<string, QuotaSnapshot>();

export async function fetchOpenCodeQuota(opts: { key?: string; cookie?: string; fetchImpl?: Fetch; now?: number; force?: boolean; timeoutMs?: number } = {}): Promise<QuotaSnapshot> {
  const now = opts.now ?? Date.now();
  const base = { agentId: 'opencode', source: 'official-api' as const, risk: 'safe' as const, at: now };
  const f = opts.fetchImpl ?? (fetch as unknown as Fetch);
  const cookie = opts.cookie?.trim();
  const stored = opts.key?.trim() ? { key: opts.key.trim(), kind: 'go' as const } : opencodeStoredKey();
  const ck = `oc:${cookie ? 'cookie' : stored ? stored.key.slice(-8) : 'none'}`;
  const hit = cache.get(ck);
  if (hit && !opts.force && now - hit.at < 5 * 60_000) return hit;

  if (!cookie && !stored) {
    return { ...base, windows: [], error: { kind: 'not-signed-in', message: '没找到 OpenCode Key 或 Console Cookie', action: { kind: 'open-settings', label: '填 Key 或 Cookie', agentId: 'opencode' } } };
  }
  const headers = { Accept: 'application/json', 'User-Agent': getNeoxUserAgent() };
  try {
    if (cookie) {
      /* 1) 先发现 workspace id; 2) 每个 id 带 x-org-id 问 Go 状态 (只发已知的会话 Cookie) */
      const timeout = opts.timeoutMs ?? 10_000;
      const ids = await discoverWorkspaces(cookie, f, timeout);
      const candidates: Array<string | null> = ids.length ? ids : [null];
      let lastMsg = 'Cookie 没换到额度 (可能没订阅 Go)';
      for (const id of candidates) {
        const h: Record<string, string> = {
          ...headers, Cookie: cookie,
          Origin: 'https://opencode.ai',
          ...(id ? { Referer: `https://opencode.ai/console/${id}/go`, 'x-org-id': id } : {}),
        };
        const r = await f(CONSOLE_STATUS_URL, { method: 'GET', headers: h, signal: AbortSignal.timeout(timeout) });
        const text = await r.text();
        if (r.status === 401 || r.status === 403) {
          lastMsg = 'Console Cookie 过期或没带 __Host-console_session';
          continue;
        }
        if (r.status >= 400) { lastMsg = `OpenCode Console 返回 ${r.status}`; continue; }
        const j = extractJsonObject(text);
        const windows = parseOpenCodeGoUsage(j);
        if (!windows.length) continue;
        /* 预付费余额 (可选, 失败不影响窗口) */
        let balance: QuotaSnapshot['balance'];
        if (id) {
          try {
            const br = await f('https://opencode.ai/console/api/billing/status', { method: 'GET', headers: { ...h, 'x-org-id': id }, signal: AbortSignal.timeout(5_000) });
            if (br.ok) {
              const bj = extractJsonObject(await br.text());
              const cents = typeof bj?.balanceMicroCents === 'string' ? Number(bj.balanceMicroCents) : NaN;
              if (Number.isFinite(cents)) balance = { currency: 'USD', available: Math.round((cents / 1e8) * 100) / 100 };
            }
          } catch { /* 加分项 */ }
        }
        const v: QuotaSnapshot = { ...base, windows, source: 'console-session', plan: 'OpenCode Go', ...(balance ? { balance } : {}) };
        cache.set(ck, v); return v;
      }
      const v: QuotaSnapshot = { ...base, windows: [], error: { kind: 'expired', message: lastMsg, action: { kind: 'open-settings', label: '更新 Cookie', agentId: 'opencode' } } };
      cache.set(ck, v); return v;
    }
    const r = await f(USAGE_URL, { method: 'GET', headers: { ...headers, Authorization: `Bearer ${stored!.key}` }, signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000) });
    const text = await r.text();
    if (r.status === 401) {
      const v: QuotaSnapshot = { ...base, windows: [], error: { kind: 'not-signed-in', message: 'OpenCode Key 无效', action: { kind: 'open-settings', label: '检查 Key', agentId: 'opencode' } } };
      cache.set(ck, v); return v;
    }
    if (r.status === 403) {
      let msg = 'OpenCode Go 订阅不可用';
      let url = 'https://opencode.ai/console';
      try {
        const j = JSON.parse(text);
        if (typeof j?.error?.message === 'string') msg = j.error.message;
        const m = /https:\/\/opencode\.ai\/console\/[^\s"')]+/.exec(msg);
        if (m) url = m[0].replace(/[.,;:]+$/, '');
        if (j?.error?.type === 'EntitlementError') msg = 'OpenCode Go 订阅已结束 (付款方式待授权)';
      } catch { /* 非 JSON */ }
      const v: QuotaSnapshot = { ...base, windows: [], error: { kind: 'expired', message: msg, action: { kind: 'open-url', label: '续订 / 授权付款', url } } };
      cache.set(ck, v); return v;
    }
    if (r.status >= 400) return { ...base, windows: [], error: { kind: 'http', message: `OpenCode 额度接口 ${r.status}`, action: { kind: 'refresh', label: '重试' } } };
    let j: any = null; try { j = JSON.parse(text); } catch { /* ignore */ }
    const windows = parseOpenCodeGoUsage(j);
    if (!windows.length) return { ...base, windows: [], error: { kind: 'parse', message: 'OpenCode 没返回额度 (Key 可能不是 Go 订阅)', action: { kind: 'open-url', label: '打开 Console', url: 'https://opencode.ai/console' } } };
    /* 顺带问一下预付费余额 (只对 pay-as-you-go 有效, 失败不影响窗口) */
    let balance: QuotaSnapshot['balance'];
    try {
      const br = await f(BILLING_URL, { method: 'GET', headers: { ...headers, Authorization: `Bearer ${stored!.key}` }, signal: AbortSignal.timeout(5_000) });
      if (br.ok) {
        const bj = JSON.parse(await br.text());
        if (typeof bj?.balanceMicroCents === 'string' && /^-?\d+$/.test(bj.balanceMicroCents)) {
          balance = { currency: 'USD', available: Math.round((Number(bj.balanceMicroCents) / 1e8) * 100) / 100 };
        }
      }
    } catch { /* 余额是加分项 */ }
    const v: QuotaSnapshot = { ...base, windows, plan: 'OpenCode Go', ...(balance ? { balance } : {}) };
    cache.set(ck, v); return v;
  } catch (e: any) {
    const timeout = e?.name === 'TimeoutError';
    return { ...base, windows: [], error: { kind: timeout ? 'timeout' : 'network', message: timeout ? 'OpenCode 查询超时' : '连不上 OpenCode', action: { kind: 'refresh', label: '重试' } } };
  }
}
