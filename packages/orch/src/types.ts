/**
 * Orch 的公共类型。故意不 import @mevrel/core —— 本包是外挂, 跟 core 只按「形状」对接
 * (core 的 ChatEngine / AgentRuntimeEvent), 这样 core 打包进 worker、本包作为外部依赖加载时
 * 不会出现两份 core 模块状态。
 */

/** 发给时间线的事件 —— 跟 core AgentRuntimeEvent 同形 (只用到其中几种) */
export type OrchEvent =
  | { type: 'text'; delta: string }
  | { type: 'reasoning'; delta: string }
  | { type: 'text_complete' }
  | { type: 'tool_call_start'; name: string; toolId: string; args?: Record<string, unknown>; description?: string; equivalentCommand?: string; targetPath?: string }
  | { type: 'tool_call_end'; name: string; toolId: string; success: boolean; output?: string; summary?: string; duration?: number; args?: Record<string, unknown>; targetPath?: string; toolError?: string }
  | { type: 'edit_file_stream'; filePath: string; oldString: string; newString: string; startLine: number; toolId?: string; isComplete?: boolean; success?: boolean; hunks?: Array<{ oldString: string; newString: string; startLine: number }> }
  | { type: 'token_usage'; model?: string; promptTokens: number; completionTokens: number; totalTokens: number; cachedTokens?: number; sessionPromptTokens: number; sessionCompletionTokens: number; contextTokens?: number }
  | { type: 'status'; status: string; message: string }
  | { type: 'error'; message: string; code?: string };

export interface EngineTurn {
  sessionId: string;
  prompt: string;
  cwd?: string;
  signal: AbortSignal;
  emit: (e: OrchEvent) => void;
  metadata?: Record<string, unknown>;
  /** 宿主的审批卡 (core ChatEngineTurn.requestApproval 同形): 没有 = 宿主不支持, 按拒绝处理 */
  requestApproval?: (req: { toolName: string; args?: Record<string, unknown>; reason?: string; category?: 'read' | 'write' | 'execute' | 'network' }) => Promise<{ approved: boolean; remember?: boolean }>;
}

export interface EngineResult {
  text: string;
  failed?: boolean;
  interrupted?: boolean;
  errorMessage?: string;
  totalTokens?: number;
  toolCalls?: number;
}

/** 跟 core ChatEngine 同形 */
export interface Engine {
  id: AgentId;
  runTurn(turn: EngineTurn): Promise<EngineResult>;
  /** 关掉后台进程 (会话关闭 / 切到终端时) */
  dispose?(): void;
  /** 预热: 不跑一轮, 只把后台进程起好、线程续上 (下一句发出去不用等冷启动) */
  warm?(opts: { cwd?: string; permission?: string }): Promise<void>;
}

/** neox = Neox 自己 (不走外部引擎, 这一轮照常由 Neox runtime 跑; 在 Orch 里当一家参与协作) */
export type AgentId = 'neox' | 'codex' | 'claude_code' | 'pi' | 'opencode' | 'hermes' | 'kimi' | 'grok';

/** 会话绑定: 这个 Neox 会话是哪家在跑、对方那边的会话 id (续接用) */
export interface SessionBinding {
  sessionId: string;
  agent: AgentId;
  /** 对方的会话 / 线程 id (Codex thread id / Claude session id / ACP session id) */
  agentSessionId?: string;
  cwd?: string;
  model?: string;
  /** 推理档 (Codex: low / medium / high / xhigh); 空 = 用对方配置里的默认 */
  effort?: string;
  /** 快速档 (Codex service tier id, 如 priority); 空 = 用对方配置; 'default' = 明确关掉 */
  serviceTier?: string;
  /**
   * 12-16 这个会话用的账号配置目录 (Codex: CODEX_HOME; Claude: CLAUDE_CONFIG_DIR)。建会话时取宿主的默认账号钉住,
   * 之后换默认账号也不影响 (线程记录在这个目录里, 换目录就续不上)。空 = CLI 自己的默认目录 (老会话)。
   */
  configDir?: string;
  /** 挂在哪个主会话下 (右卡里并排的其他 Agent); 空 = 自己就是主会话 */
  parentSessionId?: string;
  /** 用户切到终端的时刻 —— Agent 线程见到后关掉自己的后台进程, 让终端里的 CLI 独占会话 */
  terminalAt?: number;
  /** 渲染层要求预热的时刻 (选中会话 / 输入框获得焦点) —— Agent 线程见到后提前起好后台进程并续上线程 */
  warmAt?: number;
  createdAt: number;
  updatedAt: number;
}

export interface BindingStore {
  get(sessionId: string): SessionBinding | undefined;
  set(b: SessionBinding): void;
  patch(sessionId: string, p: Partial<SessionBinding>): void;
  remove(sessionId: string): void;
  list(): SessionBinding[];
}
