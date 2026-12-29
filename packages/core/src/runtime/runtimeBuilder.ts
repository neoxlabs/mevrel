import type { AgentConfig, Instructions, LLMProvider, StructuredOutputDefinition, Tool } from '@mevrel/kernel/types/index.js';
import { getPauseController, toPauseGate } from './pauseController.js';
import { getSmartReadDynamicPrompt } from '../tools/smart-read/index.js';
import { skillRegistry } from '../skills/index.js';
import { writeStallFile } from '@mevrel/kernel/utils/stallGuard.js';
import { resolveChannel } from '@mevrel/kernel/models/providerCapabilities.js';
import {
  isTargetActive,
  getTargetSystemPromptSection,
  setActiveTargetSession,
  rehydrateTargetFromDb,
  getTargetContinuationPrompt,
} from '../tools/targetModeTools.js';
/* 团队规划有自己的状态机 (teamPlanStore) —— 不再借 Target 的标记。
 * 三道续跑闸各加一条 team 分支: 规划没走完就别让这一轮结束, 走完就立刻收口交回用户。 */
import { isTeamPlanActive, isTeamPlanReady, teamStageDirective } from './team/teamPlanStore.js';
import { getTeamPlanPromptSection } from './team/teamPlanPrompt.js';
import { wrapSessionScopedToolsInPlace } from './sessionScopedTools.js';
import { wrapAskGateToolsInPlace } from './askGateTools.js';
import { appendDiagLog } from './agent/diagLogFile.js';
import { getModelOrchestrationPromptSection } from './modelOrchestrationPrompt.js';
import { getBudgetPromptSection } from './budget/sessionBudget.js';
import { getGitCoAuthorPromptSection } from './gitCoAuthor.js';
import { getFileLayoutPromptSection } from './prompts/fileLayoutSection.js';
import { getActionFramePrompt, getUnfinishedPlanSteps } from '../tools/updatePlan.js';
import type { CompatProfile } from '@mevrel/kernel/types/compat.js';
import type { ProviderConfigEntry, ProviderModelConfig } from '@mevrel/platform/utils/config.js';
import type { ToolInputGuardrail, ToolOutputGuardrail } from '@mevrel/kernel/types/guardrails.js';
import type { MemoryPressureMonitor } from '@mevrel/kernel/compat/memoryPressure.js';
import type { PermissionManager } from '@mevrel/kernel/core/permissions/index.js';
import type { ResolvedModelProfile } from '@mevrel/kernel/profiles/index.js';
import { resolveBuiltinModelProfile } from '@mevrel/kernel/profiles/index.js';
import { currentSessionWorkspaceRoot } from '@mevrel/kernel';
import { StreamedRunner, setMidRunCheck, type ExitContext, type LoopContinuationDecision } from '@mevrel/kernel/core/runner.js';
import { createResumePointRecorder } from '@mevrel/kernel/core/resumePoint.js';
import { DRIFT_MAX_NUDGES_PER_RUN, driftReminder, isDrifting, judgeOnTrack } from './jev/jevDriftCheck.js';
import { DEFAULT_TOOL_INPUT_GUARDRAILS, DEFAULT_TOOL_OUTPUT_GUARDRAILS } from '@mevrel/kernel/core/defaultGuardrails.js';
import { workspaceHooks } from '../core/userHooks.js';
import { ShortTermMemory } from '@mevrel/kernel/memory/shortterm.js';
import { DefaultSessionManager } from '../memory/index.js';
import type { Session as PersistedSession } from '@mevrel/kernel/types/session.js';
import type { SessionSyncManager } from '../memory/session-sync.js';
import { ProviderFactory } from '../models/factory.js';
import { loadConfig } from '@mevrel/platform/utils/config.js';
import { hasRunningSubAgents } from './agent/backgroundAgent.js';
import { teamTerritoryGuardrail } from './team/teamTerritoryGuardrail.js';
import { OpenAIProvider } from '@mevrel/kernel/models/openai.js';
import { AnthropicProvider } from '@mevrel/kernel/models/anthropic.js';
import { DoubaoProvider } from '@mevrel/kernel/models/doubao.js';
import { GeminiProvider } from '@mevrel/kernel/models/gemini.js';
import { AgentRuntimeHost } from './agentRuntimeHost.js';
import { cliLogger } from '@mevrel/kernel/platform/cliLogger.js';
import { readJevSettings } from './jev/jevClient.js';
import { judgeExternalContentInjection } from './jev/jevInjectionScan.js';
import {
  UNFINISHED_MAX_NUDGES_PER_RUN,
  isUnfinished,
  judgeUnfinished,
  shouldAskUnfinished,
  unfinishedNudge,
} from './jev/jevTurnCompletion.js';
import type { SideAgentAdapter } from './sideAgentAdapter.js';

