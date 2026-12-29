export { RuntimeHostService, type RuntimeHostConfig, type RuntimeHostRunConfig } from '../runtime/runtimeHostService.js';
export {
  RuntimeOrchestrator,
  RuntimeOrchestratorError,
  type RuntimeOrchestratorRunOptions,
  type RuntimeOrchestratorResult,
  type ProviderResolution,
} from '../runtime/runtimeOrchestrator.js';
export { RuntimeCheckpointService } from '../runtime/checkpoint/runtimeCheckpointService.js';
export { createAgentRuntimeHost } from '../runtime/hostFactory.js';
export { buildInstructions } from '../runtime/systemPrompt.js';
export { applyThinkingMode, type ThinkingMode } from '../runtime/runtimeThinkingMode.js';
export { askJev, JEV_DEFAULT_MODEL, JevError, type JevResult } from '../runtime/jev/jevClient.js';
export { runProviderChatProbe, type ChatProbeRequest, type ChatProbeResult } from '../platform/providerChatProbe.js';
export { listOutputStyles, type OutputStyleInfo } from '../runtime/outputStyleManager.js';
export { readRequestLog, summarizeRequests, type RequestLogSummary } from '../runtime/diagnostics/requestLog.js';
export { readPrefixStabilityStats, formatPrefixStabilityLine, type PrefixStabilityStats } from '../runtime/prefixStabilityProbe.js';
/* VERIFY-08: edit 成功率周看板 —— EDIT_STAT 一直在 stall.log 里落, 但没人聚合得了 */
export {
  aggregateEditStatsByWeek,
  formatEditStatLine,
  parseEditStatLog,
  weekKeyOf,
  weekStartOf,
  EDIT_SUCCESS_TARGET_PCT,
  type EditStatRecord,
  type EditStatReport,
  type EditStatWeek,
} from '../observability/editStatWeekly.js';
export { testR2Share } from '../tools/share/r2Share.js';

export type {
  AgentRuntimeHost,
  AgentRuntimeEvent,
  RuntimeMetadata,
  RunTaskResult,
  RuntimeStatusType,
  HostAttachment,
} from '../runtime/agentRuntimeHost.js';

export { getTools, setToolServices, preloadShellEnv } from '../tools/runtimeTools.js';
/* PDF 文本层抽取 (pdftotext) —— 桌面主进程解析手机发来的 PDF 附件用, 跟 readfile 同一条通道 */
export { extractPdfText } from '../tools/image/imageProcessor.js';

export { setPhoneExecutor, type PhoneExecRequest, type PhoneExecResult } from '../tools/phoneTools.js';
export { COMPUTER_ACTIONS, type ComputerAction, type ComputerExecRequest, type ComputerExecResult } from '../tools/computerNodeTools.js';
/* 节点写动作的一次性批准令牌 (pilot:D-01): 容器 / 配对桌面签发, 手机与电脑节点验签。
 * 令牌绑定 tool + action + 参数摘要 + 10 分钟过期, 缺令牌的写动作在节点被拒。 */
export {
  signApproval, verifyApproval, withApproval, isWriteAction, argsDigest, canonicalJson,
  ApprovalNonceCache, APPROVAL_TTL_MS,
  type ApprovalToken, type PilotTool,
} from '../services/pilotApproval.js';
export { MACOS_BRIDGE_TOOLS } from '../tools/macosBridgeTools.js';
export {
  setReportExecutor, type ReportRequest, type ReportResult, type ReportStatus, type ReportUrgency,
} from '../tools/reportTools.js';
export { setCallUserExecutor, type CallUserRequest, type CallUserResult, type CallUrgency } from '../tools/callTools.js';
export {
  readPilotProfiles, getPilotProfile, savePilotProfile, removePilotProfile, type PilotProfile,
} from '../runtime/pilotProfiles.js';
export { spokenLeadOf } from '../services/spokenLead.js';

export type {
  Tool,
  AgentConfig,
  Instructions,
  Message,
  ToolCapability,
  ToolCapabilitySet,
} from '@mevrel/kernel/types/index.js';

