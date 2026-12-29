/**
 * OpenCodeAgentHarness — Dual-transport Swappable AgentHarness for OpenCode (`opencode`)
 *
 * 支持双通道：
 *   1. `transport: 'acp'`（默认）：持久化 `opencode acp` JSON-RPC 2.0 代理：
 *        - 跨轮会话常驻 + `session/load` 断点续接
 *        - `session/request_permission` 直连 Mevrel 统一审批卡
 *        - `diff` → `edit_file_stream` 文件变更预览
 *        - `session/cancel` 实时取消
 *   2. `transport: 'json'`：单轮 `opencode run --format json [--session <id>] [--model <m>] [--variant <effort>] [--thinking] [--auto]`
 *   3. 模型发现：`listModels()` 走 `opencode models` 解析真实可用模型列表
 */
import { spawn, execFile, type ChildProcess } from 'node:child_process';
import { promisify } from 'node:util';
import type {
  AgentHarness,
  HarnessAvailability,
  HarnessCapabilities,
  HarnessEvent,
  HarnessModelInfo,
  HarnessTurnInput,
  HarnessTurnResult,
} from '../contract.js';
import { AcpHarnessTransport, cleanHarnessEnv, resolveSpawnCommand } from '../transports/acpTransport.js';

const execFileAsync = promisify(execFile);

export type OpenCodeTransportMode = 'acp' | 'json';

export interface OpenCodeHarnessOptions {
  /** 可执行文件名或绝对路径（默认读取 OPENCODE_CLI_BIN 或 'opencode'） */
  binary?: string;
  /** 通道模式：'acp'（默认，持久化双向 ACP）或 'json'（单轮 opencode run --format json） */
  transport?: OpenCodeTransportMode;
  /** 附加固定 CLI 参数 */
  extraArgs?: string[];
  /** 附加环境变量 */
  env?: NodeJS.ProcessEnv;
}

export const OPENCODE_HARNESS_CAPABILITIES: HarnessCapabilities = {
  streamingText: true,
  streamingReasoning: true,
  streamingFileEdits: true,
  midTurnInject: 'none',
  steer: false,
  pauseResume: false,
  toolApprovalCallback: true,
  askUserCallback: false,
  compaction: false,
  memoryReset: true,
  sessionResume: true,
  hostTools: false,
  providerRouting: 'harness',
};

const OPENCODE_TOOL_NAME: Record<string, string> = {
  bash: 'execute_shell',
  write: 'write_file',
  edit: 'edit',
  patch: 'edit',
  multiedit: 'edit',
  read: 'readfile',
  glob: 'search',
  grep: 'search',
  list: 'search',
  webfetch: 'web_fetch',
};

function targetPathOf(args: Record<string, unknown>): string | undefined {
  for (const key of ['filePath', 'file_path', 'path']) {
    if (typeof args[key] === 'string' && args[key]) return args[key] as string;
  }
  return undefined;
}

export interface OpenCodeParsedState {
  externalSessionId?: string;
  text: string;
  totalTokens: number;
  iterations: number;
  toolCalls: number;
  errorMessage?: string;
}

export interface OpenCodeNdjsonParser {
  feed(line: string): HarnessEvent[];
  getState(): OpenCodeParsedState;
}

