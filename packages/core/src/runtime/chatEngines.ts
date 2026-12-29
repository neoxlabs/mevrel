import {
  BUILTIN_HARNESS_ID,
  HermesAgentHarness,
  OpenCodeAgentHarness,
  PiAgentHarness,
  defaultHarnessRegistry,
  wrapChatEngineAsHarness,
  type AgentHarness,
  type HarnessAvailability,
  type HarnessDescriptor,
  type HarnessEvent,
  type HarnessModelInfo,
  type LegacyChatEngine,
} from '@mevrel/harness';
import type { AgentRuntimeEvent } from './runtimeTypes.js';

export {
  BUILTIN_HARNESS_ID,
  HermesAgentHarness,
  OpenCodeAgentHarness,
  PiAgentHarness,
  defaultHarnessRegistry,
  type AgentHarness,
  type HarnessAvailability,
  type HarnessDescriptor,
  type HarnessModelInfo,
};

export interface ChatEngineTurn {
  sessionId: string;
  prompt: string;
  cwd?: string;
  signal: AbortSignal;
  emit: (event: AgentRuntimeEvent | Record<string, unknown>) => void;
  metadata?: Record<string, unknown>;
  requestApproval?: (req: {
    toolName: string;
    args?: Record<string, unknown>;
    reason?: string;
    category?: 'read' | 'write' | 'execute' | 'network';
  }) => Promise<{ approved: boolean; remember?: boolean }>;
}

export interface ChatEngineResult {
  text: string;
  failed?: boolean;
  interrupted?: boolean;
  errorMessage?: string;
  totalTokens?: number;
  toolCalls?: number;
}

export interface ChatEngine {
  id: string;
  runTurn(turn: ChatEngineTurn): Promise<ChatEngineResult>;
}

export type ChatEngineResolver = (sessionId: string, request: unknown) => ChatEngine | null;

let defaultExternalAdaptersInstalled = false;

/** 幂等注册内置可选外部 Harness（Pi / OpenCode / Hermes）；默认路由仍为 'mevrel'，只有显式选择时才激活 */
export function ensureDefaultExternalHarnessesRegistered(): void {
  if (defaultExternalAdaptersInstalled) return;
  defaultExternalAdaptersInstalled = true;
  if (!defaultHarnessRegistry.has('pi')) {
    defaultHarnessRegistry.register(new PiAgentHarness());
  }
  if (!defaultHarnessRegistry.has('opencode')) {
    defaultHarnessRegistry.register(new OpenCodeAgentHarness());
  }
  if (!defaultHarnessRegistry.has('hermes')) {
    defaultHarnessRegistry.register(new HermesAgentHarness());
  }
}

export function registerAgentHarness(harness: AgentHarness): () => void {
  return defaultHarnessRegistry.register(harness);
}

export function bindSessionHarness(sessionId: string, harnessId: string | null): void {
  ensureDefaultExternalHarnessesRegistered();
  defaultHarnessRegistry.bindSession(sessionId, harnessId);
}

export function getSessionHarnessId(sessionId: string): string {
  return defaultHarnessRegistry.getSessionBinding(sessionId) ?? defaultHarnessRegistry.getDefaultHarnessId();
}

export function setDefaultHarnessId(harnessId: string | null): void {
  ensureDefaultExternalHarnessesRegistered();
  defaultHarnessRegistry.setDefaultHarness(harnessId);
}

export function getDefaultHarnessId(): string {
  ensureDefaultExternalHarnessesRegistered();
  return defaultHarnessRegistry.getDefaultHarnessId();
}

export function listRegisteredHarnesses(): HarnessDescriptor[] {
  ensureDefaultExternalHarnessesRegistered();
  return defaultHarnessRegistry.list();
}

export function detectRegisteredHarnesses(): Promise<Array<HarnessDescriptor & { availability: HarnessAvailability }>> {
  ensureDefaultExternalHarnessesRegistered();
  return defaultHarnessRegistry.detectAll();
}

export async function listHarnessModels(harnessId: string, cwd?: string): Promise<HarnessModelInfo[]> {
  ensureDefaultExternalHarnessesRegistered();
  const h = defaultHarnessRegistry.get(harnessId);
  if (!h?.listModels) return [];
  try {
    return await h.listModels({ cwd });
  } catch {
    return [];
  }
}

/** 解析本轮实际生效的 AgentHarness（返回 null 或 id==='mevrel' 时走自研内置引擎） */
export function resolveActiveHarness(sessionId: string, request: unknown): AgentHarness | null {
  ensureDefaultExternalHarnessesRegistered();
  return defaultHarnessRegistry.resolve(sessionId, request);
}

/* ── 向后兼容：遗留 ChatEngineResolver 桥接到统一 HarnessRegistry ── */

const legacyDisposers = new Map<ChatEngineResolver, () => void>();

export function registerChatEngineResolver(r: ChatEngineResolver): () => void {
  const dispose = defaultHarnessRegistry.registerResolver((sessionId, request) => {
    const engine = r(sessionId, request);
    if (!engine) return null;
    return wrapChatEngineAsHarness(engine as LegacyChatEngine);
  });
  legacyDisposers.set(r, dispose);
  return () => {
    dispose();
    legacyDisposers.delete(r);
  };
}

export function resolveChatEngine(sessionId: string, request: unknown): ChatEngine | null {
  const h = resolveActiveHarness(sessionId, request);
  if (!h || h.id === BUILTIN_HARNESS_ID) return null;
  return {
    id: h.id,
    async runTurn(turn: ChatEngineTurn): Promise<ChatEngineResult> {
      const res = await h.runTurn({
        sessionId: turn.sessionId,
        prompt: turn.prompt,
        cwd: turn.cwd,
        signal: turn.signal,
        emit: (ev: HarnessEvent) => turn.emit(ev),
        metadata: turn.metadata,
        requestApproval: turn.requestApproval,
      });
      return {
        text: res.text,
        failed: res.failed,
        interrupted: res.interrupted,
        errorMessage: res.errorMessage,
        totalTokens: res.totalTokens,
        toolCalls: res.toolCalls,
      };
    },
  };
}

/** 测试用 */
export function __resetChatEnginesForTest(): void {
  for (const d of legacyDisposers.values()) d();
  legacyDisposers.clear();
  defaultHarnessRegistry.reset();
  defaultExternalAdaptersInstalled = false;
}
