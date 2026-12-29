/** One completed main-model request. inputTokens includes cache reads and writes;
 * it is neither billable (uncached) input nor the current context gauge. */
export interface RequestSpeed {
  outputTokens: number;
  elapsedMs: number;
  tokensPerSecond: number;
  includesReasoning: true;
}
export interface RequestMetrics {
  model?: string;
  completedAt?: number;
  cacheReadReported?: boolean;
  requestUsageMissing?: boolean;
  usageEstimated?: boolean;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  requestSpeed?: RequestSpeed;
}

const count = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x >= 0;
const positive = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x) && x > 0;
export const isRequestTime = (x: unknown): x is number => positive(x) && Number.isSafeInteger(x) && x <= 8.64e15;

export function requestCacheFraction(req: RequestMetrics | null | undefined): number | null {
  if (!req || req.requestUsageMissing || req.usageEstimated || req.cacheReadReported === false) return null;
  const { inputTokens: input, cacheReadTokens: read } = req;
  if (!count(input) || !input || !count(read) || read > input) return null;
  // Older releases filled absent cache measurements with zero. Their positive
  // counts remain usable, but a historical zero cannot establish a cache miss.
  if (read === 0 && req.cacheReadReported !== true) return null;
  return read / input;
}

export function formatCachePercent(fraction: number | null): string {
  if (fraction == null) return '—';
  const pct = Math.round(fraction * 1000) / 10;
  if (pct === 100 && fraction < 1) return '>99.9%';
  if (pct === 0 && fraction > 0) return '<0.1%';
  return `${pct}%`;
}

/** No guessed text length, total duration, UI paint rate or old turn-level generationMs. */
export function measuredRequestSpeed(req: RequestMetrics | null | undefined): RequestSpeed | null {
  if (!req || req.requestUsageMissing || req.usageEstimated || !isRequestTime(req.completedAt)) return null;
  const s = req.requestSpeed;
  if (!s || s.includesReasoning !== true || !count(s.outputTokens) || !s.outputTokens ||
      s.outputTokens !== req.outputTokens || !positive(s.elapsedMs) || !positive(s.tokensPerSecond)) return null;
  return s;
}

export function isMainRequestCompletion(event: RequestMetrics & {
  compacted?: boolean; sessionUsageOnly?: boolean; taskAgentId?: string;
}): boolean {
  return !event.compacted && !event.sessionUsageOnly && !event.taskAgentId &&
    (!event.usageEstimated || !!event.requestUsageMissing) && isRequestTime(event.completedAt);
}

/** Hydration, replay and a live completion can arrive in either order. Replace
 * atomically: combining one request's input with another's speed is meaningless. */
export function newestRequest<T extends RequestMetrics>(current?: T | null, incoming?: T | null): T | undefined {
  if (!incoming) return current ?? undefined;
  if (current && isRequestTime(current.completedAt) &&
      (!isRequestTime(incoming.completedAt) || current.completedAt > incoming.completedAt)) return current;
  return incoming;
}
