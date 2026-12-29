
import { execFile } from 'node:child_process';
import { effectiveNet } from './accountNet.js';
import { denyCountries, isDeniedCountry } from '../director/networkGate.js';

/** ms / connectMs / tlsMs 都是几次里的中位数; jitterMs = 最慢 − 最快 */
export type ProbeHop = { host: string; ok: boolean; ms: number | null; connectMs: number | null; tlsMs: number | null; status: number | null; error?: string; jitterMs?: number | null; runs?: number; okRuns?: number };
/** denied: L-06 出口在禁止地区 (国家码; 测不出是 '??') —— 这时 hops 为空, 一个接口都没连 */
export type NetProbe = { via: 'system' | 'direct' | 'custom'; proxy: string | null; ip: string | null; country: string | null; colo: string | null; hops: ProbeHop[]; at: number; denied?: string };

const HOSTS: Record<string, string[]> = {
  codex: ['https://chatgpt.com/', 'https://api.openai.com/v1/models'],
  claude_code: ['https://api.anthropic.com/v1/models', 'https://claude.ai/'],
  antigravity: ['https://cloudcode-pa.googleapis.com/', 'https://generativelanguage.googleapis.com/'],
};

/** 遮掉代理地址里的账号密码 */
export const maskProxy = (u: string) => u.replace(/^([a-z0-9+.-]+:\/\/)[^@/]*@/i, '$1•••@');

/** trace 文本 → ip / loc / colo (纯函数) */
export function parseTraceText(t: string): { ip: string | null; country: string | null; colo: string | null } {
  const get = (k: string) => new RegExp(`^${k}=(.+)$`, 'm').exec(t)?.[1]?.trim() ?? null;
  return { ip: get('ip'), country: get('loc'), colo: get('colo') };
}

function curl(args: string[], timeoutMs: number): Promise<{ ok: boolean; out: string; err: string }> {
  return new Promise((resolve) => {
    execFile('curl', args, { timeout: timeoutMs, encoding: 'utf8', maxBuffer: 256 * 1024, env: { ...process.env, NO_COLOR: '1' } }, (e, stdout, stderr) => {
      resolve({ ok: !e, out: stdout ?? '', err: (stderr || (e?.message ?? '')).trim() });
    });
  });
}

/** 只测出口 (不测速): 按这家的出口设置走一次 trace —— F-03 派活后记国家用 */
export async function traceEgress(agentId: string, configDir?: string): Promise<{ ip: string | null; country: string | null; colo: string | null }> {
  const r = await curl(['-s', '-m', '6', ...curlRoute(effectiveProxy(agentId, configDir).proxy), 'https://www.cloudflare.com/cdn-cgi/trace'], 8_000);
  return r.ok ? parseTraceText(r.out) : { ip: null, country: null, colo: null };
}

/** 这家 Agent 实际会用的代理 (跟派活时注入的环境变量同一个规则); 12-16 给了账号目录 = 那个账号的 (账号单独设了出口就用它) */
export function effectiveProxy(agentId: string, configDir?: string): { via: NetProbe['via']; proxy: string | null } {
  const s = effectiveNet(agentId, configDir);
  if (s.proxyMode === 'direct') return { via: 'direct', proxy: null };
  if (s.proxyMode === 'custom' && s.proxyUrl) return { via: 'custom', proxy: s.proxyUrl };
  const env = process.env;
  return { via: 'system', proxy: env.HTTPS_PROXY || env.https_proxy || env.ALL_PROXY || env.all_proxy || env.HTTP_PROXY || env.http_proxy || null };
}

