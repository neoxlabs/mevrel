/**
 * Parallel-safe tool names — 并发执行安全的工具名单(canonical 单点)
 *
 * 背景:原本 `runtime/agentLoop.ts:820` (19 项) 和 `core/parallelExecutor.ts:179`
 * (13 项) 各自维护一份白名单, 两份不同步 —— 比如 `grep` 在 agentLoop 视角是
 * 并发安全的, 在 runner 路径(用 ParallelToolExecutor)却会被串行化。
 *
 * 这个文件是唯一源, 两边都 import 它, 禁止就地扩充。
 *
 * 语义:
 *   "parallel-safe" = 工具不会修改主工作区文件系统 OR 有独立 side-effect scope
 *   (例如任务 Agent 在自己的 context 里运行)。此类工具在同一个 LLM 响应内
 *   可以 `Promise.all` 并行执行而不会互相干扰。
 */

export const PARALLEL_SAFE_TOOLS: ReadonlySet<string> = new Set<string>([
  // ── 文件只读 ──────────────────────────────────────────────
  'readfile',
  'read_file',
  'smart_read',
  'read_multiple_files',

  // ── 搜索(文件名 / 内容) ───────────────────────────────
  'search',
  'search_files',
  'grep',
  'glob',

  // ── 目录树 / 代码分析(只读) ───────────────────────────
  'list_directory',
  'show_tree',
  'analyze_code',
  'search_symbol',
  'get_definitions',
  'get_references',

  // ── Git 只读 ─────────────────────────────────────────────
  'git_status',
  'git_diff',
  'git_blame',
  'git_branch_list',

  // ── Web 只读 ─────────────────────────────────────────────
  'web_search',
  'web_fetch',

  // ── 团队协作只读 ────────────────────────────────────────
  'read_team_board',
  'read_peers_status',

  // ── 进程观测 ────────────────────────────────────────────
  'list_processes',
  'read_process_output',
  'bash_output',
  'task_output',
  'task_get',
  'task_list',
  'context_status',
  'schedule_wakeup',

  // ── Memory / Recall 只读 ───────────────────────────────
  'recall',

  // ── Agent 子代理 ─────────────────────────────────────────
  // 每个 taskagent 跑在自己的 context 里, 对主对话无副作用, 并行安全
  'agent',
  // (跟 agent 工具同源 createExploreTool, EXPLORE_READ_ONLY_TOOLS 限定)
  // 之前缺这一行 → LLM 一次发 5 个 explore call 准备并行, runner 串行 await,
  'explore',
]);

/**
 * 判断工具名是否属于并发安全集合(大小写不敏感)
 */
export function isParallelSafeTool(toolName: string | undefined | null): boolean {
  if (!toolName) return false;
  return PARALLEL_SAFE_TOOLS.has(toolName.toLowerCase());
}
