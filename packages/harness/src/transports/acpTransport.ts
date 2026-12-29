/**
 * Shared ACP (Agent Client Protocol) JSON-RPC 2.0 Transport for @mevrel/harness
 *
 * 复用于 OpenCode (`opencode acp`)、Hermes Agent (`hermes acp`) 以及任何标准 ACP 代理：
 *   - 持久化每会话子进程（跨轮复用，零冷启动）
 *   - initialize → session/load（支持时续接）或 session/new → session/prompt
 *   - session/request_permission → 直连宿主 input.requestApproval 审批卡
 *   - session/cancel → 响应 AbortSignal 与主动 abort()
 *   - session/update → 无损映射 text / reasoning / tool_call_start / tool_call_end / edit_file_stream / token_usage
 */
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import type {
  HarnessApprovalCategory,
  HarnessEvent,
  HarnessTurnInput,
  HarnessTurnResult,
} from '../contract.js';

/** 外层父 Agent 注入的环境变量 —— 起外部 Harness 子进程前清掉，防止对方误判自己为子会话 */
const STRIP_PARENT_ENV = [
  'CLAUDECODE',
  'CLAUDE_CODE_ENTRYPOINT',
  'CLAUDE_CODE_SESSION_ID',
  'CLAUDE_CODE_CHILD_SESSION',
  'CLAUDE_CODE_SESSION_ATTENDED',
  'CLAUDE_CODE_MESSAGING_SOCKET',
  'CLAUDE_CODE_MESSAGING_TOKEN',
  'CLAUDE_CODE_EXECPATH',
  'CLAUDE_PID',
  'CODEX_SANDBOX',
  'CODEX_SANDBOX_NETWORK_DISABLED',
  'CODEX_THREAD_ID',
];

export function cleanHarnessEnv(extra?: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const k of STRIP_PARENT_ENV) delete env[k];
  if (extra) {
    for (const [k, v] of Object.entries(extra)) {
      if (v === undefined) continue;
      env[k] = v;
    }
  }
  return env;
}

export function resolveSpawnCommand(binary: string, args: string[]): { file: string; args: string[] } {
  if (process.platform !== 'win32') return { file: binary, args };
  let real = binary;
  if (!/[\\/]/.test(binary)) {
    try {
      const first = execFileSync('where', [binary], { encoding: 'utf8', timeout: 3000 })
        .split(/\r?\n/)
        .map((s) => s.trim())
        .find((l) => /\.(cmd|exe|bat)$/i.test(l));
      if (first) real = first;
    } catch { /* fallback to binary */ }
  }
  if (/\.(cmd|bat)$/i.test(real)) {
    return { file: process.env.ComSpec || 'cmd.exe', args: ['/d', '/s', '/c', real, ...args] };
  }
  return { file: real, args };
}

type NotificationHandler = (method: string, params: any) => void;
type RequestHandler = (method: string, params: any) => Promise<unknown> | unknown;

