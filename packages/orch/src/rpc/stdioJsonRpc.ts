/**
 * 一行一条的 JSON-RPC 2.0 (stdio)。Codex app-server 和 ACP (Kimi / Grok / OpenCode) 都是这个格式。
 * 不依赖任何库: 起进程、发请求等回复、收通知、回对方的请求 (权限确认之类)。
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { cleanChildEnv, winCmd } from '../catalog.js';

export interface RpcMessage {
  jsonrpc?: '2.0';
  id?: number | string;
  method?: string;
  params?: any;
  result?: any;
  error?: { code?: number; message?: string; data?: unknown };
}

export type RequestHandler = (method: string, params: any) => Promise<unknown> | unknown;
export type NotificationHandler = (method: string, params: any) => void;

export class StdioJsonRpc {
  private child: ChildProcessWithoutNullStreams;
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  private buf = '';
  private notifyHandlers = new Set<NotificationHandler>();
  private requestHandler: RequestHandler | null = null;
  private stderrTail = '';
  private exited = false;
  readonly exitPromise: Promise<number | null>;

  constructor(command: string, args: string[], opts: { cwd?: string; env?: NodeJS.ProcessEnv } = {}) {
    /* 默认环境去掉外层 Agent 的会话变量 (见 catalog.PARENT_SESSION_ENV) */
    /* Windows 上 codex / claude 是 .cmd, 经 cmd /c 起 (见 catalog.winCmd) */
    const w = winCmd(command, args);
    this.child = spawn(w.file, w.args, { cwd: opts.cwd, env: opts.env ?? cleanChildEnv(), stdio: ['pipe', 'pipe', 'pipe'] });
    this.child.stdout.setEncoding('utf8');
    this.child.stdout.on('data', (d: string) => this.onData(d));
    this.child.stderr.on('data', (d) => { this.stderrTail = (this.stderrTail + String(d)).slice(-4000); });
    this.exitPromise = new Promise((res) => {
      this.child.on('exit', (code) => {
        this.exited = true;
        for (const p of this.pending.values()) p.reject(new Error(`进程已退出 (${code ?? 'signal'})${this.stderrTail ? ': ' + this.stderrTail.trim().split('\n').pop() : ''}`));
        this.pending.clear();
        res(code);
      });
      this.child.on('error', (err) => {
        this.exited = true;
        for (const p of this.pending.values()) p.reject(err);
        this.pending.clear();
        res(null);
      });
    });
  }

  get alive(): boolean { return !this.exited; }
  get stderr(): string { return this.stderrTail; }

  onNotification(h: NotificationHandler): () => void {
    this.notifyHandlers.add(h);
    return () => this.notifyHandlers.delete(h);
  }

  onRequest(h: RequestHandler): void { this.requestHandler = h; }

  request<T = any>(method: string, params?: unknown, timeoutMs = 120_000): Promise<T> {
    if (this.exited) return Promise.reject(new Error('进程未在运行'));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const t = timeoutMs > 0 ? setTimeout(() => { this.pending.delete(id); reject(new Error(`${method} 超时`)); }, timeoutMs) : null;
      this.pending.set(id, {
        resolve: (v) => { if (t) clearTimeout(t); resolve(v); },
        reject: (e) => { if (t) clearTimeout(t); reject(e); },
      });
      this.write({ jsonrpc: '2.0', id, method, params });
    });
  }

  notify(method: string, params?: unknown): void {
    this.write({ jsonrpc: '2.0', method, params });
  }

  kill(): void {
    if (!this.exited) { try { this.child.kill(); } catch { /* ignore */ } }
  }

  private write(msg: RpcMessage): void {
    if (this.exited) return;
    this.child.stdin.write(JSON.stringify(msg) + '\n');
  }

  private onData(d: string): void {
    this.buf += d;
    let i: number;
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, i).trim();
      this.buf = this.buf.slice(i + 1);
      if (!line) continue;
      let m: RpcMessage;
      try { m = JSON.parse(line); } catch { continue; }
      this.dispatch(m);
    }
  }

  private dispatch(m: RpcMessage): void {
    /* 回复 */
    if (m.id != null && !m.method) {
      const p = this.pending.get(Number(m.id));
      if (!p) return;
      this.pending.delete(Number(m.id));
      if (m.error) p.reject(new Error(m.error.message ?? 'RPC 错误'));
      else p.resolve(m.result);
      return;
    }
    /* 对方发来的请求 (权限确认等) */
    if (m.id != null && m.method) {
      const id = m.id;
      Promise.resolve(this.requestHandler ? this.requestHandler(m.method, m.params) : undefined)
        .then((result) => this.write({ jsonrpc: '2.0', id, result: result ?? null }))
        .catch((e) => this.write({ jsonrpc: '2.0', id, error: { code: -32000, message: String(e?.message ?? e) } }));
      return;
    }
    /* 通知 */
    if (m.method) for (const h of this.notifyHandlers) { try { h(m.method, m.params); } catch { /* ignore */ } }
  }
}
