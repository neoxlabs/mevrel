/**
 * PiAgentHarness — Full-featured Swappable AgentHarness for Pi Coding Agent (`pi`)
 *
 * 支持双通道：
 *   1. `transport: 'rpc'`（默认）：持久化每会话 `pi --mode rpc` 双向 JSONL RPC：
 *        - `prompt` / `steer`（运行中立即插话）/ `follow_up`（轮末排队）
 *        - `abort`（不断进程优雅中断）/ `compact`（原生压缩）/ `new_session`（重置）
 *        - `get_state` / `get_available_models` / `set_model` / `set_thinking_level`
 *   2. `transport: 'json'`：无状态单轮 `pi --mode json -p <prompt>`（自动续接 `--session`）
 */
import { spawn, execFile, type ChildProcess } from 'node:child_process';
import { promisify } from 'node:util';
import type {
  AgentHarness,
  HarnessAvailability,
  HarnessCapabilities,
  HarnessEvent,
  HarnessInjectedMessage,
  HarnessModelInfo,
  HarnessTurnInput,
  HarnessTurnResult,
} from '../contract.js';
import { cleanHarnessEnv, resolveSpawnCommand } from '../transports/acpTransport.js';

const execFileAsync = promisify(execFile);

export type PiTransportMode = 'rpc' | 'json';

export interface PiHarnessOptions {
  /** 可执行文件名或绝对路径（默认读取 PI_CLI_BIN 或 'pi'） */
  binary?: string;
  /** 通道模式：'rpc'（持久化双向 JSONL，默认）或 'json'（单轮子进程） */
  transport?: PiTransportMode;
  /** 附加固定 CLI 参数 */
  extraArgs?: string[];
  /** 附加环境变量 */
  env?: NodeJS.ProcessEnv;
}

export const PI_HARNESS_CAPABILITIES: HarnessCapabilities = {
  streamingText: true,
  streamingReasoning: true,
  streamingFileEdits: false,
  midTurnInject: 'next-step',
  steer: true,
  pauseResume: false,
  toolApprovalCallback: false,
  askUserCallback: false,
  compaction: true,
  memoryReset: true,
  sessionResume: true,
  hostTools: false,
  providerRouting: 'harness',
};

const PI_TOOL_NAME: Record<string, string> = {
  bash: 'execute_shell',
  read: 'readfile',
  write: 'write_file',
  edit: 'edit',
  grep: 'search',
  find: 'search',
  ls: 'search',
};

const PI_THINKING_LEVELS = new Set(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);

function extractTextContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((block: any) => {
      if (typeof block === 'string') return block;
      if (block && typeof block === 'object' && typeof block.text === 'string') return block.text;
      return '';
    })
    .join('');
}

function targetPathOf(args: Record<string, unknown>): string | undefined {
  for (const key of ['path', 'file_path', 'filePath']) {
    if (typeof args[key] === 'string' && args[key]) return args[key] as string;
  }
  return undefined;
}

export interface PiParsedState {
  externalSessionId?: string;
  text: string;
  totalTokens: number;
  toolCalls: number;
  failedError?: string;
  aborted: boolean;
  settled: boolean;
}

export interface PiNdjsonParser {
  feed(line: string): HarnessEvent[];
  feedObject(ev: any): HarnessEvent[];
  getState(): PiParsedState;
}