export class StdioJsonRpcClient {
  private readonly child: ChildProcess;
  private nextId = 1;
  private readonly pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void; timer?: ReturnType<typeof setTimeout> }>();
  private notifHandler: NotificationHandler | null = null;
  private reqHandler: RequestHandler | null = null;
  private buf = '';
  private stderrBuf = '';
  private closed = false;

  constructor(binary: string, args: string[], opts: { cwd?: string; env?: NodeJS.ProcessEnv } = {}) {
    const cmd = resolveSpawnCommand(binary, args);
    this.child = spawn(cmd.file, cmd.args, {
      cwd: opts.cwd || process.cwd(),
      env: cleanHarnessEnv(opts.env),
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });

    this.child.stdout?.setEncoding('utf8');
    this.child.stdout?.on('data', (chunk: string) => {
      this.buf += chunk;
      let idx: number;
      while ((idx = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, idx).trim();
        this.buf = this.buf.slice(idx + 1);
        if (line) this.handleLine(line);
      }
    });

    this.child.stderr?.setEncoding('utf8');
    this.child.stderr?.on('data', (chunk: string) => {
      this.stderrBuf = (this.stderrBuf + chunk).slice(-4000);
    });

    const failAll = (reason: string) => {
      if (this.closed) return;
      this.closed = true;
      for (const p of this.pending.values()) {
        if (p.timer) clearTimeout(p.timer);
        p.reject(new Error(reason));
      }
      this.pending.clear();
    };

    this.child.once('error', (err) => failAll(err.message));
    this.child.once('close', (code, sig) => {
      const tail = this.stderrBuf.trim();
      failAll(tail || `ACP process exited (code=${code ?? 'null'}, signal=${sig ?? 'none'})`);
    });
  }

  get alive(): boolean {
    return !this.closed && !this.child.killed && this.child.exitCode === null;
  }

  get stderr(): string {
    return this.stderrBuf.trim();
  }

  onNotification(fn: NotificationHandler): void {
    this.notifHandler = fn;
  }

  onRequest(fn: RequestHandler): void {
    this.reqHandler = fn;
  }

  private writeJson(msg: Record<string, unknown>): void {
    if (!this.alive || !this.child.stdin?.writable) return;
    this.child.stdin.write(`${JSON.stringify(msg)}\n`);
  }

  notify(method: string, params?: Record<string, unknown>): void {
    this.writeJson({ jsonrpc: '2.0', method, ...(params !== undefined ? { params } : {}) });
  }

  request(method: string, params?: Record<string, unknown>, timeoutMs = 60_000): Promise<any> {
    if (!this.alive) {
      return Promise.reject(new Error(this.stderrBuf.trim() || 'ACP process is not running'));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = timeoutMs > 0
        ? setTimeout(() => {
          this.pending.delete(id);
          reject(new Error(`ACP request "${method}" timed out after ${timeoutMs}ms`));
        }, timeoutMs)
        : undefined;
      this.pending.set(id, { resolve, reject, timer });
      this.writeJson({ jsonrpc: '2.0', id, method, ...(params !== undefined ? { params } : {}) });
    });
  }

  private handleLine(line: string): void {
    let msg: any;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object') return;

    // Response to our outgoing request
    if (msg.id !== undefined && msg.method === undefined) {
      const entry = this.pending.get(Number(msg.id));
      if (!entry) return;
      this.pending.delete(Number(msg.id));
      if (entry.timer) clearTimeout(entry.timer);
      if (msg.error) {
        entry.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
      } else {
        entry.resolve(msg.result);
      }
      return;
    }

    // Incoming request from agent (e.g. session/request_permission)
    if (msg.id !== undefined && typeof msg.method === 'string') {
      const handler = this.reqHandler;
      Promise.resolve(handler ? handler(msg.method, msg.params) : null)
        .then((result) => {
          this.writeJson({ jsonrpc: '2.0', id: msg.id, result: result ?? null });
        })
        .catch((err: unknown) => {
          this.writeJson({
            jsonrpc: '2.0',
            id: msg.id,
            error: { code: -32000, message: err instanceof Error ? err.message : String(err) },
          });
        });
      return;
    }

    // Incoming notification (e.g. session/update)
    if (typeof msg.method === 'string') {
      this.notifHandler?.(msg.method, msg.params);
    }
  }

  kill(): void {
    this.closed = true;
    for (const p of this.pending.values()) {
      if (p.timer) clearTimeout(p.timer);
      p.reject(new Error('ACP client disposed'));
    }
    this.pending.clear();
    if (!this.child.killed) {
      this.child.kill('SIGTERM');
      const ref = setTimeout(() => {
        if (!this.child.killed) this.child.kill('SIGKILL');
      }, 1500);
      ref.unref?.();
    }
  }
}

export interface AcpTurnState {
  text: string;
  toolCalls: number;
  totalTokens: number;
  tools: Map<string, { name: string; args: Record<string, unknown>; startedAt: number }>;
}

export function createAcpTurnState(): AcpTurnState {
  return { text: '', toolCalls: 0, totalTokens: 0, tools: new Map() };
}

function contentText(c: any): string {
  if (!c) return '';
  if (typeof c === 'string') return c;
  if (c.type === 'text' && typeof c.text === 'string') return c.text;
  return '';
}

function acpToolName(kind: string | undefined, title: string | undefined): string {
  switch (kind) {
    case 'read': return 'read_file';
    case 'edit': return 'edit_file';
    case 'delete': return 'delete_file';
    case 'move': return 'move_file';
    case 'search': return 'search';
    case 'execute': return 'execute_shell';
    case 'fetch': return 'web_fetch';
    default: return title || kind || 'tool';
  }
}