export type { PlatformServices, PlatformLogger, ShellEnvService } from '@mevrel/platform/platform/services.js';
export { createNodeServices } from '@mevrel/platform/platform/nodeServices.js';
export { nodeToolCapabilities } from '@mevrel/platform/platform/toolCapabilities.js';
// 注: createElectronServices / electronToolCapabilities 故意不在此 re-export.
// Core SDK public API 保持 Node-only 依赖零 electron 污染.
// Desktop 包请直接从 '../platform/electronServices.js' 和 '../platform/toolCapabilities.js' 取.

// ============================================================================
// Client/Server SDK
// ============================================================================

export { setHostCapabilities, callHostCapability } from './hostCapabilities.js';

export { NeoxClient, ApiError } from './client.js';
export type { NeoxClientOptions, ServerEventHandler } from './client.js';

export type {
  RuntimeAdapter,
  RuntimeEventCallback,
  AdapterChatRequest,
  AdapterStatus,
} from './runtimeAdapter.js';

export { RemoteRuntimeAdapter } from './remoteRuntimeAdapter.js';

export type { ServerEvent } from '../server/eventBus.js';
export type { ChatRequest, PermissionReply, RuntimeBridge, NeoxServerConfig } from '../server/index.js';
export type { ServerConnection } from '../server/processManager.js';
export { ensureServer, stopServer } from '../server/processManager.js';
export type { AgentRunMode } from '../runtime/modeFactory.js';

// ============================================================================
// Middleware (供外部集成使用)
// ============================================================================

// ============================================================================
// 外部 Agent 与团队看板 (桌面主进程用)
// ============================================================================

/** 外部 Agent (Claude Code / Codex 等) 的执行器注册 —— 桌面插件层挂执行器 */
export {
  registerExternalExecutor, unregisterExternalExecutor, getExternalLauncher, externalLaunchedReply,
  setExternalRunsStopper, findExternalExecutor, listExternalExecutors, __resetExternalExecutorsForTest,
  type ExternalExecutor,
} from '../runtime/agent/externalAgents.js';

/** 角色成员池 (Director 分工表在这里登记「agent(role) 派给谁」) + 团队账本 (看谁在跑) */
export { registerRolePoolPicker, type RolePick, type RolePoolPicker } from '../runtime/teamBoard/rolePool.js';
export {
  registerChatEngineResolver, resolveChatEngine,
  registerAgentHarness, resolveActiveHarness, listRegisteredHarnesses, detectRegisteredHarnesses,
  bindSessionHarness, getSessionHarnessId, setDefaultHarnessId, getDefaultHarnessId,
  listHarnessModels, ensureDefaultExternalHarnessesRegistered,
  BUILTIN_HARNESS_ID, defaultHarnessRegistry, PiAgentHarness, OpenCodeAgentHarness, HermesAgentHarness,
  type AgentHarness, type HarnessAvailability, type HarnessDescriptor, type HarnessModelInfo,
  type ChatEngine, type ChatEngineTurn, type ChatEngineResult, type ChatEngineResolver,
} from '../runtime/chatEngines.js';
export { createMevrelBuiltinHarness, MEVREL_HARNESS_CAPABILITIES, type MevrelBuiltinHarnessDeps } from '../runtime/mevrelHarness.js';
export { LocalRuntimeAdapter } from './localRuntimeAdapter.js';
export { WorkerRuntimeAdapter } from './workerRuntimeAdapter.js';
export { LocalNeoxClient } from './localNeoxClient.js';
export { registerFfmpegEnsurer, resolveFfmpeg, ensureFfmpeg } from '../tools/video/renderVideoTool.js';
export { getTeamLedger } from '../runtime/teamBoard/teamLedger.js';

/** 会话现在的审批模式 / 是否在计划模式 —— 外部 Agent 派活时按它选各家的权限档 (V-24) */
export { approvalModeForScope } from '../server/services/approvalModeResolver.js';
export { isPlanMode } from '../tools/planModeTools.js';

/** 模式模块报名: 提示词段 / 工具 / 技能目录, 只在会话模式等于它时生效 (宿主注册点在 agent 线程里调) */
export { registerModeHarness, type ModeHarness, type ModePromptSection } from '../runtime/modeHarness.js';