export interface ProviderControls {
  openai?: OpenAIProvider;
  anthropic?: AnthropicProvider;
  doubao?: DoubaoProvider;
  gemini?: GeminiProvider;
  setThinkingMode?: (mode: 'enabled' | 'disabled' | 'auto') => void;
}

export interface ProviderBuildOptions {
  provider: ProviderConfigEntry;
  model: string;
  sessionId?: string;
  profileId?: string;
  runtimeMode?: 'agentic' | 'default';
  /** P1-1: HMAC 签名 hook — 走 Neox cloud gateway 时必填; 直连第三方 provider 不传.
   *  callee 是 electron main 进程, 内部用 neox-native module 算 hmac, root secret 不进 JS heap. */
  hmacSigner?: (path: string, bodyHexHash: string) => Promise<{ ts: string; nonce: string; sig: string; version: string }>;
}

export interface ProviderBuildResult {
  llmProvider: LLMProvider;
  controls: ProviderControls;
  modelProfile: ResolvedModelProfile;
}

export interface RunnerBuildOptions {
  llmProvider: LLMProvider;
  model: string;
  tools: Tool[];
  /** 模型点名一个 deferred 工具时当场解锁 (接 ToolTreeEngine.promote)。
   *  见 kernel runner 的 resolveDeferredTool —— 「工具存在就该能调」。 */
  resolveDeferredTool?: (name: string) => boolean;
  memory: ShortTermMemory;
  config: AgentConfig;
  agentName: string;
  agentDescription: string;
  instructions: Instructions;
  contextInjection?: Instructions;
  plannerMode?: boolean;
  structuredOutput?: StructuredOutputDefinition;
  providerName?: string;
  contextWindow?: number;
  tailTokenBudget?: number;
  maxInputTokensOverride?: number;
  toolInputGuardrails?: ToolInputGuardrail[];
  toolOutputGuardrails?: ToolOutputGuardrail[];
  compressionMode?: 'sync' | 'async';
  compressionThreshold?: number;
  autoCompressEnabled?: boolean;
  workspacePath?: string;
  workspaceRoots?: string[];
  permissionManager?: PermissionManager;
  disableSystemPrompt?: boolean;
  /** Fine-Grained Tool Streaming */
  enableFGTS?: boolean;
  modelProfile?: ResolvedModelProfile;
  providerModelNames?: string[];
  /** per-session approval mode: runner 透传到 RunContext.sessionId,
   *  让 executionPolicyOrchestrator 用 sessionId 作 scopeKey 查 per-session 模式. */
  sessionId?: string;
}

export interface RuntimeHostBuildOptions {
  runner: StreamedRunner;
  memory: ShortTermMemory;
  sessionManager?: DefaultSessionManager;
  runtimeSessionId?: string;
  agentName?: string;
  agentDescription?: string;
  configuredToolCount?: number;
  /** Tool names registered for this runtime, used to suppress hallucinated tool_call UI events. */
  registeredToolNames?: Set<string>;
  sessionEnabled?: boolean;
  session?: PersistedSession;
  sessionSync?: SessionSyncManager;
  workDir: string;
  model: string;
  memoryPressure?: MemoryPressureMonitor;
  compatProfile?: CompatProfile | null;
  systemPrompt?: string;
  setSandboxMode?: (enabled: boolean) => void;
  llmProvider?: LLMProvider;
  sideAgentAdapter?: SideAgentAdapter;
}

