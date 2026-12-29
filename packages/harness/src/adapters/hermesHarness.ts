/**
 * HermesAgentHarness — Swappable AgentHarness for NousResearch Hermes Agent (`hermes`)
 *
 * 支持双通道 + 自动回落：
 *   1. `transport: 'acp'`（`hermes acp`）：持久化 JSON-RPC 2.0 ACP 代理：
 *        - 跨轮会话常驻 + `session/load` 续跑
 *        - `session/request_permission` 直连 Mevrel 统一审批卡
 *        - `session/cancel` 实时中断 + diff/工具流式事件
 *   2. `transport: 'stream-json'`（`hermes chat -q <prompt> --format stream-json`）：
 *        - 无头 JSONL 流式输出 + `--resume <session_id>` 跨轮续接 + `--model` / `--yolo`
 *   3. `transport: 'auto'`（默认）：优先 `hermes acp`，若旧版不支持 `acp` 子命令则自动回落至 `stream-json`
 */
import { spawn, execFile, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type {
  AgentHarness,
  HarnessAvailability,
  HarnessCapabilities,
  HarnessEvent,
  HarnessTurnInput,
  HarnessTurnResult,
} from '../contract.js';
import { AcpHarnessTransport, cleanHarnessEnv, resolveSpawnCommand } from '../transports/acpTransport.js';

const execFileAsync = promisify(execFile);

export type HermesTransportMode = 'auto' | 'acp' | 'stream-json';

export interface HermesHarnessOptions {
  /** 可执行文件名或绝对路径（默认读取 HERMES_CLI_BIN 或自动探测 hermes） */
  binary?: string;
  /** 通道模式：'auto'（优先 acp，失败回落 stream-json）/ 'acp' / 'stream-json' */
  transport?: HermesTransportMode;
  /** 附加固定 CLI 参数 */
  extraArgs?: string[];
  /** 附加环境变量 */
  env?: NodeJS.ProcessEnv;
}

export const HERMES_HARNESS_CAPABILITIES: HarnessCapabilities = {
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

const HERMES_TOOL_NAME: Record<string, string> = {
  terminal: 'execute_shell',
  bash: 'execute_shell',
  shell: 'execute_shell',
  run_command: 'execute_shell',
  execute_code: 'execute_shell',
  read_file: 'readfile',
  read: 'readfile',
  write_file: 'write_file',
  write: 'write_file',
  patch: 'edit',
  edit_file: 'edit',
  edit: 'edit',
  search_files: 'search',
  grep: 'search',
  find_files: 'search',
  web_search: 'web_search',
  web_extract: 'web_fetch',
  web_fetch: 'web_fetch',
};

function targetPathOf(args: Record<string, unknown>): string | undefined {
  for (const key of ['path', 'file_path', 'filePath', 'filename']) {
    if (typeof args[key] === 'string' && args[key]) return args[key] as string;
  }
  return undefined;
}

function textFromUnknown(val: unknown): string {
  if (typeof val === 'string') return val;
  if (Array.isArray(val)) {
    return val
      .map((item: any) => {
        if (typeof item === 'string') return item;
        if (item && typeof item === 'object' && typeof item.text === 'string') return item.text;
        return '';
      })
      .join('');
  }
  if (val && typeof val === 'object' && typeof (val as any).text === 'string') {
    return String((val as any).text);
  }
  return '';
}

export interface HermesParsedState {
  externalSessionId?: string;
  text: string;
  totalTokens: number;
  iterations: number;
  toolCalls: number;
  errorMessage?: string;
}

export interface HermesStreamJsonParser {
  feed(line: string): HarnessEvent[];
  getState(): HermesParsedState;
}

/** 纯函数解析器 —— 兼容 NousResearch Hermes `chat -q ... --format stream-json` / `json` / plain 输出 */
export function createHermesStreamJsonParser(): HermesStreamJsonParser {
  const openTools = new Map<string, { name: string; targetPath?: string }>();
  let externalSessionId: string | undefined;
  let text = '';
  let totalTokens = 0;
  let iterations = 0;
  let toolCalls = 0;
  let errorMessage: string | undefined;

  const captureSessionId = (ev: any) => {
    const sid = ev?.session_id ?? ev?.sessionId ?? ev?.session?.id;
    if (typeof sid === 'string' && sid) externalSessionId = sid;
  };

  const emitUsage = (u: any): HarnessEvent[] => {
    if (!u || typeof u !== 'object') return [];
    const inputTokens = Number(u.input_tokens ?? u.inputTokens ?? u.prompt_tokens ?? u.input ?? 0);
    const outputTokens = Number(u.output_tokens ?? u.outputTokens ?? u.completion_tokens ?? u.output ?? 0);
    const cacheReadTokens = Number(u.cache_read_tokens ?? u.cacheReadTokens ?? u.cached_tokens ?? 0);
    if (!inputTokens && !outputTokens) return [];
    totalTokens += inputTokens + outputTokens;
    return [{
      type: 'token_usage',
      inputTokens,
      outputTokens,
      cacheReadTokens: cacheReadTokens || undefined,
      totalTokens: inputTokens + outputTokens,
    }];
  };

  return {
    feed(line: string): HarnessEvent[] {
      const trimmed = line.trim();
      if (!trimmed) return [];

      let ev: any;
      try {
        ev = JSON.parse(trimmed);
      } catch {
        // Fallback when Hermes prints plain text line
        text += (text ? '\n' : '') + trimmed;
        return [{ type: 'text', delta: `${trimmed}\n` }];
      }
      if (!ev || typeof ev !== 'object') return [];
      captureSessionId(ev);

      switch (ev.type) {
        case 'init':
        case 'session':
        case 'session_start':
          return [];

        case 'turn_start':
        case 'step_start':
          iterations++;
          return [];

        case 'text':
        case 'text_delta':
        case 'delta':
        case 'chunk': {
          const delta = typeof ev.delta === 'string' ? ev.delta
            : typeof ev.text === 'string' ? ev.text
            : textFromUnknown(ev.content);
          if (!delta) return [];
          text += delta;
          return [{ type: 'text', delta }];
        }

        case 'content_block_delta': {
          const d = ev.delta ?? {};
          if (d.type === 'thinking_delta' && typeof d.thinking === 'string') {
            return [{ type: 'reasoning', delta: d.thinking }];
          }
          if (typeof d.text === 'string' && d.text) {
            text += d.text;
            return [{ type: 'text', delta: d.text }];
          }
          return [];
        }

        case 'thinking':
        case 'thinking_delta':
        case 'reasoning':
        case 'reasoning_delta': {
          const delta = typeof ev.delta === 'string' ? ev.delta
            : typeof ev.text === 'string' ? ev.text
            : typeof ev.thinking === 'string' ? ev.thinking : '';
          return delta ? [{ type: 'reasoning', delta }] : [];
        }

        case 'assistant':
        case 'assistant_message':
        case 'message': {
          const out: HarnessEvent[] = [];
          const body = textFromUnknown(ev.content ?? ev.message?.content ?? ev.text);
          if (body) {
            text += (text ? '\n' : '') + body;
            out.push({ type: 'text', delta: body });
          }
          out.push(...emitUsage(ev.usage ?? ev.message?.usage));
          return out;
        }

        case 'tool_use':
        case 'tool_call':
        case 'tool_call_start': {
          toolCalls++;
          const raw = String(ev.name ?? ev.tool ?? ev.tool_name ?? 'tool');
          const name = HERMES_TOOL_NAME[raw] ?? raw;
          const args = (ev.input ?? ev.args ?? ev.arguments ?? {}) as Record<string, unknown>;
          const toolId = typeof (ev.id ?? ev.call_id ?? ev.tool_call_id) === 'string'
            ? String(ev.id ?? ev.call_id ?? ev.tool_call_id)
            : undefined;
          const targetPath = targetPathOf(args);
          if (toolId) openTools.set(toolId, { name, targetPath });
          return [{
            type: 'tool_call_start',
            name,
            args,
            toolId,
            targetPath,
          }];
        }

        case 'tool_result':
        case 'tool_call_end': {
          const toolId = typeof (ev.tool_use_id ?? ev.call_id ?? ev.tool_call_id ?? ev.id) === 'string'
            ? String(ev.tool_use_id ?? ev.call_id ?? ev.tool_call_id ?? ev.id)
            : undefined;
          const prev = toolId ? openTools.get(toolId) : undefined;
          if (toolId) openTools.delete(toolId);
          const raw = String(ev.name ?? ev.tool ?? ev.tool_name ?? prev?.name ?? 'tool');
          const name = HERMES_TOOL_NAME[raw] ?? raw;
          const output = textFromUnknown(ev.output ?? ev.content ?? ev.result).slice(-4000);
          const failed = ev.is_error === true || ev.success === false || ev.status === 'error';
          return [{
            type: 'tool_call_end',
            name,
            toolId,
            targetPath: prev?.targetPath,
            success: !failed,
            output,
            error: failed ? (String(ev.error ?? '') || output || 'Tool failed') : undefined,
          }];
        }

        case 'usage':
          return emitUsage(ev.usage ?? ev);

        case 'result':
        case 'final':
        case 'done': {
          const out: HarnessEvent[] = [];
          const finalText = textFromUnknown(ev.result ?? ev.response ?? ev.output ?? ev.text);
          if (!text && finalText) {
            text = finalText;
            out.push({ type: 'text', delta: finalText });
          }
          out.push(...emitUsage(ev.usage));
          if (ev.is_error === true || ev.status === 'error' || ev.error) {
            errorMessage = String(ev.error?.message ?? ev.error ?? 'Hermes run failed');
            out.push({ type: 'error', message: errorMessage });
          } else if (text) {
            out.push({ type: 'text_complete' });
          }
          return out;
        }

        case 'error': {
          const msg = String(ev.message ?? ev.error?.message ?? ev.error ?? 'Hermes error');
          errorMessage = msg;
          return [{ type: 'error', message: msg }];
        }

        default:
          return [];
      }
    },

    getState(): HermesParsedState {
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

function findHermesBinary(explicit?: string): string {
  if (explicit) return explicit;
  if (process.env.HERMES_CLI_BIN) return process.env.HERMES_CLI_BIN;
  const home = homedir();
  const candidates = [
    join(home, '.local', 'bin', 'hermes'),
    join(home, '.hermes', 'bin', 'hermes'),
    '/opt/homebrew/bin/hermes',
    '/usr/local/bin/hermes',
  ];
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  return 'hermes';
}

export class HermesAgentHarness implements AgentHarness {
  readonly id = 'hermes';
  readonly displayName = 'Hermes Agent';
  readonly kind = 'external' as const;
  readonly description = 'External NousResearch Hermes Agent harness over ACP (hermes acp) with stream-json fallback';
  readonly capabilities: HarnessCapabilities;

  private readonly transport: HermesTransportMode;
  private acpUnavailable = false;
  private readonly acp: AcpHarnessTransport;
  private readonly sessionIds = new Map<string, string>();
  private readonly activeProcs = new Map<string, ChildProcess>();

  constructor(private readonly options: HermesHarnessOptions = {}) {
    this.transport = options.transport ?? 'auto';
    this.capabilities = this.transport === 'stream-json'
      ? { ...HERMES_HARNESS_CAPABILITIES, streamingFileEdits: false, toolApprovalCallback: false }
      : { ...HERMES_HARNESS_CAPABILITIES };
    this.acp = new AcpHarnessTransport({
      id: 'hermes',
      resolveBinary: () => this.resolveBinary(),
      acpArgs: ['acp', ...(options.extraArgs ?? [])],
      env: options.env,
    });
  }

  private resolveBinary(): string {
    return findHermesBinary(this.options.binary);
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

  async runTurn(input: HarnessTurnInput): Promise<HarnessTurnResult> {
    if (this.transport === 'stream-json' || (this.transport === 'auto' && this.acpUnavailable)) {
      return this.runStreamJsonTurn(input);
    }

    if (this.transport === 'acp') {
      return this.acp.runTurn(input);
    }

    // transport === 'auto': try `hermes acp`, fall back to `hermes chat -q ... --format stream-json` if ACP is unavailable
    try {
      const res = await this.acp.runTurn(input);
      if (
        res.failed
        && !res.text
        && /unknown command|no such command|unrecognized|invalid choice|acp/i.test(res.errorMessage ?? '')
      ) {
        this.acpUnavailable = true;
        this.acp.disposeSession(input.sessionId);
        return this.runStreamJsonTurn(input);
      }
      return res;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/unknown command|no such command|unrecognized|invalid choice|acp|exited/i.test(msg)) {
        this.acpUnavailable = true;
        this.acp.disposeSession(input.sessionId);
        return this.runStreamJsonTurn(input);
      }
      throw err;
    }
  }

  private async runStreamJsonTurn(input: HarnessTurnInput): Promise<HarnessTurnResult> {
    const binary = this.resolveBinary();
    const args: string[] = ['chat', '-q', input.prompt, '--format', 'stream-json'];
    const existingSession = this.sessionIds.get(input.sessionId);
    if (existingSession) args.push('--resume', existingSession);
    if (input.modelName) args.push('--model', input.modelName);
    if (input.metadata?.permission === 'full' || input.metadata?.permission === 'auto') {
      args.push('--yolo');
    }
    if (this.options.extraArgs?.length) args.push(...this.options.extraArgs);

    const parser = createHermesStreamJsonParser();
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
      ? (st.errorMessage || stderrBuf.trim() || `Hermes exited with code ${exitCode}`)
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