/** 团队看板: 打开会话时重放账本表拿初始快照 (之后靠 team_board 事件推) */
export { TeamLedger, SqliteTeamEventSink, type TeamView, type MemberView } from '../runtime/teamBoard/teamLedger.js';
export { toTeamBoardSnapshot, type TeamBoardSnapshot } from '../runtime/teamBoard/teamBoardSnapshot.js';

export { authMiddleware, type AuthConfig } from '../server/middleware/auth.js';
export { rateLimitMiddleware, type RateLimitConfig } from '../server/middleware/rateLimit.js';
export { DeviceManager, type DeviceManagerConfig, type DeviceState } from '../server/middleware/device.js';

// Pluggable Computer Use SDK & DeepSeek V4.1 Flash Grounding Engine (Wave 2)
export {
  computerExtensionRegistry,
  defineComputerPlugin,
  type ComputerDriver,
  type DriverCapabilities,
  type VisionGrounder,
  type GroundingQuery,
  type GroundingResult,
  type GroundableElement,
  type AppSkillPack,
  type ComputerSafetyGuardrail,
  type ComputerGuardrailDecision,
  type ComputerPluginDefinition,
} from '../runtime/computer/computerExtensionRegistry.js';
export {
  axOcrFusionGrounder,
  createOpenAICompatVlmGrounder,
  parseVlmGroundingPoint,
  recordLastClick,
  getRecentClickFeedback,
  clearLastClickFeedback,
} from '../runtime/computer/visionGrounder.js';
export { BUILTIN_APP_SKILL_PACKS, ensureBuiltinAppSkillPacks } from '../runtime/computer/appSkillPacks.js';
export {
  createLinuxComputerDriver,
  buildLinuxActionCommand,
  probeLinuxComputerToolchain,
  ensureLinuxComputerDriverRegistered,
  type LinuxDisplayServer,
  type LinuxToolchainProbe,
} from '../runtime/computer/linuxComputerDriver.js';

// Codex Parity: Managed Worktrees, Project Trust Gate, Native apply_patch & Sandbox Env Scrubbing (Wave 3)
export {
  listRepoWorktrees,
  createManagedWorktree,
  applyWorktreeChangesToMain,
  removeManagedWorktree,
  syncWorktreeFromBase,
  diffWorktreeAgainstBase,
  readWorktreeIncludePatterns,
  copyWorktreeIncludes,
  resolveGitRoot,
  type ManagedWorktree,
  type CreateWorktreeOptions,
  type CreateWorktreeResult,
} from '../runtime/agent/worktreeManager.js';
export {
  isProjectTrusted,
  trustProject,
  untrustProject,
  listTrustedProjects,
  resolveDefaultSandboxForProject,
  trustStorePath,
  type TrustedProjectEntry,
} from '../runtime/trust/projectTrust.js';
export { createApplyPatchTool } from '../tools/files/applyPatchTool.js';
export { scrubSensitiveEnvForSandbox } from '../tools/shell/osSandbox.js';

// Modular Skydive — Full-Duplex Voice Computer Control & Visual Coaching (Wave 4)
export {
  SkydiveController,
  LiveVisionFeed,
  evaluatePrivacyMask,
  samplingIntervalForPhase,
  computeFrameFingerprint,
  matchEmergencyStop,
  matchConfirmReply,
  matchModeSwitch,
  matchFastLocalCommand,
  detectSensitiveVoiceAction,
  classifySkydiveUtterance,
  createSkydiveAnnotateTool,
  DEFAULT_SKYDIVE_CONFIG,
  type SkydivePhase,
  type SkydiveMode,
  type SkydiveSpeedTier,
  type SkydiveNarrationStyle,
  type SkydiveOverlaySkin,
  type SkydiveConfig,
  type SkydivePendingConfirm,
  type SkydiveAuditEntry,
  type SkydiveSessionSnapshot,
  type FastLocalCommandId,
  type SkydiveIntentResult,
  type SkydiveFrameSample,
  type SkydiveFastCommandExecResult,
  type SkydiveControllerCallbacks,
} from '../runtime/skydive/index.js';