const DOUBAO_BASE_URL_HINT = 'ark.cn-beijing.volces.com';

function isClaudeThinkingModel(model: string): boolean {
  return model.includes('opus-4-6') || model.includes('opus-4.6') || model.includes('opus-4-5') || model.includes('opus-4.5') || model.endsWith('-thinking');
}

function isDoubaoSeedModel(model: string): boolean {
  return model.includes('doubao-seed');
}

function isDoubaoBaseUrl(baseUrl?: string): boolean {
  return !!baseUrl && baseUrl.includes(DOUBAO_BASE_URL_HINT);
}

function extractOpenAIProvider(adapter: any): OpenAIProvider | undefined {
  const provider = adapter?.getProvider?.();
  return provider instanceof OpenAIProvider ? provider : undefined;
}

function extractAnthropicProvider(adapter: any): AnthropicProvider | undefined {
  const provider = adapter?.getProvider?.();
  return provider instanceof AnthropicProvider ? provider : undefined;
}

function extractGeminiProvider(adapter: any): GeminiProvider | undefined {
  const provider = adapter?.getProvider?.();
  return provider instanceof GeminiProvider ? provider : undefined;
}

function buildProviderControls(options: {
  model: string;
  baseUrl?: string;
  openaiProvider?: OpenAIProvider;
  anthropicProvider?: AnthropicProvider;
  doubaoProvider?: DoubaoProvider;
  geminiProvider?: GeminiProvider;
}): ProviderControls {
  const { model, baseUrl, openaiProvider, anthropicProvider, doubaoProvider, geminiProvider } = options;
  const controls: ProviderControls = {
    openai: openaiProvider,
    anthropic: anthropicProvider,
    doubao: doubaoProvider,
    gemini: geminiProvider,
  };

  const isOpenAIDoubao = !!openaiProvider && isDoubaoBaseUrl(baseUrl) && isDoubaoSeedModel(model);
  const supportsThinking = !!anthropicProvider || !!doubaoProvider || isOpenAIDoubao;

  if (supportsThinking) {
    controls.setThinkingMode = (mode) => {
      if (doubaoProvider) {
        doubaoProvider.setThinking({ type: mode });
      }
      if (isOpenAIDoubao && openaiProvider) {
        openaiProvider.setDoubaoThinking({ type: mode });
      }
      if (anthropicProvider) {
        const claudeMode = mode === 'auto' ? 'enabled' : mode;
        anthropicProvider.setThinking({ type: claudeMode });
      }
    };
  }

  return controls;
}

