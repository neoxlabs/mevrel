import * as fs from 'node:fs';
import * as path from 'node:path';
import { neoxHome } from '@mevrel/kernel/platform/neoxHome.js';

export type NetLogEntry = { at: number; dir: 'out' | 'in'; proc: 'main' | 'renderer'; method: string; host: string; path: string; status: number | null; ms: number | null; bytes: number | null; error?: string };

const RING = 3000;
const ring: NetLogEntry[] = [];
const DAY = 24 * 3_600_000;
let installed = false;
let pending: string[] = [];
let flushT: NodeJS.Timeout | null = null;

const dirOf = () => neoxHome('net-log');
const fileFor = (t: number) => path.join(dirOf(), `${new Date(t).toISOString().slice(0, 10)}.jsonl`);

/** 去掉 query / fragment; 路径太长截断 (纯函数) */
export function cleanUrl(u: string): { host: string; path: string } | null {
  try {
    const x = new URL(u);
    if (!/^https?:|^wss?:/.test(x.protocol)) return null;
    const p = x.pathname.length > 120 ? `${x.pathname.slice(0, 117)}…` : x.pathname;
    return { host: x.host, path: p };
  } catch { return null; }
}

/** 开发噪音 (vite / devtools / 自己的 dev server 资源) 不记 */
export function isNoise(host: string, p: string, devHost: string | null): boolean {
  if (devHost && host === devHost) return true;
  if (/^devtools|chrome-extension/.test(host)) return true;
  return /\/(@vite|@react-refresh|node_modules\/\.vite|__vite_ping)/.test(p);
}

export function recordNet(e: NetLogEntry): void {
  ring.push(e);
  if (ring.length > RING) ring.splice(0, ring.length - RING);
  pending.push(JSON.stringify(e));
  if (!flushT) {
    flushT = setTimeout(flush, 2000);
    flushT.unref?.();
  }
}

function flush(): void {
  flushT = null;
  if (!pending.length) return;
  const lines = pending; pending = [];
  try {
    fs.mkdirSync(dirOf(), { recursive: true, mode: 0o700 });
    const f = fileFor(Date.now());
    fs.appendFileSync(f, `${lines.join('\n')}\n`, { mode: 0o600 });
  } catch { /* 写不了就只留内存 */ }
}

/** 只留 24 小时: 删掉前天及更早的文件 */
export function pruneNetLog(now = Date.now()): void {
  try {
    for (const n of fs.readdirSync(dirOf())) {
      const m = /^(\d{4}-\d{2}-\d{2})\.jsonl$/.exec(n);
      if (m && now - Date.parse(`${m[1]}T23:59:59Z`) > DAY) fs.rmSync(path.join(dirOf(), n), { force: true });
    }
  } catch { /* 目录还没有 */ }
}

/** 最近 24 小时 (内存不够就读今天 + 昨天的文件) */
export function readNetLog(now = Date.now()): NetLogEntry[] {
  const since = now - DAY;
  if (ring.length && ring[0].at <= since) return ring.filter((e) => e.at >= since);
  const out: NetLogEntry[] = [];
  for (const t of [now - DAY, now]) {
    try {
      for (const l of fs.readFileSync(fileFor(t), 'utf8').split('\n')) {
        if (!l) continue;
        try { const e = JSON.parse(l) as NetLogEntry; if (e.at >= since) out.push(e); } catch { /* 坏行 */ }
      }
    } catch { /* 没有这天的 */ }
  }
  const seen = new Set(out.map((e) => `${e.at}|${e.host}|${e.path}`));
  for (const e of ring) if (e.at >= since && !seen.has(`${e.at}|${e.host}|${e.path}`)) out.push(e);
  return out.sort((a, b) => a.at - b.at);
}

export function installNetRequestLog(session: Electron.Session | null): void {
  if (installed) return;
  installed = true;
  pruneNetLog();
  setInterval(() => pruneNetLog(), 3_600_000).unref?.();
  const devHost = (() => { try { return process.env.VITE_DEV_SERVER_URL ? new URL(process.env.VITE_DEV_SERVER_URL).host : null; } catch { return null; } })();
  const localPort = process.env.NEOX_SERVER_PORT || '';

  /* 主进程 fetch: 包一层, 不改行为 */
  const orig = globalThis.fetch;
  if (typeof orig === 'function') {
    globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const t0 = Date.now();
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const method = (init?.method ?? (typeof input === 'object' && 'method' in input ? input.method : 'GET') ?? 'GET').toUpperCase();
      const c = cleanUrl(url);
      try {
        const res = await orig(input, init);
        if (c && !isNoise(c.host, c.path, devHost)) {
          const len = Number(res.headers.get('content-length'));
          recordNet({ at: t0, dir: 'out', proc: 'main', method, host: c.host, path: c.path, status: res.status, ms: Date.now() - t0, bytes: Number.isFinite(len) ? len : null });
        }
        return res;
      } catch (err) {
        if (c && !isNoise(c.host, c.path, devHost)) {
          recordNet({ at: t0, dir: 'out', proc: 'main', method, host: c.host, path: c.path, status: null, ms: Date.now() - t0, bytes: null, error: err instanceof Error ? (err.name === 'AbortError' || err.name === 'TimeoutError' ? '超时 / 取消' : '连不上') : '失败' });
        }
        throw err;
      }
    }) as typeof fetch;
  }

  /* 渲染进程 + 内嵌网页: 默认会话的请求 */
  if (session) {
    const started = new Map<number, number>();
    session.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }, (d, cb) => { started.set(d.id, Date.now()); cb({}); });
    const done = (d: Electron.OnCompletedListenerDetails | Electron.OnErrorOccurredListenerDetails, error?: string) => {
      const t0 = started.get(d.id) ?? Date.now();
      started.delete(d.id);
      const c = cleanUrl(d.url);
      if (!c || isNoise(c.host, c.path, devHost)) return;
      const local = /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(c.host);
      const len = 'responseHeaders' in d ? Number((d.responseHeaders?.['content-length'] ?? d.responseHeaders?.['Content-Length'])?.[0]) : NaN;
      recordNet({
        at: t0, dir: local && localPort && c.host.endsWith(`:${localPort}`) ? 'in' : 'out', proc: 'renderer', method: d.method, host: c.host, path: c.path,
        status: 'statusCode' in d ? d.statusCode : null, ms: Date.now() - t0, bytes: Number.isFinite(len) ? len : null, ...(error ? { error } : {}),
      });
    };
    session.webRequest.onCompleted((d) => done(d));
    session.webRequest.onErrorOccurred((d) => { if (d.error !== 'net::ERR_ABORTED') done(d, d.error.replace(/^net::/, '')); else started.delete(d.id); });
  }
}