/** 纯函数流式解析器 —— 用于 `opencode run --format json` */
export function createOpenCodeNdjsonParser(): OpenCodeNdjsonParser {
  let externalSessionId: string | undefined;
  let text = '';
  let totalTokens = 0;
  let iterations = 0;
  let toolCalls = 0;
  let errorMessage: string | undefined;

  return {
    feed(line: string): HarnessEvent[] {
      const trimmed = line.trim();
      if (!trimmed) return [];
      let ev: any;
      try {
        ev = JSON.parse(trimmed);
      } catch {
        return [];
      }
      if (!ev || typeof ev !== 'object') return [];

      if (typeof ev.sessionID === 'string' && ev.sessionID) {
        externalSessionId = ev.sessionID;
      }
      const part = ev.part ?? {};

      switch (ev.type) {
        case 'step_start':
          iterations++;
          return [];

        case 'text': {
          const delta = typeof part.text === 'string' ? part.text : '';
          if (!delta) return [];
          text += (text ? '\n' : '') + delta;
          return [{ type: 'text', delta }];
        }

        case 'reasoning': {
          const delta = typeof part.text === 'string' ? part.text : '';
          return delta ? [{ type: 'reasoning', delta }] : [];
        }

        case 'tool_use': {
          toolCalls++;
          const raw = String(part.tool ?? 'tool');
          const name = OPENCODE_TOOL_NAME[raw] ?? raw;
          const st = part.state ?? {};
          const args = (st.input && typeof st.input === 'object' ? st.input : {}) as Record<string, unknown>;
          const toolId = typeof part.callID === 'string' ? part.callID : undefined;
          const targetPath = targetPathOf(args);
          const out: HarnessEvent[] = [{
            type: 'tool_call_start',
            name,
            args,
            toolId,
            targetPath,
            description: typeof st.title === 'string' ? st.title : undefined,
          }];
          if (st.status === 'completed' || st.status === 'error') {
            const output = String(st.output ?? st.error ?? '').slice(-4000);
            out.push({
              type: 'tool_call_end',
              name,
              toolId,
              targetPath,
              success: st.status === 'completed',
              output,
              error: st.status === 'error' ? output || 'Tool failed' : undefined,
            });
          }
          return out;
        }

        case 'step_finish': {
          const out: HarnessEvent[] = [];
          const t = part.tokens;
          if (t && typeof t === 'object' && (t.input || t.output || t.cache?.read)) {
            const inputTokens = Number(t.input ?? 0) + Number(t.cache?.write ?? 0);
            const outputTokens = Number(t.output ?? 0) + Number(t.reasoning ?? 0);
            const cacheReadTokens = Number(t.cache?.read ?? 0);
            totalTokens += inputTokens + outputTokens;
            out.push({
              type: 'token_usage',
              inputTokens,
              outputTokens,
              cacheReadTokens,
              totalTokens: inputTokens + outputTokens,
            });
          }
          if (part.reason === 'stop' && text) {
            out.push({ type: 'text_complete' });
          }
          return out;
        }

        case 'error': {
          const err = ev.error ?? {};
          const msg = String(err.data?.message ?? err.message ?? err.name ?? 'OpenCode error');
          errorMessage = msg;
          return [{ type: 'error', message: msg }];
        }

        default:
          return [];
      }
    },

    getState(): OpenCodeParsedState {
      return {
        externalSessionId,
        text: text.trim(),
        totalTokens,
        iterations: Math.max(1, iterations),
        toolCalls,
        errorMessage,
      };
    },
  };
}

export class OpenCodeAgentHarness implements AgentHarness {
  readonly id = 'opencode';
  readonly displayName = 'OpenCode';
  readonly kind = 'external' as const;
  readonly description = 'External OpenCode harness over persistent ACP (opencode acp) or JSON stream (opencode run --format json)';
  readonly capabilities: HarnessCapabilities;

  private readonly transport: OpenCodeTransportMode;
  private readonly acp: AcpHarnessTransport;
  private readonly sessionIds = new Map<string, string>();
  private readonly activeProcs = new Map<string, ChildProcess>();

  constructor(private readonly options: OpenCodeHarnessOptions = {}) {
    this.transport = options.transport ?? 'acp';
    this.capabilities = this.transport === 'acp'
      ? { ...OPENCODE_HARNESS_CAPABILITIES }
      : { ...OPENCODE_HARNESS_CAPABILITIES, streamingFileEdits: false, toolApprovalCallback: false };
    this.acp = new AcpHarnessTransport({
      id: 'opencode',
      resolveBinary: () => this.resolveBinary(),
      acpArgs: ['acp', ...(options.extraArgs ?? [])],
      env: options.env,
    });
  }