export function buildProvider(options: ProviderBuildOptions): ProviderBuildResult {
  const { provider: rawProvider, model, sessionId, profileId, runtimeMode, hmacSigner } = options;
  const channel = resolveChannel(rawProvider, { model, modality: 'chat' });
  const provider: ProviderConfigEntry = {
    ...rawProvider,
    protocol: channel.protocol,
    apiKey: channel.apiKey ?? rawProvider.apiKey,
    baseUrl: channel.baseUrl ?? rawProvider.baseUrl,
    urlSuffix: channel.urlSuffix ?? rawProvider.urlSuffix,
  };
  const protocol = provider.protocol;
  const modelConfig = provider.models?.find(entry => entry.name === model) as ProviderModelConfig | undefined;
  const baseUrl = provider.baseUrl || undefined;
  cliLogger.info('NEOX_DIAG', 'build-provider', {
    protocol,
    model,
    baseUrl,
    apiKeyPrefix: typeof provider.apiKey === 'string' ? provider.apiKey.slice(0, 12) + '...' : '(empty)',
    runtimeMode,
    providerName: provider.name,
    providerId: provider.id,
  });
  const modelProfile = resolveBuiltinModelProfile({
    protocol,
    model,
    baseUrl,
    explicitProfileId: profileId,
  });

  appendDiagLog('MODEL_PROFILE_RESOLVED', {
    model,
    profileId: modelProfile.id,
    sources: modelProfile.sourceProfileIds,
    reasoningEffort: modelProfile.reasoning?.effort ?? null,
    loopStrategy: modelProfile.loop?.strategy ?? null,
    areMaxLevel: modelProfile.are?.maxLevel ?? null,
    textOnlyGrace: modelProfile.completion?.textOnlyCompletionGrace ?? null,
  });
  cliLogger.info('MODEL_PROFILE', 'Resolved model profile', {
    protocol,
    model,
    profileId: modelProfile.id,
    profileSources: modelProfile.sourceProfileIds,
    promptStyle: modelProfile.prompt?.style,
    promptSource: modelProfile.prompt?.fullInstructions ? 'profile_full_instructions' : 'style_default',
    forceResponsesAPI: modelProfile.transport?.openai?.forceResponsesAPI ?? false,
    parallelToolCalls: modelProfile.transport?.openai?.parallelToolCalls ?? true,
    strictSSEDone: modelProfile.transport?.openai?.strictSSEDone ?? false,
  });

  let llmProvider: LLMProvider;
  let openaiProvider: OpenAIProvider | undefined;
  let anthropicProvider: AnthropicProvider | undefined;
  let doubaoProvider: DoubaoProvider | undefined;
  let geminiProvider: GeminiProvider | undefined;

  const uiLanguage = (() => {
    try { return (loadConfig() as any).language === 'en' ? 'en' : 'zh'; } catch { return 'zh'; }
  })() as 'zh' | 'en';

  if (protocol === 'openai' || protocol === 'openai-responses' || protocol === 'kimi' || protocol === 'glm' || protocol === 'deepseek' || protocol === 'qwen' || protocol === 'minimax' || protocol === 'grok' || protocol === 'hunyuan' || protocol === 'openrouter' || protocol === 'mistral' || protocol === 'groq' || protocol === 'together') {
    const adapterConfig = {
      ...provider,
      defaultModel: model,
      lastSelectedModel: model,
      apiEndpoint: provider.urlSuffix,
      sessionId,
      runtimeMode,
      modelConfig,
      modelProfile,
      hmacSigner,
      language: uiLanguage,
      doubaoThinking: isDoubaoBaseUrl(baseUrl) && isDoubaoSeedModel(model) ? { type: 'enabled' as const } : undefined,
    };
    const adapter = ProviderFactory.createAdapter(protocol, adapterConfig as ProviderConfigEntry);
    llmProvider = adapter;
    openaiProvider = extractOpenAIProvider(adapter);
    if (openaiProvider && isDoubaoBaseUrl(baseUrl) && isDoubaoSeedModel(model)) {
      openaiProvider.setDoubaoThinking({ type: 'enabled' });
    }
  } else if (protocol === 'anthropic' || protocol === 'glm-claude' || protocol === 'kimi-claude') {
    const adapterConfig = {
      ...provider,
      defaultModel: model,
      lastSelectedModel: model,
      /* 会话 id 发上游 (session_id 头) —— opencode 不带就 400, 见 kernel anthropicSessionHeaders.ts */
      sessionId,
    };
    const adapter = ProviderFactory.createAdapter(protocol, adapterConfig as ProviderConfigEntry);
    llmProvider = adapter;
    anthropicProvider = extractAnthropicProvider(adapter);
    if (anthropicProvider && isClaudeThinkingModel(model)) {
      anthropicProvider.setThinking({ type: 'enabled' });
    }
  } else if (protocol === 'anthropic-openai') {
    const apiEndpoint = provider.urlSuffix || '/v1/messages';
    const openaiConfig = {
      apiKey: provider.apiKey,
      baseUrl,
      defaultModel: model,
      apiEndpoint,
      streamFormat: 'anthropic' as const,
      sessionId,
      runtimeMode,
      retry: provider.retry,
      modelConfig,
      modelProfile,
      hmacSigner,
      language: uiLanguage,
    };
    openaiProvider = new OpenAIProvider(openaiConfig);
    llmProvider = openaiProvider;
  } else if (protocol === 'doubao') {
    doubaoProvider = new DoubaoProvider({
      apiKey: provider.apiKey,
      baseUrl,
      defaultModel: model,
      thinking: { type: 'enabled' },
      retry: provider.retry,
    });
    llmProvider = doubaoProvider;
  } else if (protocol === 'gemini') {
    const adapterConfig = {
      ...provider,
      defaultModel: model,
      lastSelectedModel: model,
    };
    const adapter = ProviderFactory.createAdapter(protocol, adapterConfig as ProviderConfigEntry);
    llmProvider = adapter;
    geminiProvider = extractGeminiProvider(adapter);
  } else {
    throw new Error(`Unsupported provider protocol: ${protocol}`);
  }

  const controls = buildProviderControls({
    model,
    baseUrl,
    openaiProvider,
    anthropicProvider,
    doubaoProvider,
    geminiProvider,
  });

  return { llmProvider, controls, modelProfile };
}