/** 纯函数流式解析器 —— 兼容 Pi `--mode json` 与 `--mode rpc` 事件流 */
export function createPiNdjsonParser(): PiNdjsonParser {
  const startArgs = new Map<string, Record<string, unknown>>();
  let streamedAnyTextInMsg = false;
  let externalSessionId: string | undefined;
  let text = '';
  let totalTokens = 0;
  let toolCalls = 0;
  let failedError: string | undefined;
  let aborted = false;
  let settled = false;

  const feedObject = (ev: any): HarnessEvent[] => {
    if (!ev || typeof ev !== 'object') return [];

    switch (ev.type) {
      case 'session':
        if (typeof ev.id === 'string' && ev.id) externalSessionId = ev.id;
        return [];

      case 'message_start':
        streamedAnyTextInMsg = false;
        return [];

      case 'message_update': {
        const ae = ev.assistantMessageEvent ?? ev.event ?? {};
        if (ae.type === 'text_delta' && typeof ae.delta === 'string' && ae.delta) {
          streamedAnyTextInMsg = true;
          text += ae.delta;
          return [{ type: 'text', delta: ae.delta }];
        }
        if ((ae.type === 'thinking_delta' || ae.type === 'reasoning_delta') && typeof ae.delta === 'string' && ae.delta) {
          return [{ type: 'reasoning', delta: ae.delta }];
        }
        return [];
      }

      case 'message_end': {
        const msg = ev.message ?? {};
        if (msg.role !== 'assistant') return [];
        const out: HarnessEvent[] = [];
        const u = msg.usage;
        if (u && typeof u === 'object' && (u.input || u.output || u.cacheRead)) {
          const inputTokens = Number(u.input ?? 0);
          const outputTokens = Number(u.output ?? 0);
          const cacheReadTokens = Number(u.cacheRead ?? 0);
          totalTokens += inputTokens + outputTokens;
          out.push({
            type: 'token_usage',
            inputTokens,
            outputTokens,
            cacheReadTokens,
            totalTokens: inputTokens + outputTokens,
          });
        }
        if (msg.stopReason === 'aborted') {
          aborted = true;
          return out;
        }
        if (msg.stopReason === 'error') {
          failedError = String(msg.errorMessage ?? 'Pi request failed');
          return out;
        }
        failedError = undefined;
        const finalBody = extractTextContent(msg.content);
        if (!streamedAnyTextInMsg && finalBody) {
          text += (text ? '\n' : '') + finalBody;
          out.push({ type: 'text', delta: finalBody });
        }
        if (finalBody || streamedAnyTextInMsg) {
          out.push({ type: 'text_complete' });
        }
        streamedAnyTextInMsg = false;
        return out;
      }

      case 'tool_execution_start': {
        toolCalls++;
        const raw = String(ev.toolName ?? 'tool');
        const name = PI_TOOL_NAME[raw] ?? raw;
        const args = (ev.args && typeof ev.args === 'object' ? ev.args : {}) as Record<string, unknown>;
        const toolId = typeof ev.toolCallId === 'string' ? ev.toolCallId : undefined;
        if (toolId) startArgs.set(toolId, args);
        return [{
          type: 'tool_call_start',
          name,
          args,
          toolId,
          targetPath: targetPathOf(args),
        }];
      }

      case 'tool_execution_end': {
        const raw = String(ev.toolName ?? 'tool');
        const name = PI_TOOL_NAME[raw] ?? raw;
        const toolId = typeof ev.toolCallId === 'string' ? ev.toolCallId : undefined;
        const args = (ev.args && typeof ev.args === 'object'
          ? ev.args
          : (toolId ? startArgs.get(toolId) : undefined)) as Record<string, unknown> | undefined;
        if (toolId) startArgs.delete(toolId);
        const output = extractTextContent(ev.result?.content).slice(-4000);
        return [{
          type: 'tool_call_end',
          name,
          toolId,
          targetPath: args ? targetPathOf(args) : undefined,
          success: ev.isError !== true,
          output,
          error: ev.isError === true ? output || 'Tool failed' : undefined,
        }];
      }

      case 'auto_compaction_start':
        return [{ type: 'compacting', message: 'Pi is compacting context…' }];

      case 'auto_retry_end':
        if (ev.success === false && typeof ev.finalError === 'string') {
          failedError = ev.finalError;
        }
        return [];

      case 'agent_settled':
        settled = true;
        if (ev.aborted) aborted = true;
        return [];

      case 'agent_end':
        // Older Pi builds emit agent_end without agent_settled
        return [];

      default:
        return [];
    }
  };

  return {
    feed(line: string): HarnessEvent[] {
      const trimmed = line.trim();
      if (!trimmed) return [];
      try {
        return feedObject(JSON.parse(trimmed));
      } catch {
        return [];
      }
    },
    feedObject,
    getState(): PiParsedState {
      return {
        externalSessionId,
        text: text.trim(),
        totalTokens,
        toolCalls,
        failedError,
        aborted,
        settled,
      };
    },
  };
}

