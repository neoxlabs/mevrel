/**
 * @mevrel/orch —— Neox Orch: 把本机的 Codex / Claude Code (以及 ACP 系的 Kimi / Grok / OpenCode) 接成 Neox 的对话引擎。
 *
 * 接入方式 (纯净版删掉本包即可, 共享代码一行不改):
 *   Agent 线程 (core 跑的地方):  registerChatEngineResolver(orch.createOrchResolver({ bindings }).resolve)
 *   主进程:                       registerOrchIpc(ipcMain, { bindings, release })   —— 渲染层查 Agent / 建绑定 / 切终端
 * 两处都是「尝试加载本包, 没有就跳过」。
 */
export * from './types.js';
export { AGENTS, agentSpec, detectAgent, detectLogin, clearDetectCache, setupLaunch, terminalArgv, winCmd, type AgentSpec, type Transport } from './catalog.js';
export { createFileBindingStore, createMemoryBindingStore } from './bindings.js';
export { createOrchResolver, type OrchResolverOptions, type OrchAccountHooks } from './resolver.js';
export { registerOrchIpc, orchTerminalLaunch } from './ipc.js';
export { startOrchWorkerLoop } from './worker.js';
export { listAgentModels, type AgentModel, type AgentModels } from './models.js';
export { readTranscript, type Transcript, type TranscriptItem } from './transcript.js';
export { createSettingsStore, listCodexProviders, codexOverridesFrom, permissionFor, DEFAULT_SETTINGS, type OrchSettings, type OrchPermission, type SettingsStore } from './settings.js';
export { CodexEngine } from './engines/codex/codexEngine.js';
export { ClaudeEngine } from './engines/claude/claudeEngine.js';
export { AcpEngine } from './engines/acp/acpEngine.js';
export { mapCodexNotification, newCodexTurnState } from './engines/codex/mapCodex.js';
export { mapAcpUpdate, newAcpTurnState } from './engines/acp/mapAcp.js';
export { mapClaudeMessage, newClaudeTurnState } from './engines/claude/mapClaude.js';
export { parseUnifiedDiff } from './engines/unifiedDiff.js';