export function buildRunner(options: RunnerBuildOptions): StreamedRunner {
  if (options.sessionId) {
    setActiveTargetSession(options.sessionId);
    rehydrateTargetFromDb(options.sessionId);
  } else {
    setActiveTargetSession(null);
  }

  /* UI language — 用于 loopContinuationGate.message i18n. 跟 buildProvider 走同一 config.language 字段. */
  const uiLanguage: 'zh' | 'en' = (() => {
    try { return (loadConfig() as any).language === 'en' ? 'en' : 'zh'; } catch { return 'zh'; }
  })();

  // Scope hints to the current stall. Lifetime counts are for telemetry and Stop hook context.
  let unfinishedNudges = 0;
  let planGateNudges = 0;
  const unfinishedPlanNudge = (): GateDecision | null => {
    if (planGateNudges >= 1) return null;
    try { if ((loadConfig() as any)?.agentRuntime?.autoContinue === 'off') return null; } catch { /* 读不到 = 默认开 */ }
    const left = getUnfinishedPlanSteps(options.sessionId);
    if (left.length === 0) return null;
    planGateNudges++;
    const list = left.slice(0, 4).join(' / ') + (left.length > 4 ? ` (+${left.length - 4})` : '');
    cliLogger.info('PLAN', `plan gate: ${left.length} step(s) unfinished at turn end, nudging once`);
    const message = uiLanguage === 'en'
      ? `⚠ Your plan still has ${left.length} unfinished step(s): ${list}. Do them now. `
        + 'If one is already done, blocked, or no longer needed, update_plan to reflect that and say why in one line — then finish.'
      : `⚠ 你的计划还有 ${left.length} 步没做完: ${list}。现在接着做。`
        + '如果某步其实已做完、卡住了或不需要了, 用 update_plan 如实标出来并一句话说明原因, 再结束。';
    return { shouldContinue: true, message, kind: 'plan' };
  };

  /* Jev 跑偏检查 (jev/jevDriftCheck.ts): 长任务每 10 轮问一次还在不在做用户要的事, 明显跑偏才插一句。
   * 第 10 轮是每个 run 的第一次检查, 在那里把计数清零 = 每个 run 最多 DRIFT_MAX_NUDGES_PER_RUN 次。 */
  let driftNudges = 0;
  setMidRunCheck(options.sessionId ?? '', async ({ task, iteration, recent }) => {
    if (iteration === 10) driftNudges = 0;
    if (driftNudges >= DRIFT_MAX_NUDGES_PER_RUN) return null;
    let settings: ReturnType<typeof readJevSettings> = null;
    try { settings = readJevSettings(); } catch { /* 读盘失败 = 当没开 */ }
    if (!settings) return null;
    const onTrack = await judgeOnTrack(settings, task, recent);
    appendDiagLog('JEV_DRIFT', { sessionId: options.sessionId, iteration, onTrack, nudge: isDrifting(onTrack) });
    if (!isDrifting(onTrack)) return null;
    driftNudges++;
    return driftReminder(task);
  });
  type GateDecision = LoopContinuationDecision;
  const evaluateGates = (gate: (ctx: ExitContext) => GateDecision) => async (ctx: ExitContext): Promise<GateDecision> => {
    if (ctx.countsSinceProgress) {
      unfinishedNudges = ctx.countsSinceProgress.get('unfinished') ?? 0;
      planGateNudges = ctx.countsSinceProgress.get('plan') ?? 0;
    }
    if (hasRunningSubAgents(options.sessionId)) return { shouldContinue: false, waiting: true };
    if (isTeamPlanReady(options.sessionId)) return { shouldContinue: false };
    const base = gate(ctx);
    if (base.shouldContinue || ctx.consecutiveBlocks > 0) return base;
    try { if ((loadConfig() as any)?.agentRuntime?.autoContinue === 'off') return base; } catch { /* default */ }
    const planNudge = unfinishedPlanNudge();
    if (planNudge) return planNudge;
    if (unfinishedNudges >= UNFINISHED_MAX_NUDGES_PER_RUN) return base;
    if (!shouldAskUnfinished(ctx.finalText, ctx.totalToolCalls)) return base;
    let settings: ReturnType<typeof readJevSettings> = null;
    try { settings = readJevSettings(); } catch { /* 读盘失败 = 当没开 */ }
    if (!settings) return base;
    const verdict = await judgeUnfinished(settings, ctx.task, ctx.finalText);
    appendDiagLog('JEV_UNFINISHED', {
      sessionId: options.sessionId, ...verdict, nudge: !!verdict && isUnfinished(verdict),
      length: ctx.finalText.length,
    });
    if (!verdict || !isUnfinished(verdict)) return base;
    unfinishedNudges++;
    return { shouldContinue: true, message: unfinishedNudge(uiLanguage === 'en'), kind: 'unfinished' };
  };

  /* P2-6: 用户 hooks 接线 — settings.json PreToolUse/PostToolUse matcher + .neox/hooks/ 脚本。
   *   惰性: 无任何 hook 配置时零 exec 开销 (hasPreToolHooks 快速路径)。
   *   pre 走 kernel preHook stage: block + reason 回注模型; postSuccess 通知式不拦截。 */
  const withJevUnfinishedGate = (gate: (ctx: ExitContext) => GateDecision) => {
    const evaluate = evaluateGates(gate);
    return async (ctx: ExitContext): Promise<GateDecision> => {
      if (ctx.signal?.aborted) return { shouldContinue: false };
      const decision = await evaluate(ctx);
      const root = ctx.workspace || currentSessionWorkspaceRoot() || options.workspacePath;
      if (!root || decision.shouldContinue || decision.waiting || ctx.signal?.aborted) return decision;
      const result = await workspaceHooks(root).fire('Stop', {
        signal: ctx.signal, payload: {
          session_id: options.sessionId, iterations: ctx.iteration, tool_calls: ctx.totalToolCalls,
          last_assistant_message: ctx.finalText, stop_hook_active: !!ctx.counts?.get('stop_hook'),
          verification: ctx.verification, revision: ctx.runMutationCount,
          tokens: ctx.tokens, duration_ms: ctx.durationMs,
        },
      });
      return result.allow ? decision : {
        shouldContinue: true, kind: 'stop_hook',
        message: result.reason || result.additionalContext || 'Stop hook blocked completion. Check remaining work.',
      };
    };
  };
  const userToolHooks = options.workspacePath
    ? {
        pre: {
          name: 'user-hooks',
          run: async (toolName: string, args: Record<string, unknown>, signal?: AbortSignal) => {
            const userHookRunner = workspaceHooks(currentSessionWorkspaceRoot() || options.workspacePath!);
            await userHookRunner.initialize();
            if (!userHookRunner.hasPreToolHooks()) return { allow: true };
            return userHookRunner.evaluatePreToolUse(toolName, args as Record<string, any>, signal);
          },
        },
        postSuccess: {
          name: 'user-hooks',
          run: async (toolName: string, args: Record<string, unknown>, output: string, signal?: AbortSignal) => {
            const userHookRunner = workspaceHooks(currentSessionWorkspaceRoot() || options.workspacePath!);
            await userHookRunner.initialize();
            if (!userHookRunner.hasPostToolHooks()) return;
            await userHookRunner.firePostToolUse(toolName, args as Record<string, any>, output, signal);
          },
        },
      }
    : undefined;

  /* 两层原地包装 (都保数组身份): session 作用域 + 「问完没人答禁副作用」闸 (askGateTools.ts) */
  const wrappedTools = wrapAskGateToolsInPlace(
    wrapSessionScopedToolsInPlace(options.tools, options.sessionId),
    options.sessionId,
  );

  return new StreamedRunner({
    llmProvider: options.llmProvider,
    model: options.model,
    tools: wrappedTools,
    resolveDeferredTool: options.resolveDeferredTool,
    memory: options.memory,
    config: options.config,
    agentName: options.agentName,
    agentDescription: options.agentDescription,
    instructions: options.instructions,
    contextInjection: options.contextInjection,
    plannerMode: options.plannerMode,
    structuredOutput: options.structuredOutput,
    providerName: options.providerName,
    contextWindow: options.contextWindow,
    tailTokenBudget: options.tailTokenBudget,
    maxInputTokensOverride: options.maxInputTokensOverride,
    toolInputGuardrails: [...(options.toolInputGuardrails ?? DEFAULT_TOOL_INPUT_GUARDRAILS), teamTerritoryGuardrail],
    toolOutputGuardrails: options.toolOutputGuardrails ?? DEFAULT_TOOL_OUTPUT_GUARDRAILS,
    compressionMode: options.compressionMode,
    compressionThreshold: options.compressionThreshold,
    autoCompressEnabled: options.autoCompressEnabled,
    workspacePath: options.workspacePath,
    workspaceRoots: options.workspaceRoots,
    permissionManager: options.permissionManager,
    disableSystemPrompt: options.disableSystemPrompt,
    enableFGTS: options.enableFGTS,
    modelProfile: options.modelProfile,
    providerModelNames: options.providerModelNames,
    sessionId: options.sessionId,
    /* work E-01: 工具级断点落盘 —— 每次工具结果写一行, 重启后能读回停在哪一步、哪些文件已写完。
     * 没有 sessionId 的一次性跑法不落盘 (没地方归属)。 */
    resumePointRecorder: options.sessionId
      ? createResumePointRecorder({ sessionId: options.sessionId, workspacePath: options.workspacePath })
      : undefined,
    pauseGate: options.sessionId ? toPauseGate(getPauseController(options.sessionId)) : undefined,
    smartReadHintProvider: getSmartReadDynamicPrompt,
    skillActivation: skillRegistry,
    userToolHooks,
    /* 来源分级第 4 步: 用户开了 Jev 就用它给外部内容标 suspect (jevInjectionScan 自己判开关,
     * 没开立刻返回 null, 零开销)。它只加严不放行。 */
    classifyExternalContent: judgeExternalContentInjection,
    //   target 激活且尚未 done → 阻止 no-tool 退出, 注入 system 提醒让 model 下一轮继续.
    //   由 Runner 监测无进展的重复请求，正常推进没有累计次数限制。
    //   message 按 UI language 分中/英, 与 target system prompt section 保持语言一致.
    /* 收尾续跑: 只剩用户自己开的模式 (团队规划 / Target) 和用户自己配的 Stop 钩子。 */
    loopContinuationGate: withJevUnfinishedGate((ctx): GateDecision => {
      const forcedContinueOn = (() => {
        try { return (loadConfig() as any)?.agentRuntime?.autoContinue !== 'off'; } catch { return true; }
      })();

      if (forcedContinueOn && isTeamPlanActive(options.sessionId)) {
        const directive = teamStageDirective(options.sessionId!, uiLanguage === 'en');
        const msg = (uiLanguage === 'en'
          ? '⚠ Team planning is not finished — do the next concrete step now, do not end this turn with a narration.\n'
          : '⚠ 团队规划还没走完 —— 立刻做下一步, 不许只说一段话就结束这一轮。\n') + (directive ?? '');
        return { shouldContinue: true, message: msg, kind: 'team_spec' };
      }
      if (!forcedContinueOn || !isTargetActive(options.sessionId)) return { shouldContinue: false };
      const message = uiLanguage === 'en'
        ? [
            '⚠ Target Mission is not yet confirmed done — you tried to end this turn without calling check_target_done.',
            'First update_plan to match reality (finished → completed, next milestone → in_progress).',
            'Then decide: every requirement backed by concrete evidence → check_target_done(done=true);',
            'otherwise done=false with what remains, and keep working with other tools (read code, edit files, run tests).',
            '"Close enough" exits are not allowed.',
          ].join(' ')
        : [
            '⚠ Target Mission 未确认完成 —— 你想结束这轮但还没调 check_target_done。',
            '先用 update_plan 对齐现实(完成的标 completed、下一个里程碑标 in_progress)。',
            '再判断: 目标每条要求都有真实证据 → check_target_done(done=true);',
            '否则 done=false 说明剩余, 然后继续用其他工具推进(读代码、改文件、跑测试)。',
            '不允许"感觉差不多了"就停。',
          ].join(' ');
      return { shouldContinue: true, message, kind: 'target' };
    }),
    //   · Target Mission: target 激活时追加约束段(粒度/plan-immutable/check_target_done 闸门等),
    //     off/satisfied/abandoned 时为空, dynamic_section 会被 memory.removeSystemTagged 清掉.
    //   · 智能模型编排 (Team P1 能力 1): config.agentRuntime.modelOrchestration='on' 时追加
    //     编排知识段 (查池选型/交叉审查/带理由), 默认 off 即完全无此段 — 关闭零行为变化.
    dynamicSystemPromptProvider: () => {
      /* 静态段排前面, 易变段 (budget / team / target) 放尾部, 最大化 KV 前缀缓存复用 */
      const sections = [
        getGitCoAuthorPromptSection(),
        /* 成品放任务文件夹、中间文件放 ~/.neox/scratch/<任务> (fileLayoutSection.ts), 不分模式 */
        getFileLayoutPromptSection(currentSessionWorkspaceRoot() || options.workspacePath, options.sessionId, uiLanguage === 'en' ? 'en' : 'zh'),
        getModelOrchestrationPromptSection(),
        getBudgetPromptSection(options.sessionId, uiLanguage === 'en' ? 'en' : 'zh'),
        getTeamPlanPromptSection(options.sessionId, uiLanguage === 'en'),
        getTargetSystemPromptSection(options.sessionId),
      ].filter(Boolean);
      return sections.length > 0 ? sections.join('\n\n') : undefined;
    },
    perTurnInjector: (ctx) => {
      /* 团队规划优先 —— 它有自己的三阶段口径, 跟 Target 那套"逐块攻"完全不同 */
      if (isTeamPlanActive(options.sessionId)) {
        const directive = teamStageDirective(options.sessionId!, uiLanguage === 'en');
        return directive ? { message: directive } : undefined;
      }
      if (isTargetActive(options.sessionId)) {
        const prompt = getTargetContinuationPrompt(ctx.iteration, options.sessionId);
        return prompt ? { message: prompt } : undefined;
      }
      const frame = getActionFramePrompt(options.sessionId);
      return frame ? { message: frame } : undefined;
    },
  });
}

export function buildRuntimeHost(options: RuntimeHostBuildOptions): AgentRuntimeHost {
  return new AgentRuntimeHost({
    runner: options.runner,
    memory: options.memory,
    sessionManager: options.sessionManager || new DefaultSessionManager(),
    runtimeSessionId: options.runtimeSessionId,
    agentName: options.agentName,
    agentDescription: options.agentDescription,
    configuredToolCount: options.configuredToolCount,
    registeredToolNames: options.registeredToolNames,
    sessionEnabled: options.sessionEnabled ?? false,
    session: options.session,
    sessionSync: options.sessionSync,
    workDir: options.workDir,
    model: options.model,
    memoryPressure: options.memoryPressure,
    compatProfile: options.compatProfile,
    systemPrompt: options.systemPrompt,
    setSandboxMode: options.setSandboxMode,
    llmProvider: options.llmProvider,
    sideAgentAdapter: options.sideAgentAdapter,
  });
}

export function buildMemory(size?: number): ShortTermMemory {
  return new ShortTermMemory(size);
}
