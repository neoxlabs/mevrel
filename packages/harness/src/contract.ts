/**
 * @mevrel/harness — Runtime-agnostic Agent Harness Contract
 *
 * 将「自研 Mevrel Agent 执行引擎」与「可插拔外部运行时（Pi / OpenCode / Codex / Claude Code / ACP）」
 * 收敛到同一套最小、无产品依赖的契约接口后：
 *   - 宿主（SessionCoordinator / RuntimeBridge）负责会话身份、运行态权威、事件总线、权限审批卡、落库
 *   - Harness 负责具体执行一轮或多轮推理与工具循环，并向上发射标准化 HarnessEvent
 *   - 渲染层 / CLI / 移动端完全无感，可按会话或全局配置热切换 Harness
 */

export type HarnessKind = 'builtin' | 'external';

export type HarnessApprovalCategory = 'read' | 'write' | 'execute' | 'network';

export type HarnessInjectWhen = 'next-step' | 'turn-end';

export interface HarnessCapabilities {
  /** 支持增量文本流 */
  streamingText: boolean;
  /** 支持思考过程增量流 */
  streamingReasoning: boolean;
  /** 支持文件编辑流式预览 */
  streamingFileEdits: boolean;
  /** 运行中插话能力：next-step = 迭代边界切入；turn-end = 轮末续跑；none = 不支持 */
  midTurnInject: 'next-step' | 'turn-end' | 'none';
  /** 支持立即转向（中断当前输出并应用排队消息） */
  steer: boolean;
  /** 支持暂停 / 恢复 */
  pauseResume: boolean;
  /** 支持回调宿主审批卡片 */
  toolApprovalCallback: boolean;
  /** 支持回调宿主 ask_user 交互卡 */
  askUserCallback: boolean;
  /** 支持原生上下文压缩 */
  compaction: boolean;
  /** 支持原生会话记忆清空 / 重置 */
  memoryReset: boolean;
  /** 支持跨轮 / 跨进程按外部 sessionId 续跑 */
  sessionResume: boolean;
  /** 支持宿主下发的工具 / MCP / 能力 */
  hostTools: boolean;
  /** 模型路由归属：host = 由宿主 ProviderResolver 决定；harness = 由运行时自身决定 */
  providerRouting: 'host' | 'harness';
}

export interface HarnessApprovalRequest {
  toolName: string;
  args?: Record<string, unknown>;
  reason?: string;
  category?: HarnessApprovalCategory;
}

export interface HarnessApprovalDecision {
  approved: boolean;
  remember?: boolean;
  message?: string;
}

export interface HarnessAttachment {
  type: 'image' | 'url' | 'file';
  data: string;
  name?: string;
  path?: string;
  mediaType?: string;
}

export interface HarnessInjectedMessage {
  message: string;
  images?: Array<{ data: string; mediaType?: string }>;
  when?: HarnessInjectWhen;
  attachments?: HarnessAttachment[];
}

/**
 * 与 @mevrel/core 的 AgentRuntimeEvent 保持 1:1 形状兼容，
 * 让外部 Harness 发射的事件无需二次翻写即可直通桌面/CLI 时间线。
 */
export type HarnessEvent =
  | { type: 'text'; delta: string; timestamp?: number }
  | { type: 'reasoning'; delta: string; timestamp?: number }
  | { type: 'text_complete'; timestamp?: number }
  | { type: 'status'; status: string; message: string; timestamp?: number }
  | {
    type: 'tool_call_start';
    name: string;
    args?: Record<string, unknown>;
    targetPath?: string;
    description?: string;
    toolId?: string;
    timestamp?: number;
  }
  | {
    type: 'tool_call_end';
    name: string;
    success: boolean;
    output?: string;
    error?: string;
    toolId?: string;
    targetPath?: string;
    durationMs?: number;
    timestamp?: number;
  }
  | {
    type: 'edit_file_stream';
    path: string;
    content?: string;
    oldString?: string;
    newString?: string;
    timestamp?: number;
  }
  | {
    type: 'token_usage';
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens?: number;
    totalTokens?: number;
    timestamp?: number;
  }
  | { type: 'compacting'; message: string; detail?: string; timestamp?: number }
  | { type: 'error'; message: string; timestamp?: number }
  | {
    type: 'run_result';
    output: string;
    currentTurnText?: string;
    totalTokens: number;
    iterations: number;
    toolCalls: number;
    durationMs: number;
    failed?: boolean;
    interrupted?: boolean;
    interruptReason?: string;
    sourceLabel?: string;
    timestamp?: number;
  }
  | ({ type: string } & Record<string, unknown>);