/** 持久化单会话 `pi --mode rpc` 进程客户端 */
export class PiRpcClient {
  private readonly child: ChildProcess;
  private nextReqId = 1;
  private readonly pending = new Map<string, { resolve: (v: any) => void; reject: (e: Error) => void; timer?: ReturnType<typeof setTimeout> }>();
  private eventListeners = new Set<(ev: any) => void>();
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
      for (const fn of this.eventListeners) {
        try { fn({ type: '__rpc_closed', reason }); } catch { /* ignore */ }
      }
    };

    this.child.once('error', (err) => failAll(err.message));
    this.child.once('close', (code, sig) => {
      failAll(this.stderrBuf.trim() || `pi rpc exited (code=${code ?? 'null'}, signal=${sig ?? 'none'})`);
    });
  }

  get alive(): boolean {
    return !this.closed && !this.child.killed && this.child.exitCode === null;
  }

  onEvent(listener: (ev: any) => void): () => void {
    this.eventListeners.add(listener);
    return () => { this.eventListeners.delete(listener); };
  }

  send(cmd: Record<string, unknown>, timeoutMs = 30_000): Promise<any> {
    if (!this.alive || !this.child.stdin?.writable) {
      return Promise.reject(new Error(this.stderrBuf.trim() || 'Pi RPC process is not running'));
    }
    const id = `pi-${this.nextReqId++}`;
    return new Promise((resolve, reject) => {
      const timer = timeoutMs > 0
        ? setTimeout(() => {
          this.pending.delete(id);
          reject(new Error(`Pi RPC "${String(cmd.type)}" timed out after ${timeoutMs}ms`));
        }, timeoutMs)
        : undefined;
      this.pending.set(id, { resolve, reject, timer });
      this.child.stdin!.write(`${JSON.stringify({ ...cmd, id })}\n`);
    });
  }

  sendNoWait(cmd: Record<string, unknown>): boolean {
    if (!this.alive || !this.child.stdin?.writable) return false;
    this.child.stdin.write(`${JSON.stringify(cmd)}\n`);
    return true;
  }

  private handleLine(line: string): void {
    let msg: any;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'response' && typeof msg.id === 'string') {
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      this.pending.delete(msg.id);
      if (entry.timer) clearTimeout(entry.timer);
      if (msg.success === false) {
        entry.reject(new Error(String(msg.error ?? `Pi RPC ${msg.command ?? ''} failed`)));
      } else {
        entry.resolve(msg.data);
      }
      return;
    }

    for (const fn of this.eventListeners) {
      try { fn(msg); } catch { /* ignore */ }
    }
  }

  dispose(): void {
    this.closed = true;
    for (const p of this.pending.values()) {
      if (p.timer) clearTimeout(p.timer);
      p.reject(new Error('Pi RPC client disposed'));
    }
    this.pending.clear();
    this.eventListeners.clear();
    if (!this.child.killed) {
      this.child.kill('SIGTERM');
      const ref = setTimeout(() => {
        if (!this.child.killed) this.child.kill('SIGKILL');
      }, 1500);
      ref.unref?.();
    }
  }
}

interface PiRpcSessionState {
  client: PiRpcClient;
  cwd: string;
  externalSessionId?: string;
  pendingCount: number;
  running: boolean;
}

export class PiAgentHarness implements AgentHarness {
  readonly id = 'pi';
  readonly displayName = 'Pi Coding Agent';
  readonly kind = 'external' as const;
  readonly description = 'External Pi CLI harness over persistent JSONL RPC (pi --mode rpc) with steer, follow-up, compact, and session resume';
  readonly capabilities: HarnessCapabilities;

  private readonly transport: PiTransportMode;
  private readonly rpcSessions = new Map<string, PiRpcSessionState>();
  private readonly jsonSessionIds = new Map<string, string>();
  private readonly activeJsonProcs = new Map<string, ChildProcess>();

  constructor(private readonly options: PiHarnessOptions = {}) {
    this.transport = options.transport ?? 'rpc';
    this.capabilities = this.transport === 'rpc'
      ? { ...PI_HARNESS_CAPABILITIES }
      : { ...PI_HARNESS_CAPABILITIES, midTurnInject: 'none', steer: false, compaction: false };
  }

  private resolveBinary(): string {
    return this.options.binary || process.env.PI_CLI_BIN || 'pi';
  }

