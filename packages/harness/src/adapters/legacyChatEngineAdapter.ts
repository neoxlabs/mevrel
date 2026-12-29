/**
 * Legacy ChatEngine → AgentHarness 零破坏兼容桥
 *
 * 允许 @mevrel/orch 等存量外部引擎（Codex / Claude Code / Kimi / Grok / OpenCode ACP）
 * 直接融入统一的 AgentHarness 注册中心，无需一次性重写全部外部引擎。
 */
import type {
  AgentHarness,
  HarnessApprovalCategory,
  HarnessCapabilities,
  HarnessEvent,
  HarnessTurnInput,
  HarnessTurnResult,
} from '../contract.js';

export interface LegacyChatEngineTurn {
  sessionId: string;
  prompt: string;
  cwd?: string;
  signal: AbortSignal;
  emit: (event: Record<string, unknown>) => void;
  metadata?: Record<string, unknown>;
  requestApproval?: (req: {
    toolName: string;
    args?: Record<string, unknown>;
    reason?: string;
    category?: HarnessApprovalCategory;
  }) => Promise<{ approved: boolean; remember?: boolean }>;
}

export interface LegacyChatEngineResult {
  text: string;
  failed?: boolean;
  interrupted?: boolean;
  errorMessage?: string;
  totalTokens?: number;
  toolCalls?: number;
}

export interface LegacyChatEngine {
  id: string;
  runTurn(turn: LegacyChatEngineTurn): Promise<LegacyChatEngineResult>;
  dispose?(): void;
}

const LEGACY_CAPABILITIES: HarnessCapabilities = {
  streamingText: true,
  streamingReasoning: true,
  streamingFileEdits: true,
  midTurnInject: 'none',
  steer: false,
  pauseResume: false,
  toolApprovalCallback: true,
  askUserCallback: false,
  compaction: false,
  memoryReset: false,
  sessionResume: true,
  hostTools: false,
  providerRouting: 'harness',
};

export function wrapChatEngineAsHarness(engine: LegacyChatEngine): AgentHarness {
  return {
    id: engine.id,
    displayName: engine.id,
    kind: 'external',
    capabilities: { ...LEGACY_CAPABILITIES },
    async runTurn(input: HarnessTurnInput): Promise<HarnessTurnResult> {
      const res = await engine.runTurn({
        sessionId: input.sessionId,
        prompt: input.prompt,
        cwd: input.cwd,
        signal: input.signal,
        emit: (ev) => input.emit(ev as HarnessEvent),
        metadata: input.metadata,
        requestApproval: input.requestApproval
          ? async (req) => {
            const decision = await input.requestApproval!(req);
            return { approved: decision.approved, remember: decision.remember };
          }
          : undefined,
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
    dispose(): void {
      engine.dispose?.();
    },
  };
}
