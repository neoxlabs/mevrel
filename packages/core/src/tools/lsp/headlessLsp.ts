/**
 * Headless LSP Client — 轻量零依赖 JSON-RPC 2.0 over stdio 语言服务器桥接
 *
 * 自动按文件后缀发现本机 / 项目 node_modules/.bin 下已安装的语言服务器:
 *   · TS/JS: typescript-language-server --stdio
 *   · Python: pyright-langserver --stdio
 *   · Rust:   rust-analyzer
 *   · Go:     gopls
 *   · Swift:  sourcekit-lsp
 *
 * 提供真正的编译器级 definition / references / hover / documentSymbol / diagnostics,
 * 并支持 5 分钟空闲自动回收, 零后台常驻负担。
 */

import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

export interface LspServerSpec {
  languageId: string;
  extensions: string[];
  command: string;
  args: string[];
}

export const DEFAULT_LSP_SPECS: LspServerSpec[] = [
  { languageId: 'typescript', extensions: ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'], command: 'typescript-language-server', args: ['--stdio'] },
  { languageId: 'python', extensions: ['.py'], command: 'pyright-langserver', args: ['--stdio'] },
  { languageId: 'rust', extensions: ['.rs'], command: 'rust-analyzer', args: [] },
  { languageId: 'go', extensions: ['.go'], command: 'gopls', args: [] },
  { languageId: 'swift', extensions: ['.swift'], command: 'sourcekit-lsp', args: [] },
];

export interface LspLocation {
  file: string;
  line: number;
  character: number;
}

export interface LspDiagnostic {
  line: number;
  character: number;
  severity: 'error' | 'warning' | 'info' | 'hint';
  message: string;
  source?: string;
}

export function detectLspSpecForFile(filePath: string): LspServerSpec | null {
  const ext = path.extname(filePath).toLowerCase();
  return DEFAULT_LSP_SPECS.find((s) => s.extensions.includes(ext)) ?? null;
}

/** 优先找项目 node_modules/.bin, 再查系统 PATH */
export function resolveLspExecutable(command: string, workspaceRoot: string): string | null {
  const ext = process.platform === 'win32' ? '.cmd' : '';
  const localBin = path.join(workspaceRoot, 'node_modules', '.bin', command + ext);
  if (existsSync(localBin)) return localBin;
  const whichCmd = process.platform === 'win32' ? 'where' : 'which';
  const probe = spawnSync(whichCmd, [command], { encoding: 'utf8', timeout: 2500 });
  if (probe.status === 0 && probe.stdout.trim()) {
    return probe.stdout.trim().split(/\r?\n/)[0]!;
  }
  return null;
}

const SEVERITY_MAP: Record<number, LspDiagnostic['severity']> = {
  1: 'error',
  2: 'warning',
  3: 'info',
  4: 'hint',
};

/** 编码一条 JSON-RPC 2.0 LSP 帧 (Content-Length header + UTF-8 body) */
export function encodeLspFrame(payload: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  const header = Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, 'utf8');
  return Buffer.concat([header, body]);
}

/** 增量解析 LSP Content-Length 帧流 */
export class LspFrameParser {
  private buf = Buffer.alloc(0);

  push(chunk: Buffer): unknown[] {
    this.buf = Buffer.concat([this.buf, chunk]);
    const messages: unknown[] = [];
    while (true) {
      const sep = this.buf.indexOf('\r\n\r\n');
      if (sep < 0) break;
      const headerText = this.buf.subarray(0, sep).toString('ascii');
      const m = /Content-Length:\s*(\d+)/i.exec(headerText);
      if (!m) {
        this.buf = this.buf.subarray(sep + 4);
        continue;
      }
      const len = Number(m[1]);
      const frameEnd = sep + 4 + len;
      if (this.buf.length < frameEnd) break;
      const bodyStr = this.buf.subarray(sep + 4, frameEnd).toString('utf8');
      this.buf = this.buf.subarray(frameEnd);
      try {
        messages.push(JSON.parse(bodyStr));
      } catch { /* skip malformed frame */ }
    }
    return messages;
  }
}

interface PendingReq {
  resolve: (v: any) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
}

export class HeadlessLspSession {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private parser = new LspFrameParser();
  private nextId = 1;
  private pending = new Map<number, PendingReq>();
  private openVersions = new Map<string, number>();
  private diagnosticsByUri = new Map<string, LspDiagnostic[]>();
  private initialized = false;
  private lastActivityAt = Date.now();