export interface HarnessTurnInput {
  sessionId: string;
  prompt: string;
  userInput?: string;
  cwd?: string;
  workspaceRoots?: string[];
  providerId?: string;
  modelName?: string;
  effortLevel?: string;
  agentMode?: string;
  chatMode?: boolean;
  isRetry?: boolean;
  isContinue?: boolean;
  isResume?: boolean;
  contextPrefix?: string;
  attachments?: HarnessAttachment[];
  metadata?: Record<string, unknown>;
  signal: AbortSignal;
  emit: (event: HarnessEvent) => void;
  requestApproval?: (req: HarnessApprovalRequest) => Promise<HarnessApprovalDecision>;
}

export interface HarnessTurnResult {
  /** 本轮最终回复文本（用于落库和跨端同步） */
  text: string;
  failed?: boolean;
  interrupted?: boolean;
  interruptReason?: string;
  errorMessage?: string;
  totalTokens?: number;
  iterations?: number;
  toolCalls?: number;
  /** 外部运行时维护的会话 ID（如 Pi session id / OpenCode sessionID） */
  externalSessionId?: string;
  /**
   * 为 true 表示 Harness 内部已自行发出 run_result 与落库（如自研 Mevrel 内核路径），
   * 协调器无需重复合成 run_result。
   */
  handledResultEmission?: boolean;
}

export interface HarnessAvailability {
  available: boolean;
  binary?: string;
  version?: string;
  reason?: string;
}

export interface HarnessModelInfo {
  id: string;
  name: string;
  provider?: string;
  contextWindow?: number;
  reasoning?: boolean;
}

export interface HarnessDescriptor {
  id: string;
  displayName: string;
  kind: HarnessKind;
  description?: string;
  capabilities: HarnessCapabilities;
}

export interface AgentHarness extends HarnessDescriptor {
  /** 探测当前机器是否具备运行该 Harness 的条件（如 CLI 是否存在） */
  detect?(): Promise<HarnessAvailability>;
  /** 列出该 Harness 当前可用的模型列表 */
  listModels?(opts?: { cwd?: string }): Promise<HarnessModelInfo[]>;
  /** 执行一轮对话 / 任务循环 */
  runTurn(input: HarnessTurnInput): Promise<HarnessTurnResult>;
  /** 主动中止会话（与 AbortSignal 互补） */
  abort?(sessionId: string, reason?: string): Promise<void> | void;
  /** 运行中插话排队；返回 1-based 队列位置，0 表示未排入 */
  injectMessage?(sessionId: string, msg: HarnessInjectedMessage): number;
  /** 立即转向中断当前流并处理排队消息 */
  steer?(sessionId: string): boolean;
  /** 撤回最后一条排队消息 */
  removeLastPendingMessage?(sessionId: string, text?: string): string | null;
  /** 暂停执行 */
  pause?(sessionId: string): boolean;
  /** 恢复执行 */
  resume?(sessionId: string): boolean;
  /** 触发原生上下文压缩 */
  compact?(sessionId: string, opts?: { modelOverride?: string }): Promise<void>;
  /** 清空会话记忆 / 断开外部 session 绑定 */
  clear?(sessionId: string, opts?: { archiveMemory?: boolean }): Promise<void> | void;
  /** 查询当前会话上下文健康度 */
  getContextHealth?(sessionId: string): Record<string, unknown> | null;
  /** 释放单个会话持有的子进程或内存态 */
  disposeSession?(sessionId: string): Promise<void> | void;
  /** 释放整个 Harness 资源 */
  dispose?(): Promise<void> | void;
}

export interface HarnessResolveRequest {
  harnessId?: string;
  metadata?: Record<string, unknown>;
  [key: string]: unknown;
}

export type HarnessResolver = (
  sessionId: string,
  request: HarnessResolveRequest | unknown,
) => AgentHarness | string | null | undefined;
