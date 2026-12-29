
/** 压缩摘要预留 token 数 */
export const RESERVED_TOKENS_FOR_SUMMARY = 20_000;
/** 自动压缩缓冲区 token 数 (在阈值之上再留 buffer) */
export const AUTOCOMPACT_BUFFER_TOKENS = 13_000;
/** 默认触发比例上限 (作用于完整窗口, 跟设置页「上下文占用达到 N%」同口径) */
export const DEFAULT_MAX_TRIGGER_RATIO = 0.85;
export const DEFAULT_MAX_TRIGGER_TOKENS = 200_000;

/**
 * @param pctOverride 设置页 / NEOX_AUTOCOMPACT_PCT 给的「占用达到 N%」(1-100), 不给 = 默认规则
 */
export function autoCompactThresholdFor(contextWindow: number, pctOverride?: number | null): number {
  if (!(contextWindow > 0)) return 0;
  const effective = Math.max(0, contextWindow - RESERVED_TOKENS_FOR_SUMMARY);
  if (effective <= 0) return Math.floor(contextWindow * 0.6);
  const calculated = Math.min(effective - AUTOCOMPACT_BUFFER_TOKENS, Math.floor(contextWindow * DEFAULT_MAX_TRIGGER_RATIO));
  const floorForSmallWindow = calculated > 0 ? calculated : Math.floor(contextWindow * 0.6);
  if (pctOverride != null && Number.isFinite(pctOverride) && pctOverride > 0 && pctOverride <= 100) {
    return Math.max(0, Math.min(floorForSmallWindow, Math.floor(contextWindow * (pctOverride / 100))));
  }
  return Math.max(0, Math.min(floorForSmallWindow, DEFAULT_MAX_TRIGGER_TOKENS));
}