  constructor(
    public readonly workspaceRoot: string,
    public readonly spec: LspServerSpec,
    public readonly executable: string,
  ) {}

  get isAlive(): boolean {
    return this.proc !== null && this.proc.exitCode === null && !this.proc.killed;
  }

  get idleMs(): number {
    return Date.now() - this.lastActivityAt;
  }

  async start(): Promise<void> {
    if (this.initialized && this.isAlive) return;
    this.proc = spawn(this.executable, this.spec.args, {
      cwd: this.workspaceRoot,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.proc.stdout.on('data', (chunk: Buffer) => {
      for (const msg of this.parser.push(chunk) as any[]) {
        this.handleMessage(msg);
      }
    });
    this.proc.on('exit', () => {
      for (const p of this.pending.values()) {
        clearTimeout(p.timer);
        p.reject(new Error(`LSP server ${this.spec.command} exited`));
      }
      this.pending.clear();
      this.initialized = false;
      this.proc = null;
    });

    const rootUri = pathToFileURL(this.workspaceRoot).toString();
    await this.request('initialize', {
      processId: process.pid,
      rootUri,
      workspaceFolders: [{ uri: rootUri, name: path.basename(this.workspaceRoot) }],
      capabilities: {
        textDocument: {
          hover: { contentFormat: ['markdown', 'plaintext'] },
          definition: { linkSupport: true },
          references: {},
          documentSymbol: { hierarchicalDocumentSymbolSupport: true },
          publishDiagnostics: {},
        },
      },
    }, 15_000);
    this.notify('initialized', {});
    this.initialized = true;
  }

  private handleMessage(msg: any): void {
    if (typeof msg?.id === 'number' && this.pending.has(msg.id)) {
      const p = this.pending.get(msg.id)!;
      this.pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.error) p.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
      else p.resolve(msg.result);
      return;
    }
    if (msg?.method === 'textDocument/publishDiagnostics' && msg.params?.uri) {
      const uri = String(msg.params.uri);
      const list: LspDiagnostic[] = (Array.isArray(msg.params.diagnostics) ? msg.params.diagnostics : []).map((d: any) => ({
        line: (d.range?.start?.line ?? 0) + 1,
        character: (d.range?.start?.character ?? 0) + 1,
        severity: SEVERITY_MAP[Number(d.severity)] ?? 'info',
        message: String(d.message ?? ''),
        ...(d.source ? { source: String(d.source) } : {}),
      }));
      this.diagnosticsByUri.set(uri, list);
    }
  }

  notify(method: string, params: unknown): void {
    if (!this.proc?.stdin.writable) return;
    this.lastActivityAt = Date.now();
    this.proc.stdin.write(encodeLspFrame({ jsonrpc: '2.0', method, params }));
  }

  request(method: string, params: unknown, timeoutMs = 10_000): Promise<any> {
    if (!this.proc?.stdin.writable) {
      return Promise.reject(new Error(`LSP server ${this.spec.command} is not running`));
    }
    this.lastActivityAt = Date.now();
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`LSP request ${method} timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.proc!.stdin.write(encodeLspFrame({ jsonrpc: '2.0', id, method, params }));
    });
  }

  async syncFile(absPath: string): Promise<string> {
    await this.start();
    const uri = pathToFileURL(absPath).toString();
    const text = await fs.readFile(absPath, 'utf8');
    const prevVersion = this.openVersions.get(uri);
    if (prevVersion === undefined) {
      this.openVersions.set(uri, 1);
      this.notify('textDocument/didOpen', {
        textDocument: { uri, languageId: this.spec.languageId, version: 1, text },
      });
    } else {
      const nextVer = prevVersion + 1;
      this.openVersions.set(uri, nextVer);
      this.notify('textDocument/didChange', {
        textDocument: { uri, version: nextVer },
        contentChanges: [{ text }],
      });
    }
    return uri;
  }

  async definition(absPath: string, line1: number, char1: number): Promise<LspLocation[]> {
    const uri = await this.syncFile(absPath);
    const res = await this.request('textDocument/definition', {
      textDocument: { uri },
      position: { line: Math.max(0, line1 - 1), character: Math.max(0, char1 - 1) },
    });
    return normalizeLocations(res);
  }

  async references(absPath: string, line1: number, char1: number): Promise<LspLocation[]> {
    const uri = await this.syncFile(absPath);
    const res = await this.request('textDocument/references', {
      textDocument: { uri },
      position: { line: Math.max(0, line1 - 1), character: Math.max(0, char1 - 1) },
      context: { includeDeclaration: true },
    });
    return normalizeLocations(res);
  }

  async hover(absPath: string, line1: number, char1: number): Promise<string | null> {
    const uri = await this.syncFile(absPath);
    const res = await this.request('textDocument/hover', {
      textDocument: { uri },
      position: { line: Math.max(0, line1 - 1), character: Math.max(0, char1 - 1) },
    });
    if (!res?.contents) return null;
    const c = res.contents;
    if (typeof c === 'string') return c;
    if (typeof c.value === 'string') return c.value;
    if (Array.isArray(c)) return c.map((x: any) => (typeof x === 'string' ? x : x?.value ?? '')).filter(Boolean).join('\n');
    return null;
  }

  async documentSymbols(absPath: string): Promise<Array<{ name: string; line: number; endLine: number }>> {
    const uri = await this.syncFile(absPath);
    const res = await this.request('textDocument/documentSymbol', { textDocument: { uri } });
    if (!Array.isArray(res)) return [];
    const flat: Array<{ name: string; line: number; endLine: number }> = [];
    const walk = (items: any[], prefix = '') => {
      for (const item of items) {
        const range = item.range ?? item.location?.range;
        const name = prefix ? `${prefix}.${item.name}` : String(item.name ?? '');
        flat.push({
          name,
          line: (range?.start?.line ?? 0) + 1,
          endLine: (range?.end?.line ?? range?.start?.line ?? 0) + 1,
        });
        if (Array.isArray(item.children)) walk(item.children, name);
      }
    };
    walk(res);
    return flat;
  }

  async diagnostics(absPath: string, waitMs = 600): Promise<LspDiagnostic[]> {
    const uri = await this.syncFile(absPath);
    if (!this.diagnosticsByUri.has(uri)) {
      await new Promise((r) => setTimeout(r, waitMs));
    }
    return this.diagnosticsByUri.get(uri) ?? [];
  }

  dispose(): void {
    try {
      this.notify('shutdown', {});
      this.notify('exit', {});
    } catch { /* ignore */ }
    try { this.proc?.kill(); } catch { /* ignore */ }
    this.proc = null;
    this.initialized = false;
  }
}

function normalizeLocations(raw: any): LspLocation[] {
  if (!raw) return [];
  const arr = Array.isArray(raw) ? raw : [raw];
  const out: LspLocation[] = [];
  for (const item of arr) {
    const uri = item?.uri ?? item?.targetUri;
    const range = item?.range ?? item?.targetSelectionRange ?? item?.targetRange;
    if (typeof uri !== 'string' || !range?.start) continue;
    let file = uri;
    try { if (uri.startsWith('file://')) file = fileURLToPath(uri); } catch { /* keep uri */ }
    out.push({
      file,
      line: Number(range.start.line ?? 0) + 1,
      character: Number(range.start.character ?? 0) + 1,
    });
  }
  return out;
}

class HeadlessLspManager {
  private sessions = new Map<string, HeadlessLspSession>();
  private readonly IDLE_TTL_MS = 5 * 60_000;

  async getSessionForFile(absPath: string, workspaceRoot: string): Promise<{ session?: HeadlessLspSession; unavailableReason?: string }> {
    const spec = detectLspSpecForFile(absPath);
    if (!spec) {
      return { unavailableReason: `No built-in LSP server mapping for extension "${path.extname(absPath)}".` };
    }
    const key = `${workspaceRoot}::${spec.languageId}`;
    this.pruneIdle();
    const existing = this.sessions.get(key);
    if (existing?.isAlive) return { session: existing };

    const exe = resolveLspExecutable(spec.command, workspaceRoot);
    if (!exe) {
      return { unavailableReason: `LSP server "${spec.command}" is not installed on PATH or in node_modules/.bin.` };
    }
    const session = new HeadlessLspSession(workspaceRoot, spec, exe);
    this.sessions.set(key, session);
    return { session };
  }

  pruneIdle(): void {
    for (const [k, s] of this.sessions) {
      if (!s.isAlive || s.idleMs > this.IDLE_TTL_MS) {
        s.dispose();
        this.sessions.delete(k);
      }
    }
  }

  disposeAll(): void {
    for (const s of this.sessions.values()) s.dispose();
    this.sessions.clear();
  }
}

export const headlessLspManager = new HeadlessLspManager();