  async detect(): Promise<HarnessAvailability> {
    const binary = this.resolveBinary();
    try {
      const cmd = resolveSpawnCommand(binary, ['--version']);
      const { stdout } = await execFileAsync(cmd.file, cmd.args, { timeout: 5000, env: cleanHarnessEnv(this.options.env) });
      return { available: true, binary, version: stdout.trim().split('\n')[0] || undefined };
    } catch (err: unknown) {
      return {
        available: false,
        binary,
        reason: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async listModels(opts?: { cwd?: string }): Promise<HarnessModelInfo[]> {
    const binary = this.resolveBinary();
    const client = new PiRpcClient(binary, ['--mode', 'rpc', '--no-session'], {
      cwd: opts?.cwd,
      env: this.options.env,
    });
    try {
      const data = await client.send({ type: 'get_available_models' }, 15_000);
      const list = Array.isArray(data?.models) ? data.models : [];
      return list
        .filter((m: any) => m && typeof m.id === 'string')
        .map((m: any) => ({
          id: m.provider ? `${m.provider}/${m.id}` : m.id,
          name: typeof m.name === 'string' && m.name ? m.name : m.id,
          provider: typeof m.provider === 'string' ? m.provider : undefined,
          contextWindow: typeof m.contextWindow === 'number' ? m.contextWindow : undefined,
          reasoning: typeof m.reasoning === 'boolean' ? m.reasoning : undefined,
        }));
    } catch {
      return [];
    } finally {
      client.dispose();
    }
  }

  /** 探测 RPC 握手（启动 --mode rpc 并请求 get_state），验证真实二进制可用 */
  async probeRpcState(cwd?: string): Promise<Record<string, unknown>> {
    const client = new PiRpcClient(this.resolveBinary(), ['--mode', 'rpc', '--no-session'], {
      cwd,
      env: this.options.env,
    });
    try {
      const state = await client.send({ type: 'get_state' }, 15_000);
      return (state && typeof state === 'object' ? state : {}) as Record<string, unknown>;
    } finally {
      client.dispose();
    }
  }

  private async ensureRpcSession(sessionId: string, cwd: string | undefined): Promise<PiRpcSessionState> {
    const root = cwd || process.cwd();
    const existing = this.rpcSessions.get(sessionId);
    if (existing && existing.client.alive && existing.cwd === root) {
      return existing;
    }
    if (existing) {
      existing.client.dispose();
      this.rpcSessions.delete(sessionId);
    }

    const args = ['--mode', 'rpc'];
    const prevExtId = this.jsonSessionIds.get(sessionId);
    if (prevExtId) {
      args.push('--session', prevExtId);
    }
    if (this.options.extraArgs?.length) {
      args.push(...this.options.extraArgs);
    }

    const client = new PiRpcClient(this.resolveBinary(), args, { cwd: root, env: this.options.env });
    const session: PiRpcSessionState = { client, cwd: root, pendingCount: 0, running: false };

    try {
      const state = await client.send({ type: 'get_state' }, 20_000);
      if (typeof state?.sessionId === 'string' && state.sessionId) {
        session.externalSessionId = state.sessionId;
        this.jsonSessionIds.set(sessionId, state.sessionId);
      }
      this.rpcSessions.set(sessionId, session);
      return session;
    } catch (err) {
      client.dispose();
      throw err;
    }
  }

  async runTurn(input: HarnessTurnInput): Promise<HarnessTurnResult> {
    if (this.transport === 'json') {
      return this.runJsonTurn(input);
    }
    return this.runRpcTurn(input);
  }

  private async runRpcTurn(input: HarnessTurnInput): Promise<HarnessTurnResult> {
    const session = await this.ensureRpcSession(input.sessionId, input.cwd);

    // Optional per-turn model / thinking override
    if (input.modelName) {
      const slash = input.modelName.indexOf('/');
      const provider = slash > 0 ? input.modelName.slice(0, slash) : (input.providerId || '');
      const modelId = slash > 0 ? input.modelName.slice(slash + 1) : input.modelName;
      if (provider && modelId) {
        try {
          await session.client.send({ type: 'set_model', provider, modelId }, 8_000);
        } catch { /* keep session default model */ }
      }
    }
    if (input.effortLevel && PI_THINKING_LEVELS.has(input.effortLevel)) {
      try {
        await session.client.send({ type: 'set_thinking_level', level: input.effortLevel }, 5_000);
      } catch { /* ignore unsupported thinking level */ }
    }

    const parser = createPiNdjsonParser();
    session.running = true;
    session.pendingCount = 0;

    let resolveDone!: () => void;
    let rejectDone!: (err: Error) => void;
    const settledPromise = new Promise<void>((res, rej) => {
      resolveDone = res;
      rejectDone = rej;
    });

    let sawAgentEnd = false;
    let endGraceTimer: ReturnType<typeof setTimeout> | null = null;
    const unsubscribe = session.client.onEvent((ev) => {
      if (ev?.type === '__rpc_closed') {
        rejectDone(new Error(String(ev.reason ?? 'Pi RPC process closed unexpectedly')));
        return;
      }
      for (const mapped of parser.feedObject(ev)) input.emit(mapped);
      if (ev?.type === 'agent_settled') {
        if (endGraceTimer) clearTimeout(endGraceTimer);
        resolveDone();
      } else if (ev?.type === 'agent_end') {
        sawAgentEnd = true;
        // Wait briefly for agent_settled (which carries final aborted flag in Pi >=1.5)
        if (!endGraceTimer) {
          endGraceTimer = setTimeout(() => resolveDone(), 120);
        }
      }
    });

    const onAbort = () => {
      void session.client.send({ type: 'abort' }, 5_000).catch(() => {});
    };
    if (input.signal.aborted) {
      onAbort();
    } else {
      input.signal.addEventListener('abort', onAbort, { once: true });
    }

    const images = input.attachments
      ?.filter((a) => a.type === 'image' && a.data)
      .map((a) => ({
        type: 'image',
        data: a.data.replace(/^data:[^;]+;base64,/, ''),
        mimeType: a.mediaType || 'image/png',
      }));

    try {
      const disp = await session.client.send({
        type: 'prompt',
        message: input.prompt,
        ...(images?.length ? { images } : {}),
        streamingBehavior: 'followUp',
      }, 30_000);

      // Pi returns disposition === 'handled' when a slash command ran synchronously without starting an agent turn
      if (disp?.disposition !== 'handled') {
        await settledPromise;
      }
    } catch (err: unknown) {
      if (!input.signal.aborted && !sawAgentEnd) {
        return {
          text: parser.getState().text,
          failed: true,
          interrupted: false,
          errorMessage: err instanceof Error ? err.message : String(err),
          totalTokens: parser.getState().totalTokens,
          iterations: 1,
          toolCalls: parser.getState().toolCalls,
          externalSessionId: session.externalSessionId,
        };
      }
    } finally {
      if (endGraceTimer) clearTimeout(endGraceTimer);
      unsubscribe();
      input.signal.removeEventListener('abort', onAbort);
      session.running = false;
      session.pendingCount = 0;
    }

    const st = parser.getState();
    const extId = st.externalSessionId ?? session.externalSessionId;
    if (extId) {
      session.externalSessionId = extId;
      this.jsonSessionIds.set(input.sessionId, extId);
    }

    const interrupted = input.signal.aborted || st.aborted;
    const failed = !interrupted && Boolean(st.failedError);
    return {
      text: st.text,
      failed,
      interrupted,
      interruptReason: interrupted ? 'user' : undefined,
      errorMessage: failed ? st.failedError : undefined,
      totalTokens: st.totalTokens,
      iterations: 1,
      toolCalls: st.toolCalls,
      externalSessionId: extId,
    };
  }

  private async runJsonTurn(input: HarnessTurnInput): Promise<HarnessTurnResult> {
    const binary = this.resolveBinary();
    const args: string[] = ['--mode', 'json'];
    const existingSession = this.jsonSessionIds.get(input.sessionId);
    if (existingSession) args.push('--session', existingSession);
    if (input.modelName) args.push('--model', input.modelName);
    if (input.effortLevel && PI_THINKING_LEVELS.has(input.effortLevel)) args.push('--thinking', input.effortLevel);
    if (this.options.extraArgs?.length) args.push(...this.options.extraArgs);
    args.push('-p', input.prompt);

    const parser = createPiNdjsonParser();
    const cmd = resolveSpawnCommand(binary, args);
    const child = spawn(cmd.file, cmd.args, {
      cwd: input.cwd || process.cwd(),
      env: cleanHarnessEnv(this.options.env),
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.activeJsonProcs.set(input.sessionId, child);

    let stderrBuf = '';
    let lineBuf = '';
    let killTimer: ReturnType<typeof setTimeout> | null = null;

    const killChild = () => {
      if (!child.killed) {
        child.kill('SIGTERM');
        killTimer = setTimeout(() => {
          if (!child.killed) child.kill('SIGKILL');
        }, 1500);
      }
    };

    if (input.signal.aborted) killChild();
    else input.signal.addEventListener('abort', killChild, { once: true });

    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      lineBuf += chunk;
      let idx: number;
      while ((idx = lineBuf.indexOf('\n')) >= 0) {
        const line = lineBuf.slice(0, idx);
        lineBuf = lineBuf.slice(idx + 1);
        for (const ev of parser.feed(line)) input.emit(ev);
      }
    });

    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk: string) => {
      stderrBuf = (stderrBuf + chunk).slice(-4000);
    });

    const exitCode = await new Promise<number | null>((resolve, reject) => {
      child.once('error', reject);
      child.once('close', (code) => resolve(code));
    }).catch((err: unknown) => {
      stderrBuf = err instanceof Error ? err.message : String(err);
      return -1;
    });

    if (killTimer) clearTimeout(killTimer);
    input.signal.removeEventListener('abort', killChild);
    if (this.activeJsonProcs.get(input.sessionId) === child) this.activeJsonProcs.delete(input.sessionId);
    if (lineBuf.trim()) {
      for (const ev of parser.feed(lineBuf)) input.emit(ev);
    }

    const st = parser.getState();
    if (st.externalSessionId) this.jsonSessionIds.set(input.sessionId, st.externalSessionId);

    const interrupted = input.signal.aborted || st.aborted;
    const failed = !interrupted && (Boolean(st.failedError) || (exitCode !== 0 && !st.text));
    const errorMessage = failed
      ? (st.failedError || stderrBuf.trim() || `Pi exited with code ${exitCode}`)
      : undefined;

    return {
      text: st.text,
      failed,
      interrupted,
      interruptReason: interrupted ? 'user' : undefined,
      errorMessage,
      totalTokens: st.totalTokens,
      iterations: 1,
      toolCalls: st.toolCalls,
      externalSessionId: st.externalSessionId ?? existingSession,
    };
  }

  injectMessage(sessionId: string, msg: HarnessInjectedMessage): number {
    const session = this.rpcSessions.get(sessionId);
    if (!session || !session.client.alive || !session.running) return 0;
    const cmdType = msg.when === 'turn-end' ? 'follow_up' : 'steer';
    const images = msg.images?.map((img) => ({
      type: 'image',
      data: img.data.replace(/^data:[^;]+;base64,/, ''),
      mimeType: img.mediaType || 'image/png',
    }));
    const ok = session.client.sendNoWait({
      type: cmdType,
      message: msg.message,
      ...(images?.length ? { images } : {}),
    });
    if (!ok) return 0;
    session.pendingCount++;
    return session.pendingCount;
  }

  steer(sessionId: string): boolean {
    const session = this.rpcSessions.get(sessionId);
    return Boolean(session && session.client.alive && session.running);
  }

  removeLastPendingMessage(sessionId: string): string | null {
    const session = this.rpcSessions.get(sessionId);
    if (!session || !session.client.alive || session.pendingCount <= 0) return null;
    session.client.sendNoWait({ type: 'clear_queue' });
    session.pendingCount = 0;
    return '';
  }

  async compact(sessionId: string): Promise<void> {
    const session = this.rpcSessions.get(sessionId);
    if (!session?.client.alive) return;
    await session.client.send({ type: 'compact' }, 120_000);
  }

  abort(sessionId: string): void {
    const rpc = this.rpcSessions.get(sessionId);
    if (rpc?.client.alive) {
      rpc.client.sendNoWait({ type: 'abort' });
    }
    const child = this.activeJsonProcs.get(sessionId);
    if (child && !child.killed) child.kill('SIGTERM');
  }

  async clear(sessionId: string): Promise<void> {
    this.jsonSessionIds.delete(sessionId);
    const rpc = this.rpcSessions.get(sessionId);
    if (rpc?.client.alive) {
      try {
        await rpc.client.send({ type: 'new_session' }, 10_000);
        const st = await rpc.client.send({ type: 'get_state' }, 10_000);
        rpc.externalSessionId = typeof st?.sessionId === 'string' ? st.sessionId : undefined;
      } catch {
        this.disposeSession(sessionId);
      }
    }
  }

  disposeSession(sessionId: string): void {
    this.abort(sessionId);
    const rpc = this.rpcSessions.get(sessionId);
    if (rpc) {
      rpc.client.dispose();
      this.rpcSessions.delete(sessionId);
    }
    this.activeJsonProcs.delete(sessionId);
    this.jsonSessionIds.delete(sessionId);
  }

  dispose(): void {
    for (const sid of [...this.rpcSessions.keys()]) this.disposeSession(sid);
    for (const sid of [...this.activeJsonProcs.keys()]) this.disposeSession(sid);
    this.jsonSessionIds.clear();
  }
}