function acpApprovalCategory(kind: string | undefined): HarnessApprovalCategory {
  switch (kind) {
    case 'read':
    case 'search':
      return 'read';
    case 'edit':
    case 'delete':
    case 'move':
      return 'write';
    case 'fetch':
      return 'network';
    default:
      return 'execute';
  }
}

function acpArgsOf(u: any): Record<string, unknown> {
  const raw = u?.rawInput && typeof u.rawInput === 'object' ? { ...u.rawInput } : {};
  const loc = u?.locations?.[0]?.path;
  if (loc && !raw.file_path && !raw.path) raw.file_path = loc;
  if (u?.kind === 'execute' && !raw.command && u?.title) raw.command = u.title;
  return raw;
}

function acpToolEndEvents(u: any, st: AcpTurnState): HarnessEvent[] {
  const id = String(u.toolCallId ?? '');
  const prev = st.tools.get(id) ?? { name: acpToolName(u.kind, u.title), args: acpArgsOf(u), startedAt: Date.now() };
  prev.args = { ...prev.args, ...acpArgsOf(u) };
  st.tools.delete(id);
  st.toolCalls++;

  const out: HarnessEvent[] = [];
  const parts: string[] = [];
  for (const item of u.content ?? []) {
    if (item?.type === 'diff' && typeof item.path === 'string') {
      out.push({
        type: 'edit_file_stream',
        path: item.path,
        filePath: item.path,
        oldString: item.oldText ?? '',
        newString: item.newText ?? '',
        startLine: 1,
        toolId: id || undefined,
        isComplete: true,
        success: u.status !== 'failed',
      });
    } else if (item?.type === 'content') {
      const s = contentText(item.content);
      if (s) parts.push(s);
    } else if (item?.type === 'terminal') {
      parts.push(`[terminal ${item.terminalId ?? ''}]`);
    }
  }
  if (!parts.length && u.rawOutput != null) {
    parts.push(typeof u.rawOutput === 'string' ? u.rawOutput : JSON.stringify(u.rawOutput));
  }
  const output = parts.join('\n').slice(0, 20_000);
  const failed = u.status === 'failed';
  out.push({
    type: 'tool_call_end',
    name: prev.name,
    toolId: id || undefined,
    success: !failed,
    output,
    error: failed ? (output || 'Tool failed') : undefined,
    durationMs: Date.now() - prev.startedAt,
    targetPath: typeof prev.args.file_path === 'string' ? prev.args.file_path : undefined,
  });
  return out;
}

export function mapAcpSessionUpdate(update: any, st: AcpTurnState): HarnessEvent[] {
  switch (update?.sessionUpdate) {
    case 'agent_message_chunk': {
      const delta = contentText(update.content);
      if (!delta) return [];
      st.text += delta;
      return [{ type: 'text', delta }];
    }
    case 'agent_thought_chunk': {
      const delta = contentText(update.content);
      return delta ? [{ type: 'reasoning', delta }] : [];
    }
    case 'tool_call': {
      const id = String(update.toolCallId ?? '');
      const name = acpToolName(update.kind, update.title);
      const args = acpArgsOf(update);
      st.tools.set(id, { name, args, startedAt: Date.now() });
      const out: HarnessEvent[] = [{
        type: 'tool_call_start',
        name,
        toolId: id || undefined,
        args,
        description: typeof update.title === 'string' ? update.title : undefined,
        targetPath: typeof args.file_path === 'string' ? args.file_path : undefined,
      }];
      if (update.status === 'completed' || update.status === 'failed') {
        out.push(...acpToolEndEvents(update, st));
      }
      return out;
    }
    case 'tool_call_update': {
      const id = String(update.toolCallId ?? '');
      const prev = st.tools.get(id);
      if (prev) prev.args = { ...prev.args, ...acpArgsOf(update) };
      if (update.status !== 'completed' && update.status !== 'failed') return [];
      return acpToolEndEvents(update, st);
    }
    case 'usage_update': {
      const u = update.usage ?? update;
      const inputTokens = Number(u.inputTokens ?? u.promptTokens ?? u.used ?? 0);
      const outputTokens = Number(u.outputTokens ?? u.completionTokens ?? 0);
      const cacheReadTokens = Number(u.cachedTokens ?? u.cacheReadTokens ?? 0);
      if (inputTokens || outputTokens) {
        st.totalTokens += inputTokens + outputTokens;
        return [{
          type: 'token_usage',
          inputTokens,
          outputTokens,
          cacheReadTokens: cacheReadTokens || undefined,
          totalTokens: inputTokens + outputTokens,
        }];
      }
      return [];
    }
    default:
      return [];
  }
}