/** F-08 socks5 让代理那头解析域名 (= curl --socks5-hostname): 本机 DNS 被污染时 socks5:// 会连到错的 IP */
export function curlRoute(proxy: string | null): string[] {
  if (!proxy) return ['--noproxy', '*'];
  return ['-x', proxy.replace(/^socks5:\/\//i, 'socks5h://')];
}

type Run = { ok: boolean; code: number | null; conn: number | null; tls: number | null; ttfb: number | null; err?: string };

/** F-01 一个域名测几次 → 中位数 + 抖动 (最慢 − 最快); 有一次通就算通 (纯函数) */
export function summarizeRuns(host: string, runs: Run[]): ProbeHop {
  const good = runs.filter((r) => r.ok);
  const med = (xs: Array<number | null>) => {
    const v = xs.filter((x): x is number => typeof x === 'number').sort((p, q) => p - q);
    return v.length ? v[Math.floor((v.length - 1) / 2)] : null;
  };
  if (!good.length) return { host, ok: false, ms: null, connectMs: null, tlsMs: null, status: null, error: runs.map((r) => r.err).filter(Boolean).pop() || '连不上', runs: runs.length, okRuns: 0 };
  const ttfbs = good.map((r) => r.ttfb).filter((x): x is number => typeof x === 'number');
  return {
    host, ok: true, ms: med(ttfbs), connectMs: med(good.map((r) => r.conn)), tlsMs: med(good.map((r) => r.tls)),
    status: good[good.length - 1].code, jitterMs: ttfbs.length > 1 ? Math.max(...ttfbs) - Math.min(...ttfbs) : null, runs: runs.length, okRuns: good.length,
  };
}

async function oneRun(url: string, route: string[]): Promise<Run> {
  const r = await curl(['-s', '-o', '/dev/null', '-m', '8', ...route, '-w', '%{http_code} %{time_connect} %{time_appconnect} %{time_starttransfer}', url], 10_000);
  const [code, conn, tls, ttfb] = r.out.trim().split(/\s+/).map(Number);
  const ms = (v: number | undefined) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v * 1000) : null);
  /* 有 HTTP 状态 (哪怕 401 / 403 / 404) 就算通: 测的是网络, 不是账号 */
  const ok = Number.isFinite(code) && code > 0;
  return { ok, code: ok ? code : null, conn: ms(conn), tls: ms(tls), ttfb: ok ? ms(ttfb) : null, ...(ok ? {} : { err: r.err.split('\n').pop()?.slice(0, 120) }) };
}

/**
 * @param opts.proxyUrl F-02 测一个还没保存的代理 (填完先测, 不通不保存)
 * @param opts.times    每个域名测几次 (默认 3; 顺序跑, 免得自己跟自己抢带宽)
 */
export async function probeAgentNetwork(agentId: string, opts: { proxyUrl?: string; direct?: boolean; configDir?: string; times?: number; deny?: string[] } = {}): Promise<NetProbe> {
  const { via, proxy } = opts.direct ? { via: 'direct' as const, proxy: null } : opts.proxyUrl ? { via: 'custom' as const, proxy: opts.proxyUrl } : effectiveProxy(agentId, opts.configDir);
  const route = curlRoute(proxy);
  const times = Math.max(1, Math.min(5, opts.times ?? 3));
  const trace = await curl(['-s', '-m', '8', ...route, 'https://www.cloudflare.com/cdn-cgi/trace'], 10_000);
  const t = trace.ok ? parseTraceText(trace.out) : { ip: null, country: null, colo: null };
  if (isDeniedCountry(t.country, opts.deny ?? denyCountries())) {
    return { via, proxy: proxy ? maskProxy(proxy) : null, ...t, hops: [], at: Date.now(), denied: t.country?.toUpperCase() ?? '??' };
  }
  const hops = await Promise.all((HOSTS[agentId] ?? HOSTS.codex).map(async (url): Promise<ProbeHop> => {
    const runs: Run[] = [];
    for (let i = 0; i < times; i++) {
      const r = await oneRun(url, route);
      runs.push(r);
      if (!r.ok && i === 0 && !t.ip) break; /* 出口都拿不到又第一次就不通: 别再干等两次超时 */
    }
    return summarizeRuns(new URL(url).host, runs);
  }));
  return { via, proxy: proxy ? maskProxy(proxy) : null, ...t, hops, at: Date.now() };
}
