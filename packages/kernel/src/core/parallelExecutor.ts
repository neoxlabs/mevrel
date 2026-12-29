/**
 * Parallel Executor — 类型定义 only(已历史化)
 *
 * 原先这里实现了 `ParallelToolExecutor` 类(read-only 并发 + state-modifying 串行
 * + 文件级锁)。该能力已在 P2 阶段统一抽到:
 *   src/core/toolOrchestration/batch.ts 的 `runOrchestratedBatch`
 * runner.ts 和 agentLoop.ts 都改用它, 类本身已无任何调用。
 *
 * 保留该文件是因为 `ToolCall` / `ToolResult` / `ContextModifier` /
 * `ToolExecutionPlan` / `ToolExecutionStats` 这几个接口被 7+ 个 runner 辅助
 * 工具文件(runnerToolResultFinalizeUtils / runnerToolTrackingUtils 等)依赖。
 * 删掉需要一次性改大量 import 路径, 折中只保留类型 re-export。
 *
 * 未来可选:把类型挪到 src/core/toolOrchestration/shared-types.ts 或
 * src/types/index.ts, 然后删本文件。
 */

// ════════════════════════════════════════════════════════════════════════════
// 类型定义(保留)
// ════════════════════════════════════════════════════════════════════════════

export interface ToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
  thoughtSignature?: string;
  __kimi_builtin?: boolean;
  __kimi_original_name?: string;
}

export interface ToolResult {
  id: string;
  name: string;
  output: string;
  success: boolean;
  executionTime?: number;
  blockedBy?: import('./toolOrchestration/types.js').BlockedBy;
  /** 给**用户**看的一句人话 (给模型的指令仍在 output 里)。没有就由 UI 按 blockedBy 兜底。 */
  userNotice?: string;
  contextModifier?: ContextModifier;
}

/**
 * @deprecated 见 ToolResult.contextModifier 注释。类型暂留防外部 import
 * 时 break, 但无运行时使用点。
 */
export interface ContextModifier {
  toolCallId: string;
  type: 'cwd_change' | 'env_change' | 'state_change';
  payload: Record<string, unknown>;
}

/**
 * @deprecated 原 ParallelToolExecutor.analyzePlan 的产出。其批次分组逻辑
 * 已由 runOrchestratedBatch 替代, 本类型无业务使用。
 */
export interface ToolExecutionPlan {
  parallel: ToolCall[];
  sequential: ToolCall[];
  totalTools: number;
  parallelCount: number;
  sequentialCount: number;
}

/**
 * 保留给 CLI_DEBUG_CONSOLE 下的性能事件(buildParallelExecutionStatsEvent),
 * runner 只填 totalTime, 其他字段保留默认 0/1 占位。
 */
export interface ToolExecutionStats {
  totalTime: number;
  parallelTime: number;
  sequentialTime: number;
  timeSaved: number;
  speedup: number;
}
