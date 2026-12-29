/**
 * chat() 里「这一轮交给可替换 AgentHarness / 外部引擎」的统一调度与桥接控制面。
 *
 * 所有非内置 Harness（Pi / OpenCode / Hermes / Codex / Claude Code / Kimi / Grok / 自定义）
 * 统一从这里进出：
 *   - 阶段跟踪（启动 Pi / 启动 OpenCode / 启动 Hermes / 启动 Codex …）
 *   - 工具审批回调转发（复用 Mevrel 原生审批卡）
 *   - 控制面转发：injectMessage / steer / removePending / compact / clear / abort
 *   - 统一落库到 SessionContext（标记 harness id）
 *   - 合成兜底 run_result 事件
 *   - 向 RuntimeBridge 暴露 listHarnesses / detectHarnesses / getDefaultHarness / setDefaultHarness /
 *     getSessionHarness / setSessionHarness / listHarnessModels
 */
import {
  BUILTIN_HARNESS_ID,
  wrapChatEngineAsHarness,
  type AgentHarness,
  type HarnessAvailability,
  type HarnessDescriptor,
  type HarnessInjectWhen,
  type HarnessModelInfo,
  type HarnessTurnInput,
  type LegacyChatEngine,
} from '@mevrel/harness';
import {
  bindSessionHarness,
  detectRegisteredHarnesses,
  getDefaultHarnessId,
  getSessionHarnessId,
  listHarnessModels,
  listRegisteredHarnesses,
  resolveActiveHarness,
  setDefaultHarnessId,
  type ChatEngine,
  type ChatEngineTurn,
} from '../../runtime/chatEngines.js';
import { SessionContext } from '@mevrel/platform/platform/sessionContext.js';
import { clearTurnPhase, setTurnPhase } from '../../runtime/turnPhase.js';

const OUTPUT_EVENTS = new Set(['text', 'reasoning', 'tool_call_start', 'edit_file_stream']);
const HARNESS_LABEL: Record<string, string> = {
  pi: '启动 Pi',
  opencode: '启动 OpenCode',
  hermes: '启动 Hermes',
  codex: '启动 Codex',
  claude_code: '启动 Claude Code',
  kimi: '启动 Kimi',
  grok: '启动 Grok',
};

export interface RunHarnessTurnOptions {
  harness: AgentHarness;
  sessionId: string;
  prompt: string;
  workspacePath?: string;
  workspaceRoots?: string[];
  modelName?: string;
  providerId?: string;
  effortLevel?: string;
  agentMode?: string;
  chatMode?: boolean;
  metadata?: Record<string, unknown>;
  signal: AbortSignal;
  publishRawEvent: (event: any) => void;
  requestApproval?: HarnessTurnInput['requestApproval'];
}

export async function runHarnessTurn(opts: RunHarnessTurnOptions): Promise<void> {
  const { harness, sessionId, prompt, signal, publishRawEvent } = opts;
  const startedAt = Date.now();
  let toolCalls = 0;
  const label = HARNESS_LABEL[harness.id] ?? `启动 ${harness.displayName || harness.id}`;
  setTurnPhase(sessionId, 'preparing', label);
  let moving = false;
  const emit = (ev: any) => {
    if (ev?.type === 'tool_call_start') toolCalls++;
    if (!moving && OUTPUT_EVENTS.has(ev?.type)) {
      moving = true;
      setTurnPhase(sessionId, 'model');
    }
    publishRawEvent(ev);
  };

  let res;
  try {
    const requestApproval: HarnessTurnInput['requestApproval'] = opts.requestApproval
      ? async (req) => {
        try {
          return await opts.requestApproval!(req);
        } finally {
          if (moving) setTurnPhase(sessionId, 'model');
        }
      }
      : undefined;

    res = await harness.runTurn({
      sessionId,
      prompt,
      cwd: opts.workspacePath,
      workspaceRoots: opts.workspaceRoots,
      modelName: opts.modelName,
      providerId: opts.providerId,
      effortLevel: opts.effortLevel,
      agentMode: opts.agentMode,
      chatMode: opts.chatMode,
      metadata: opts.metadata,
      signal,
      emit,
      requestApproval,
    });
  } catch (err: any) {
    res = {
      text: '',
      failed: !signal.aborted,
      interrupted: signal.aborted,
      errorMessage: String(err?.message ?? err),
    };
  } finally {
    clearTurnPhase(sessionId);
  }

  if (res.handledResultEmission) return;

  if (res.failed && res.errorMessage) {
    emit({ type: 'error', message: res.errorMessage });
  }
  if (res.text) {
    try {
      SessionContext.get(sessionId).appendMessage('assistant', res.text, `harness-${startedAt}`, Date.now(), {
        role: 'assistant',
        content: res.text,
        engine: harness.id,
        harness: harness.id,
      } as any);
    } catch {
      /* 落库失败不影响本轮显示 */
    }
  }
  emit({
    type: 'run_result',
    output: res.text,
    currentTurnText: res.text,
    totalTokens: res.totalTokens ?? 0,
    iterations: res.iterations ?? 1,
    toolCalls: res.toolCalls ?? toolCalls,
    durationMs: Date.now() - startedAt,
    failed: !!res.failed,
    interrupted: !!res.interrupted || signal.aborted,
    ...(signal.aborted ? { interruptReason: 'user' } : {}),
    sourceLabel: harness.id,
  });
}

