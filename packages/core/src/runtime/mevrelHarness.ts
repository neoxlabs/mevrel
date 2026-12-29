/**
 * MevrelBuiltinHarness — 将自研 Mevrel Agent 引擎包装为标准 AgentHarness
 *
 * 与 PiAgentHarness / OpenCodeAgentHarness / @mevrel/orch 并列注册在 defaultHarnessRegistry 中，
 * 成为 id='mevrel' 的默认内置 Harness，支持全套控制平面能力（next-step 插话 / steer /
 * pause-resume / 审批卡 / ask_user / 压缩 / 记忆清空 / 宿主 Provider 路由）。
 */
import {
  BUILTIN_HARNESS_ID,
  type AgentHarness,
  type HarnessCapabilities,
  type HarnessInjectedMessage,
  type HarnessTurnInput,
  type HarnessTurnResult,
} from '@mevrel/harness';
import type { AgenticRuntime } from './agenticRuntime.js';

export const MEVREL_HARNESS_CAPABILITIES: HarnessCapabilities = {
  streamingText: true,
  streamingReasoning: true,
  streamingFileEdits: true,
  midTurnInject: 'next-step',
  steer: true,
  pauseResume: true,
  toolApprovalCallback: true,
  askUserCallback: true,
  compaction: true,
  memoryReset: true,
  sessionResume: true,
  hostTools: true,
  providerRouting: 'host',
};

export interface MevrelBuiltinHarnessDeps {
  getSingleRuntime: () => AgenticRuntime | null;
  executeTurn?: (input: HarnessTurnInput) => Promise<HarnessTurnResult>;
  onAbort?: (sessionId: string) => void;
  onCompact?: (sessionId: string, opts?: { modelOverride?: string }) => Promise<void>;
  onClear?: (sessionId: string, opts?: { archiveMemory?: boolean }) => void;
}

export function createMevrelBuiltinHarness(deps: MevrelBuiltinHarnessDeps): AgentHarness {
  return {
    id: BUILTIN_HARNESS_ID,
    displayName: 'Mevrel Built-in',
    kind: 'builtin',
    description: 'Self-developed Mevrel multi-provider agent runtime with full host tool & checkpoint integration',
    capabilities: { ...MEVREL_HARNESS_CAPABILITIES },

    async detect() {
      return { available: true };
    },

    async runTurn(input: HarnessTurnInput): Promise<HarnessTurnResult> {
      if (deps.executeTurn) {
        return deps.executeTurn(input);
      }
      return {
        text: '',
        handledResultEmission: true,
      };
    },

    abort(sessionId: string): void {
      deps.onAbort?.(sessionId);
    },

    injectMessage(sessionId: string, msg: HarnessInjectedMessage): number {
      const rt = deps.getSingleRuntime();
      return rt?.injectMessageToSession(
        sessionId,
        msg.message,
        msg.images as any,
        msg.when,
        msg.attachments as any,
      ) ?? 0;
    },

    steer(sessionId: string): boolean {
      return deps.getSingleRuntime()?.steerSession(sessionId) ?? false;
    },

    removeLastPendingMessage(sessionId: string, text?: string): string | null {
      return deps.getSingleRuntime()?.removeLastPendingFromSession(sessionId, text) ?? null;
    },

    async compact(sessionId: string, opts?: { modelOverride?: string }): Promise<void> {
      if (deps.onCompact) {
        await deps.onCompact(sessionId, opts);
      }
    },

    clear(sessionId: string, opts?: { archiveMemory?: boolean }): void {
      deps.onClear?.(sessionId, opts);
    },
  };
}
