/**
 * 11-29 清单 9.3 端口面板 (学 Orca): 本机在监听的 dev server —— 不管是你在终端起的、
 * 还是 Claude Code / Codex 替你起的 —— 列出来, 点了在 Neox 的浏览器页签里开。
 *
 *   ① 找监听: mac / linux `lsof -nP -iTCP -sTCP:LISTEN` (不加 sudo, 只看得到自己的进程, 正合适);
 *      windows `netstat -ano -p TCP` + `tasklist` 拿进程名
 *   ② 只留像 dev server 的: 1024 ≤ 端口 < 49152, 开发运行时起的 (node / python / bun / docker … 白名单), 不是 Neox 自己
 *   ③ 每个端口真去 GET 一下 (700ms): 回了 HTTP 才算, 顺手取 <title>; 不回 HTTP 的 (数据库 / RPC) 不列
 *   ④ mac / linux 再用 lsof 查进程工作目录, 显示「在哪个项目里起的」
 * 纯函数 (解析 / 过滤 / 取标题) 有单测。
 */
import { execFile } from 'node:child_process';

export type DevPort = { port: number; pid: number; command: string; host: string; title?: string; status?: number; cwd?: string };

const DEV_RUNTIME = /^(node|nodejs|bun|deno|python\d*(\.\d+)?|Python|ruby|java|php|php-fpm|dotnet|go|air|hugo|caddy|nginx|httpd|uvicorn|gunicorn|rails|puma|beam\.smp|erl|elixir|vite|esbuild|workerd|wrangler|next-serv|com\.docke|docker-pr|vpnkit-br|cargo|trunk|flutter|dart|jekyll|mkdocs|streamlit|jupyter)/i;
/* 49152 起是系统随机分配的临时端口, 基本是应用内部用的, dev server 很少落在那里 */
const EPHEMERAL = 49152;

/** `lsof -nP -iTCP -sTCP:LISTEN` 的输出 → 每个端口一条 (同端口 v4 / v6 两行合一) */
export function parseLsof(out: string): Array<{ port: number; pid: number; command: string; host: string }> {
  const seen = new Map<number, { port: number; pid: number; command: string; host: string }>();
  for (const line of out.split('\n').slice(1)) {
    const cols = line.trim().split(/\s+/);
    if (cols.length < 9) continue;
    const name = cols.slice(8).join(' ');
    const m = /^(.*):(\d+)\s+\(LISTEN\)$/.exec(name);
    if (!m) continue;
    const port = Number(m[2]);
    const pid = Number(cols[1]);
    /* lsof 把命令名里的空格转成 \x20 */
    const command = cols[0].replace(/\\x20/g, ' ');
    if (!seen.has(port)) seen.set(port, { port, pid, command, host: m[1] });
  }
  return [...seen.values()];
}

/** `netstat -ano -p TCP` + tasklist CSV → 同上 */
export function parseNetstat(out: string, tasklistCsv: string): Array<{ port: number; pid: number; command: string; host: string }> {
  const names = new Map<number, string>();
  for (const line of tasklistCsv.split(/\r?\n/)) {
    const m = /^"([^"]+)","(\d+)"/.exec(line.trim());
    if (m) names.set(Number(m[2]), m[1].replace(/\.exe$/i, ''));
  }
  const seen = new Map<number, { port: number; pid: number; command: string; host: string }>();
  for (const line of out.split(/\r?\n/)) {
    const m = /^\s*TCP\s+(\S+):(\d+)\s+\S+\s+LISTENING\s+(\d+)/i.exec(line);
    if (!m) continue;
    const port = Number(m[2]);
    const pid = Number(m[3]);
    if (!seen.has(port)) seen.set(port, { port, pid, command: names.get(pid) ?? String(pid), host: m[1] });
  }
  return [...seen.values()];
}

/** 像 dev server 的才留: 1024 ≤ 端口 < 49152、开发运行时起的、不是 Neox 自己 */
export function devCandidates<T extends { port: number; pid: number; command: string }>(rows: T[], ownPids: Set<number>, ownPorts: Set<number> = new Set()): T[] {
  return rows
    .filter((r) => r.port >= 1024 && r.port < EPHEMERAL && !ownPids.has(r.pid) && !ownPorts.has(r.port) && DEV_RUNTIME.test(r.command))
    .sort((a, b) => a.port - b.port)
    .slice(0, 40);
}

/** lsof 截断的命令名 → 给人看的 (python3.1 → Python, com.docke → Docker) */
export function prettyCommand(c: string): string {
  if (/^python/i.test(c)) return 'Python';
  if (/^(node|nodejs)$/i.test(c)) return 'Node';
  if (/^(com\.docke|docker-pr|vpnkit-br)/i.test(c)) return 'Docker';
  if (/^next-serv/i.test(c)) return 'Next.js';
  if (/^beam\.smp|^erl/i.test(c)) return 'Erlang';
  return c.charAt(0).toUpperCase() + c.slice(1);
}

export function titleOf(html: string): string | undefined {
  const m = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const t = m?.[1].replace(/\s+/g, ' ').trim();
  return t ? (t.length > 80 ? `${t.slice(0, 79)}…` : t) : undefined;
}

function run(cmd: string, args: string[], timeout = 4000): Promise<string> {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, maxBuffer: 4 * 1024 * 1024, windowsHide: true }, (_err, stdout) => resolve(String(stdout ?? '')));
  });
}

async function probe(port: number): Promise<{ status: number; title?: string } | null> {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/`, { redirect: 'manual', signal: AbortSignal.timeout(700), headers: { accept: 'text/html' } });
    let title: string | undefined;
    if ((r.headers.get('content-type') ?? '').includes('html')) {
      const reader = r.body?.getReader();
      let buf = '';
      while (reader && buf.length < 65536) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += new TextDecoder().decode(value);
        if (/<\/title>/i.test(buf)) break;
      }
      void reader?.cancel().catch(() => {});
      title = titleOf(buf);
    } else {
      void r.body?.cancel().catch(() => {});
    }
    return { status: r.status, title };
  } catch {
    return null;
  }
}

async function cwds(pids: number[]): Promise<Map<number, string>> {
  const out = new Map<number, string>();
  if (!pids.length || process.platform === 'win32') return out;
  const txt = await run('lsof', ['-a', '-d', 'cwd', '-Fpn', '-p', pids.join(',')]);
  let pid = 0;
  for (const l of txt.split('\n')) {
    if (l.startsWith('p')) pid = Number(l.slice(1));
    else if (l.startsWith('n') && pid) out.set(pid, l.slice(1));
  }
  return out;
}

export async function listDevPorts(ownPids: Set<number>, ownPorts: Set<number> = new Set()): Promise<DevPort[]> {
  const rows = process.platform === 'win32'
    ? parseNetstat(await run('netstat', ['-ano', '-p', 'TCP']), await run('tasklist', ['/FO', 'CSV', '/NH']))
    : parseLsof(await run('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN']));
  const cands = devCandidates(rows, ownPids, ownPorts);
  const [probes, dirs] = await Promise.all([Promise.all(cands.map((c) => probe(c.port))), cwds([...new Set(cands.map((c) => c.pid))])]);
  const out: DevPort[] = [];
  cands.forEach((c, i) => {
    const p = probes[i];
    /* 426 = 只收 WebSocket, 浏览器打开是空页 */
    if (!p || p.status === 426) return;
    const cwd = dirs.get(c.pid);
    out.push({ ...c, command: prettyCommand(c.command), status: p.status, ...(p.title ? { title: p.title } : {}), ...(cwd && cwd !== '/' ? { cwd } : {}) });
  });
  return out;
}