interface AcpSessionEntry {
  rpc: StdioJsonRpcClient;
  acpSessionId: string;
  cwd: string;
  canLoad: boolean;
  onUpdate: ((u: any) => void) | null;
  activeTurn: HarnessTurnInput | null;
}

export interface AcpTransportConfig {
  id: string;
  resolveBinary: () => string;
  acpArgs: string[];
  env?: NodeJS.ProcessEnv;
  initTimeoutMs?: number;
}

export class AcpHarnessTransport {
  private readonly sessions = new Map<string, AcpSessionEntry>();
  private readonly persistedExternalIds = new Map<string, string>();

  constructor(private readonly config: AcpTransportConfig) {}

  getExternalSessionId(sessionId: string): string | undefined {
    return this.sessions.get(sessionId)?.acpSessionId ?? this.persistedExternalIds.get(sessionId);
  }

  private async ensureSession(sessionId: string, cwd: string | undefined, modelName?: string): Promise<AcpSessionEntry> {
    const root = cwd || process.cwd();
    const existing = this.sessions.get(sessionId);
    if (existing && existing.rpc.alive && existing.cwd === root) {
      return existing;
    }
    if (existing) {
      existing.rpc.kill();
      this.sessions.delete(sessionId);
    }

    const rpc = new StdioJsonRpcClient(this.config.resolveBinary(), this.config.acpArgs, {
      cwd: root,
      env: this.config.env,
    });

    const entry: AcpSessionEntry = {
      rpc,
      acpSessionId: '',
      cwd: root,
      canLoad: false,
      onUpdate: null,
      activeTurn: null,
    };

    rpc.onNotification((method, params) => {
      if (method === 'session/update' && params?.sessionId === entry.acpSessionId) {
        entry.onUpdate?.(params.update);
      }
    });

    rpc.onRequest(async (method, params) => {
      if (method !== 'session/request_permission') return null;
      const options: any[] = Array.isArray(params?.options) ? params.options : [];
      const ask = entry.activeTurn?.requestApproval;
      if (ask) {
        const tc = params?.toolCall ?? {};
        const toolName = acpToolName(tc.kind, tc.title);
        const args = (tc.rawInput && typeof tc.rawInput === 'object' ? tc.rawInput : undefined) as Record<string, unknown> | undefined;
        const decision = await ask({
          toolName,
          args,
          reason: typeof tc.title === 'string' ? tc.title : undefined,
          category: acpApprovalCategory(tc.kind),
        });
        if (!decision.approved) {
          const reject = options.find((o) => o.kind === 'reject_once' || o.kind === 'reject_always');
          return reject
            ? { outcome: { outcome: 'selected', optionId: reject.optionId } }
            : { outcome: { outcome: 'cancelled' } };
        }
        const allow = decision.remember
          ? (options.find((o) => o.kind === 'allow_always') ?? options.find((o) => o.kind === 'allow_once'))
          : (options.find((o) => o.kind === 'allow_once') ?? options.find((o) => o.kind === 'allow_always'));
        return allow
          ? { outcome: { outcome: 'selected', optionId: allow.optionId } }
          : { outcome: { outcome: 'cancelled' } };
      }
      const fallback = options.find((o) => o.kind === 'allow_once')
        ?? options.find((o) => o.kind === 'allow_always')
        ?? options[0];
      return fallback
        ? { outcome: { outcome: 'selected', optionId: fallback.optionId } }
        : { outcome: { outcome: 'cancelled' } };
    });

    try {
      const initTimeout = this.config.initTimeoutMs ?? 45_000;
      const init: any = await rpc.request(
        'initialize',
        {
          protocolVersion: 1,
          clientInfo: { name: 'mevrel-harness', version: '0.1.0' },
          clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        },
        initTimeout,
      );
      entry.canLoad = Boolean(init?.agentCapabilities?.loadSession);

      const savedId = this.persistedExternalIds.get(sessionId);
      if (savedId && entry.canLoad) {
        try {
          entry.acpSessionId = savedId;
          await rpc.request('session/load', { sessionId: savedId, cwd: root, mcpServers: [] }, 60_000);
          this.sessions.set(sessionId, entry);
          return entry;
        } catch {
          entry.acpSessionId = '';
        }
      }

      const created: any = await rpc.request('session/new', { cwd: root, mcpServers: [] }, initTimeout);
      const sid = typeof created?.sessionId === 'string' ? created.sessionId : '';
      if (!sid) throw new Error(`${this.config.id} ACP did not return a sessionId`);
      entry.acpSessionId = sid;
      this.persistedExternalIds.set(sessionId, sid);

      if (modelName) {
        try {
          await rpc.request('session/set_model', { sessionId: sid, modelId: modelName }, 10_000);
        } catch {
          // Optional ACP extension; ignore if server does not implement session/set_model
        }
      }

      this.sessions.set(sessionId, entry);
      return entry;
    } catch (err) {
      rpc.kill();
      throw err;
    }
  }

