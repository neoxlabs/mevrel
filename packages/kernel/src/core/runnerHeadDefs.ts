
import type { StreamRetryStreamEvent, StreamRecoveredStreamEvent } from '../types/index.js';

export const DEFAULT_TAIL_TOKEN_BUDGET = 20_000;

export type WebSearchProviderEvent = {
  type: 'web_search_event';
  webSearchId?: string;
  webSearchQuery?: string;
  webSearchStatus?: 'searching' | 'completed';
  webSearchResults?: unknown[];
};

export type ToolCallDeltaLike = {
  index: number;
  id?: string;
  function?: {
    name?: string;
    arguments?: string;
  };
  thoughtSignature?: string;
  __kimi_builtin?: boolean;
  __kimi_original_name?: string;
};

export function isStreamRetryChunk(chunk: unknown): chunk is StreamRetryStreamEvent {
  return !!chunk && typeof chunk === 'object' && (chunk as { type?: string }).type === 'stream_retry';
}

export function isStreamRecoveredChunk(chunk: unknown): chunk is StreamRecoveredStreamEvent {
  return !!chunk && typeof chunk === 'object' && (chunk as { type?: string }).type === 'stream_recovered';
}

export function isWebSearchProviderEvent(chunk: unknown): chunk is WebSearchProviderEvent {
  return !!chunk && typeof chunk === 'object' && (chunk as { type?: string }).type === 'web_search_event';
}


/** microCompact 时间衰减轮数 — 超过这么多轮的旧 tool result 在压缩时直接清掉。
 *  只在真触发压缩时生效 (不提前改写历史, 不打穿前缀缓存)。
 *  microCompact.ts 注释推荐 15-20; 取 18。 */
export const AUTO_COMPACT_MAX_TURN_AGE = 18;

/** 压缩空转后, 上下文需再增长这么多 token 才值得重试 (防每轮空转刷屏)。 */
export const COMPACT_RETRY_GROWTH_TOKENS = 5_000;

export const COMPACT_GATE_LOG_FRACTION = 0.7;
/* 外层门禁整段跳过时拿不到阈值 (那正是问题所在), 只能用消息条数兜底。
 * 这条是真警告 —— 它意味着长任务治理整体失效。 */
export const COMPACT_GATE_MSG_FLOOR = 30;

export type ToolOutcomeStatus = 'success' | 'error' | 'already_done';

export interface ToolOutcomeSnapshot {
  iteration: number;
  name: string;
  status: ToolOutcomeStatus;
  executionTime: number;
}
