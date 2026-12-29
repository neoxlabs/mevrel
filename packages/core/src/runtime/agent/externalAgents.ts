
/** 成员事件 (跟 AgentRuntimeHost 发给 onTaskAgentEvent 的同形, 子会话时间线 / 账本都认) */
export type MemberEvent =
  | { type: 'token'; content: string }
  | { type: 'tool_call_start'; name: string; args?: Record<string, unknown>; targetPath?: string; toolId?: string }
  | { type: 'tool_call_end'; name: string; args?: Record<string, unknown>; targetPath?: string; toolId?: string; success: boolean; output?: string }
  | { type: 'token_usage'; promptTokens: number; completionTokens: number; cacheReadTokens?: number }
  /** 外部 CLI 停在交互提示上 (很久没输出、末行像在问): prompt = 末行原文; null = 又动了 (V-18)。
   *  不进时间线、不算进展 —— 只给主线挂一条「它在等你回应」 */
  | { type: 'awaiting_input'; prompt: string | null }
  /** 在等调用上限的空位 (Agent Hub → 调用): note = 「Pi 1/1 在跑」; null = 拿到空位开跑了 (G-01)。
   *  只进团队看板 (统筹知道是排队不是卡住), 时间线上那句排队的话由执行者自己发 token */
  | { type: 'waiting_slot'; note: string | null };

/** 续上 (E-02): 外部 CLI 自己的会话 id + 上一轮的 worktree (还在就回去接着改) */
export interface ExternalResume { id?: string; worktree?: { path: string; branch: string } }

export interface ExternalRunResult {
  ok: boolean;
  /** 它最后交付的话 */
  text: string;
  /** 最后一步工具之后说的话 (交付汇报) —— 团队看板上它「说了什么」用这句, 不用开工时那句 */
  lastWords?: string;
  error?: string;
  aborted?: boolean;
  /** 给统筹的补充 (比如改动留在哪个 worktree 分支) */
  note?: string;
  /** 下次续上要的: 它自己的会话 id + 这一轮留下的副本 */
  resume?: ExternalResume;
}

export interface ExternalExecutor {
  /** 跟插件清单里的 id 一致 (codex / deepseek_harness / claude_code …) */
  id: string;
  /** 给人看的名字 */
  name: string;
  /** 用户可能怎么叫它: 命令名 (dsh)、中英文显示名 */
  aliases: string[];
  /** 本机装没装 (插件探测过的缓存; 没探完当没装) */
  available(): boolean;
  /** 没装时怎么装 */
  installHint?: string;
  run(opts: { prompt: string; cwd: string; signal: AbortSignal; onEvent: (e: MemberEvent) => void; resume?: ExternalResume }): Promise<ExternalRunResult>;
  /** 能接上自己上一轮的会话 (Codex exec resume / Claude --resume …); 不能的再派一次只能靠交接书 */
  canResume?: boolean;
}

const executors = new Map<string, ExternalExecutor>();

export function registerExternalExecutor(e: ExternalExecutor): void {
  executors.set(e.id, e);
}

export function unregisterExternalExecutor(id: string): void {
  executors.delete(id);
}

export function listExternalExecutors(): ExternalExecutor[] {
  return [...executors.values()];
}

const norm = (s: string) => s.toLowerCase().replace(/[\s_\-.()（）]+/g, '');

/** 这个说法是不是在指某个外部执行者 (分工 / 派发时写的 model) */
export function findExternalExecutor(nameOrAlias: string | undefined | null): ExternalExecutor | undefined {
  const k = norm(String(nameOrAlias ?? ''));
  if (!k) return undefined;
  for (const e of executors.values()) {
    if ([e.id, e.name, ...e.aliases].some((a) => norm(a) === k)) return e;
  }
  return undefined;
}

/** 给模型看的一行 */
export function describeExternalExecutors(list: ExternalExecutor[] = listExternalExecutors()): string {
  return list.map((e) => `"${e.id}" = ${e.name}${e.available() ? '' : ' (not installed)'}`).join(', ');
}

/* ─────────────── 每个会话的「派外部成员」入口 ───────────────
 * 由 agentTool 在每轮装配时登记 (它手里有 backgroundManager / 账本 / 事件出口)。
 * 插件的具名工具 (codex_delegate …) 被调时拿当前会话的这个入口派成员, 而不是自己同步跑。 */
export type ExternalLauncher = (executorId: string, p: { prompt: string; description?: string; role?: string; name?: string }) => string;
const launchers = new Map<string, ExternalLauncher>();

export function setExternalLauncher(sessionId: string, fn: ExternalLauncher): void {
  launchers.set(sessionId, fn);
}

export function getExternalLauncher(sessionId: string | undefined): ExternalLauncher | undefined {
  return sessionId ? launchers.get(sessionId) : undefined;
}

/** 派出外部成员后回给主 agent 的话 (agent 工具 / 插件具名工具共用) */
export function externalLaunchedReply(agentId: string, executor: { name: string }): string {
  return JSON.stringify({
    status: 'background_launched', agentId, executor: executor.name, still_running: true, do_not_redispatch: true,
    message: `${agentId} 交给本机 ${executor.name} 在后台干 (用户自己的账号, 不占并发名额), 团队看板上看得到它在干什么。`
      + '交付会以 <agent-completion> 送到; 要它返工就 send_message 给它。你可以接着干别的, 没别的就结束这一轮。',
  });
}

/* ─────────────── 退出时停掉还在跑的外部成员 ───────────────
 * 外部成员不进服务面板 (processManager 管不到), 由起进程的那一侧 (桌面外部 Agent runner) 登记一个「全停」,
 * 宿主清场 / 退出时调 —— 不然 ⌘Q 后 Codex 和它起的 dev server 全成孤儿。 */
let stopAllRuns: (() => number) | undefined;

export function setExternalRunsStopper(fn: (() => number) | undefined): void {
  stopAllRuns = fn;
}

/** 返回停了几个 */
export function stopAllExternalRuns(): number {
  try { return stopAllRuns?.() ?? 0; } catch { return 0; }
}

/** 测试用 */
export function __resetExternalExecutorsForTest(): void {
  executors.clear();
  launchers.clear();
}