/** 向后兼容入口：接受遗留 ChatEngine */
export async function runChatEngineTurn(opts: {
  engine: ChatEngine;
  sessionId: string;
  prompt: string;
  workspacePath?: string;
  metadata?: Record<string, unknown>;
  signal: AbortSignal;
  publishRawEvent: (event: any) => void;
  requestApproval?: ChatEngineTurn['requestApproval'];
}): Promise<void> {
  return runHarnessTurn({
    harness: wrapChatEngineAsHarness(opts.engine as LegacyChatEngine),
    sessionId: opts.sessionId,
    prompt: opts.prompt,
    workspacePath: opts.workspacePath,
    metadata: opts.metadata,
    signal: opts.signal,
    publishRawEvent: opts.publishRawEvent,
    requestApproval: opts.requestApproval,
  });
}

/** 仅供 server/main.ts 挂载到 RuntimeBridge 的薄控制面处理器 */
export function createHarnessBridgeHandlers(): {
  listHarnesses: () => HarnessDescriptor[];
  detectHarnesses: () => Promise<Array<HarnessDescriptor & { availability: HarnessAvailability }>>;
  getDefaultHarness: () => string;
  setDefaultHarness: (harnessId: string | null) => void;
  getSessionHarness: (sessionId: string) => string;
  setSessionHarness: (sessionId: string, harnessId: string | null) => void;
  listHarnessModels: (harnessId: string, cwd?: string) => Promise<HarnessModelInfo[]>;
} {
  return {
    listHarnesses: () => listRegisteredHarnesses(),
    detectHarnesses: () => detectRegisteredHarnesses(),
    getDefaultHarness: () => getDefaultHarnessId(),
    setDefaultHarness: (harnessId: string | null) => {
      setDefaultHarnessId(harnessId);
    },
    getSessionHarness: (sessionId: string) => getSessionHarnessId(sessionId),
    setSessionHarness: (sessionId: string, harnessId: string | null) => {
      bindSessionHarness(sessionId, harnessId);
    },
    listHarnessModels: (harnessId: string, cwd?: string) => listHarnessModels(harnessId, cwd),
  };
}

function externalHarnessFor(sessionId: string): AgentHarness | null {
  const h = resolveActiveHarness(sessionId, undefined);
  return h && h.id !== BUILTIN_HARNESS_ID ? h : null;
}

export function dispatchExternalHarnessInject(
  sessionId: string,
  message: string,
  images?: Array<{ data: string; mediaType?: string }>,
  when?: HarnessInjectWhen,
  attachments?: Array<{ type: 'image' | 'url' | 'file'; data: string; name?: string; path?: string; mediaType?: string }>,
): number | null {
  const h = externalHarnessFor(sessionId);
  if (!h?.injectMessage) return null;
  return h.injectMessage(sessionId, { message, images, when, attachments });
}

export function dispatchExternalHarnessSteer(sessionId: string): boolean | null {
  const h = externalHarnessFor(sessionId);
  if (!h?.steer) return null;
  return h.steer(sessionId);
}

export function dispatchExternalHarnessRemovePending(sessionId: string, text?: string): string | null | undefined {
  const h = externalHarnessFor(sessionId);
  if (!h?.removeLastPendingMessage) return undefined;
  return h.removeLastPendingMessage(sessionId, text);
}

export async function dispatchExternalHarnessCompact(sessionId: string, modelOverride?: string): Promise<boolean> {
  const h = externalHarnessFor(sessionId);
  if (!h?.compact) return false;
  await h.compact(sessionId, { modelOverride });
  return true;
}

export function notifyExternalHarnessSessionCleared(sessionId: string, archiveMemory: boolean): void {
  const h = externalHarnessFor(sessionId);
  if (h) {
    try { void h.clear?.(sessionId, { archiveMemory }); } catch { /* ignore */ }
  }
}

export function notifyExternalHarnessAbort(sessionId: string): void {
  const h = externalHarnessFor(sessionId);
  if (h) {
    try { void h.abort?.(sessionId, 'user'); } catch { /* ignore */ }
  }
}