  /** 探测/预热 handshake，可用于测试或验证真实 ACP 服务可用性 */
  async probeHandshake(cwd?: string): Promise<{ protocolVersion: number; agentInfo?: unknown; sessionId: string }> {
    const tempKey = `__probe_${Date.now()}`;
    const entry = await this.ensureSession(tempKey, cwd);
    const sid = entry.acpSessionId;
    this.disposeSession(tempKey);
    return { protocolVersion: 1, sessionId: sid };
  }

  async runTurn(input: HarnessTurnInput): Promise<HarnessTurnResult> {
    const entry = await this.ensureSession(input.sessionId, input.cwd, input.modelName);
    const st = createAcpTurnState();
    entry.activeTurn = input;
    entry.onUpdate = (u) => {
      for (const ev of mapAcpSessionUpdate(u, st)) input.emit(ev);
    };

    const onAbort = () => {
      entry.rpc.notify('session/cancel', { sessionId: entry.acpSessionId });
    };
    if (input.signal.aborted) {
      onAbort();
    } else {
      input.signal.addEventListener('abort', onAbort, { once: true });
    }

    try {
      const promptBlocks: Array<Record<string, unknown>> = [{ type: 'text', text: input.prompt }];
      const res: any = await entry.rpc.request(
        'session/prompt',
        { sessionId: entry.acpSessionId, prompt: promptBlocks },
        0,
      );
      const stopReason = typeof res?.stopReason === 'string' ? res.stopReason : undefined;
      if (st.text) input.emit({ type: 'text_complete' });
      const interrupted = stopReason === 'cancelled' || input.signal.aborted;
      const failed = !interrupted && stopReason === 'refusal';
      return {
        text: st.text.trim(),
        interrupted,
        interruptReason: interrupted ? 'user' : undefined,
        failed,
        errorMessage: failed ? `${this.config.id} refused this request` : undefined,
        totalTokens: st.totalTokens,
        iterations: 1,
        toolCalls: st.toolCalls,
        externalSessionId: entry.acpSessionId,
      };
    } catch (err: unknown) {
      const interrupted = input.signal.aborted;
      return {
        text: st.text.trim(),
        interrupted,
        interruptReason: interrupted ? 'user' : undefined,
        failed: !interrupted,
        errorMessage: interrupted ? undefined : (err instanceof Error ? err.message : String(err)),
        totalTokens: st.totalTokens,
        iterations: 1,
        toolCalls: st.toolCalls,
        externalSessionId: entry.acpSessionId,
      };
    } finally {
      entry.activeTurn = null;
      entry.onUpdate = null;
      input.signal.removeEventListener('abort', onAbort);
    }
  }

  abort(sessionId: string): void {
    const entry = this.sessions.get(sessionId);
    if (entry?.rpc.alive && entry.acpSessionId) {
      entry.rpc.notify('session/cancel', { sessionId: entry.acpSessionId });
    }
  }

  clear(sessionId: string): void {
    this.disposeSession(sessionId);
    this.persistedExternalIds.delete(sessionId);
  }

  disposeSession(sessionId: string): void {
    const entry = this.sessions.get(sessionId);
    if (entry) {
      entry.rpc.kill();
      this.sessions.delete(sessionId);
    }
  }

  dispose(): void {
    for (const sid of [...this.sessions.keys()]) this.disposeSession(sid);
    this.persistedExternalIds.clear();
  }
}