  private resolveBinary(): string {
    return this.options.binary || process.env.OPENCODE_CLI_BIN || 'opencode';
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
    try {
      const cmd = resolveSpawnCommand(binary, ['models']);
      const { stdout } = await execFileAsync(cmd.file, cmd.args, {
        cwd: opts?.cwd,
        timeout: 12_000,
        env: cleanHarnessEnv(this.options.env),
      });
      return stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0 && !line.startsWith('─') && line.includes('/'))
        .map((id) => {
          const [provider, ...rest] = id.split('/');
          return {
            id,
            provider,
            name: rest.join('/') || id,
          };
        });
    } catch {
      return [];
    }
  }

  async probeAcpHandshake(cwd?: string): Promise<{ protocolVersion: number; sessionId: string }> {
    return this.acp.probeHandshake(cwd);
  }

  async runTurn(input: HarnessTurnInput): Promise<HarnessTurnResult> {
    if (this.transport === 'acp') {
      return this.acp.runTurn(input);
    }
    return this.runJsonTurn(input);
  }

  private async runJsonTurn(input: HarnessTurnInput): Promise<HarnessTurnResult> {
    const binary = this.resolveBinary();
    const args: string[] = ['run', '--format', 'json', '--thinking'];
    const existingSession = this.sessionIds.get(input.sessionId);
    if (existingSession) args.push('--session', existingSession);
    if (input.modelName) args.push('--model', input.modelName);
    if (input.effortLevel) args.push('--variant', input.effortLevel);
    if (input.metadata?.permission === 'full' || input.metadata?.permission === 'auto') {
      args.push('--auto');
    }
    if (this.options.extraArgs?.length) args.push(...this.options.extraArgs);
    args.push(input.prompt);

    const parser = createOpenCodeNdjsonParser();
    const cmd = resolveSpawnCommand(binary, args);
    const child = spawn(cmd.file, cmd.args, {
      cwd: input.cwd || process.cwd(),
      env: cleanHarnessEnv(this.options.env),
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.activeProcs.set(input.sessionId, child);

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
    if (this.activeProcs.get(input.sessionId) === child) this.activeProcs.delete(input.sessionId);
    if (lineBuf.trim()) {
      for (const ev of parser.feed(lineBuf)) input.emit(ev);
    }

    const st = parser.getState();
    if (st.externalSessionId) this.sessionIds.set(input.sessionId, st.externalSessionId);

    const interrupted = input.signal.aborted;
    const failed = !interrupted && (Boolean(st.errorMessage) || (exitCode !== 0 && !st.text));
    const errorMessage = failed
      ? (st.errorMessage || stderrBuf.trim() || `OpenCode exited with code ${exitCode}`)
      : undefined;

    return {
      text: st.text,
      failed,
      interrupted,
      interruptReason: interrupted ? 'user' : undefined,
      errorMessage,
      totalTokens: st.totalTokens,
      iterations: st.iterations,
      toolCalls: st.toolCalls,
      externalSessionId: st.externalSessionId ?? existingSession,
    };
  }

  abort(sessionId: string): void {
    this.acp.abort(sessionId);
    const child = this.activeProcs.get(sessionId);
    if (child && !child.killed) child.kill('SIGTERM');
  }

  clear(sessionId: string): void {
    this.acp.clear(sessionId);
    this.sessionIds.delete(sessionId);
  }

  disposeSession(sessionId: string): void {
    this.acp.disposeSession(sessionId);
    this.abort(sessionId);
    this.activeProcs.delete(sessionId);
    this.sessionIds.delete(sessionId);
  }

  dispose(): void {
    this.acp.dispose();
    for (const sid of [...this.activeProcs.keys()]) this.disposeSession(sid);
    this.sessionIds.clear();
  }
}
