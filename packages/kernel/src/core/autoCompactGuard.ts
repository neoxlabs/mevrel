
import { cliLogger } from '../platform/cliLogger.js';
import { createSessionScopedStore } from './sessionScope.js';

// ============================================================================
// 常量
// ============================================================================

/* 三个常量与公式本身在 autoCompactThreshold.ts (纯函数, 界面也用同一份) */
import { RESERVED_TOKENS_FOR_SUMMARY, autoCompactThresholdFor } from './autoCompactThreshold.js';



/** 摘要产物上限 — 4 类内容各 1500 token */
export const SUMMARY_OUTPUT_CAP_TOKENS = 6_000;
/** 压缩后回灌上限 (最近文件 / 技能)。未完成状态不吃这份预算, 它永远回灌。 */
export const REINJECT_BUDGET_TOKENS = 8_000;
/** 尾部保护 (第 1 轮)。收敛循环里逐轮减半 → 0。 */
export const TAIL_PROTECT_TOKENS = 8_000;
/** 摘要收敛最多跑几轮 */
export const MAX_SUMMARY_ROUNDS = 3;
/** 单轮净收益低于这个比例就停 — 再摘也榨不出东西了 */
export const MIN_ROUND_GAIN_RATIO = 0.05;
export const FALLBACK_FIXED_OVERHEAD = 18_000;
/** 轻量线 = 窗口 × 此比例。到这条线就做无损节约(去重/裁超长), 不烧 LLM。 */
export const LIGHT_LINE_RATIO = 0.6;
export const LIGHT_LINE_MAX_TOKENS = 128_000;
/** 轻量清理之后, 要再长这么多才清下一次 —— 每清一次都改写历史、打穿一次前缀缓存,
 *  所以不能每涨一点就清。取 min(此值, 窗口 10%), 小窗口模型不受影响。 */
export const LIGHT_RETRIM_GROWTH_TOKENS = 48_000;

/** Token 警告阈值缓冲 */
const WARNING_THRESHOLD_BUFFER = 20_000;

/** 手动压缩最小余量 */
const MANUAL_COMPACT_BUFFER = 3_000;

/** 手动 /compact 最低可压门槛 (绝对 token) — 1M 窗口下 % 阈值太高测不了.
 *  8K: 状态栏 ctx 常含 cache-read, 看起来 20K 但 memory 估算更低; 20K 门槛会误拒. */
const MANUAL_COMPACT_MIN_TOKENS = 8_000;

/** 最大连续失败次数（触发熔断） */
const MAX_CONSECUTIVE_FAILURES = 3;

const CIRCUIT_COOLDOWN_MS = 3 * 60_000;

// ============================================================================
// 查询源类型（用于递归保护）
// ============================================================================

/** 被阻止 auto-compact 的查询源 */
const BLOCKED_QUERY_SOURCES = new Set([
  'compact',
  'session_memory',
  'context_collapse',
  'tool_summary',
]);

// ============================================================================
// Circuit Breaker 状态
// ============================================================================

export interface AutoCompactState {
  /** 连续失败次数 */
  consecutiveFailures: number;
  /** 是否已熔断 */
  circuitOpen: boolean;
  /** 最后一次压缩尝试时间 */
  lastAttemptAt: number;
  /** 最后一次成功时间 */
  lastSuccessAt: number;
  /** 是否正在执行压缩（递归锁） */
  isCompacting: boolean;
  /** 总压缩次数 */
  totalAttempts: number;
  /** 总成功次数 */
  totalSuccesses: number;
  /** 最近一次压缩什么都没做的原因 —— 手动 /compact 要照实告诉用户, 不能一律说"无需压缩" */
  lastSkip?: CompactSkip;
}

export type CompactSkipReason = 'busy' | 'too_small' | 'no_gain' | 'summary_failed' | 'breaker' | 'other';
export interface CompactSkip { reason: CompactSkipReason; detail: string; at: number }

export function recordCompactSkip(reason: CompactSkipReason, detail: string): void {
  state().lastSkip = { reason, detail, at: Date.now() };
}

export function clearCompactSkip(): void {
  state().lastSkip = undefined;
}

/** 最近一次压缩什么都没做的原因 (本会话)。 */
export function getLastCompactSkip(): CompactSkip | undefined {
  return state().lastSkip;
}

export async function waitForCompactionIdle(timeoutMs: number, pollMs = 250): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (state().isCompacting) {
    if (Date.now() > deadline) return false;
    await new Promise((r) => setTimeout(r, pollMs));
  }
  return true;
}

const stateStore = createSessionScopedStore<AutoCompactState>(createInitialState, { inherit: false });

/** 本会话的熔断器状态。对象是就地改的, 所以拿到引用直接改字段即可。 */
function state(): AutoCompactState {
  return stateStore.get();
}

function createInitialState(): AutoCompactState {
  return {
    consecutiveFailures: 0,
    circuitOpen: false,
    lastAttemptAt: 0,
    lastSuccessAt: 0,
    isCompacting: false,
    totalAttempts: 0,
    totalSuccesses: 0,
  };
}

// ============================================================================
// 动态阈值计算
// ============================================================================

/**
 * 计算有效 context window（扣除摘要预留）
 */
export function getEffectiveContextWindow(contextWindow: number): number {
  if (contextWindow <= 0) return 0;
  return Math.max(0, contextWindow - RESERVED_TOKENS_FOR_SUMMARY);
}

/**
 * 计算 auto-compact 触发阈值
 *
 * 公式: effectiveContextWindow - AUTOCOMPACT_BUFFER_TOKENS
 * 支持 NEOX_AUTOCOMPACT_PCT 环境变量覆盖（0-100 百分比）
 */
export function getAutoCompactThreshold(contextWindow: number): number {
  /* 公式 (两条规则取更早触发的: 有效窗口 − 13K / 窗口 × 0.85; 窗口太小退回 60%; 「占用达到 N%」覆盖)
   * 在 autoCompactThreshold.ts, 界面画「距自动压缩」也用它。这里只多读一个环境变量。 */
  const raw = process.env.NEOX_AUTOCOMPACT_PCT;
  const pct = raw ? parseInt(raw, 10) : NaN;
  return autoCompactThresholdFor(contextWindow, Number.isNaN(pct) ? null : pct);
}

export function resolveAutoCompactTriggerTokens(options: {
  contextWindow?: number;
  maxInputTokens?: number;
  overrideRatio?: number;
}): number {
  const { contextWindow, maxInputTokens, overrideRatio } = options;

  if (contextWindow && contextWindow > 0) {
    const base = getAutoCompactThreshold(contextWindow);
    if (overrideRatio && overrideRatio > 0 && overrideRatio <= 1) {
      return Math.min(base, Math.floor(contextWindow * overrideRatio));
    }
    return base;
  }

  /* 没有 contextWindow (provider 没报窗口) → 退回 maxInputTokens 口径。
     此时 shouldAutoCompact 因 contextWindow 缺失被整段跳过, 由这里独立守门。 */
  if (maxInputTokens && maxInputTokens > 0) {
    const ratio = overrideRatio && overrideRatio > 0 && overrideRatio <= 1 ? overrideRatio : 0.9;
    return Math.floor(maxInputTokens * ratio);
  }

  return 0;
}

export interface TokenScale {
  fixedOverhead: number;
  /** 消息估算的低估修正系数, 夹在 [1,4] */
  errorFactor: number;
  /** 是否有真实样本 (没有则两个值都是兜底, 判定要更保守) */
  measured: boolean;
  toReal(raw: number): number;
  toRaw(real: number): number;
}

export function resolveTokenScale(
  measured: number,
  estimateAtMeasurement: number,
  fixedOverheadSample?: number,
): TokenScale {
  const hasSample = measured > 0 && estimateAtMeasurement > 0;
  const fixedOverhead = fixedOverheadSample && fixedOverheadSample > 0
    ? fixedOverheadSample
    : hasSample
      ? Math.max(0, measured - estimateAtMeasurement)
      : FALLBACK_FIXED_OVERHEAD;
  /* 扣掉前缀之后剩下的才是"消息部分被低估了多少" */
  const errorFactor = hasSample
    ? Math.min(4, Math.max(1, (measured - fixedOverhead) / estimateAtMeasurement))
    : 1;
  return {
    fixedOverhead,
    errorFactor,
    measured: hasSample,
    toReal: (raw: number) => Math.round(fixedOverhead + Math.max(0, raw) * errorFactor),
    toRaw: (real: number) => Math.max(0, Math.round((real - fixedOverhead) / errorFactor)),
  };
}

/** 压缩计划 —— 三条线 + 落点, 由 resolveCompactionPlan 一次算全。 */
export interface CompactionPlan {
  /** 到这条线做无损节约 (去重 / 裁超长), 不烧 LLM */
  lightLine: number;
  /** 到这条线做摘要压缩 */
  triggerLine: number;
  /** 目标落点 (real 口径) = 前缀 + 摘要 + 回灌 + 尾部保护 */
  targetTotal: number;
  /** 目标落点里"消息"那部分 (raw 口径) —— 传给摘要器的预算 */
  targetMessagesRaw: number;
  /** 尾部保护 (raw 口径), 收敛循环逐轮减半 */
  tailProtectRaw: number;
  scale: TokenScale;
}

export function resolveCompactionPlan(options: {
  contextWindow?: number;
  maxInputTokens?: number;
  overrideRatio?: number;
  scale: TokenScale;
}): CompactionPlan {
  const { contextWindow, maxInputTokens, overrideRatio, scale } = options;
  const triggerLine = resolveAutoCompactTriggerTokens({ contextWindow, maxInputTokens, overrideRatio });
  const lightLine = Math.min(
    contextWindow && contextWindow > 0 ? Math.floor(contextWindow * LIGHT_LINE_RATIO) : Number.POSITIVE_INFINITY,
    Math.floor(triggerLine * LIGHT_LINE_RATIO),
    LIGHT_LINE_MAX_TOKENS,
  );

  /* 落点四项全是绝对值, 跟窗口无关 —— 这就是"1M 和 200K 压完剩一样多"的来源 */
  const targetTotal = scale.fixedOverhead
    + SUMMARY_OUTPUT_CAP_TOKENS
    + REINJECT_BUDGET_TOKENS
    + TAIL_PROTECT_TOKENS;

  return {
    lightLine,
    triggerLine,
    targetTotal,
    targetMessagesRaw: Math.max(2_000, scale.toRaw(targetTotal)),
    tailProtectRaw: Math.max(1_000, scale.toRaw(scale.fixedOverhead + TAIL_PROTECT_TOKENS)),
    scale,
  };
}

export function calibrateEstimatedTokens(
  rawEstimate: number,
  measured: number,
  estimateAtMeasurement: number,
): number {
  /* 没有配对样本 → 原样返回, 退化成旧行为 (绝不会比不校准更差) */
  if (measured <= 0 || estimateAtMeasurement <= 0) return rawEstimate;
  const ratio = Math.min(4, Math.max(1, measured / estimateAtMeasurement));
  const delta = rawEstimate - estimateAtMeasurement;
  return Math.max(rawEstimate, Math.round(measured + delta * ratio));
}

/**
 * 计算 token 警告状态
 */
export interface TokenWarningState {
  /** 剩余百分比 */
  percentLeft: number;
  /** 是否超过警告阈值 */
  isAboveWarningThreshold: boolean;
  /** 是否超过错误阈值 */
  isAboveErrorThreshold: boolean;
  /** 是否超过 auto-compact 阈值 */
  isAboveAutoCompactThreshold: boolean;
  /** 是否达到阻塞限制 */
  isAtBlockingLimit: boolean;
}

export function calculateTokenWarningState(
  tokenUsage: number,
  contextWindow: number,
): TokenWarningState {
  const effective = getEffectiveContextWindow(contextWindow);
  const threshold = getAutoCompactThreshold(contextWindow);

  const warningThreshold = threshold - WARNING_THRESHOLD_BUFFER;
  const errorThreshold = threshold - WARNING_THRESHOLD_BUFFER;
  const blockingLimit = effective - MANUAL_COMPACT_BUFFER;

  const percentLeft = effective > 0
    ? Math.max(0, ((effective - tokenUsage) / effective) * 100)
    : 0;

  return {
    percentLeft,
    isAboveWarningThreshold: tokenUsage >= warningThreshold,
    isAboveErrorThreshold: tokenUsage >= errorThreshold,
    isAboveAutoCompactThreshold: tokenUsage >= threshold,
    isAtBlockingLimit: tokenUsage >= blockingLimit,
  };
}

// ============================================================================
// 核心守卫逻辑
// ============================================================================

export interface ShouldAutoCompactResult {
  should: boolean;
  reason: string;
}

/**
 * 判断是否应该触发 auto-compact
 *
 * 检查顺序：
 * 1. 递归保护（正在压缩或被阻止的查询源）
 * 2. 熔断检查（连续失败过多）
 * 3. 阈值检查（token 使用量是否超过阈值）
 */
export function shouldAutoCompact(
  tokenUsage: number,
  contextWindow: number,
  querySource?: string,
  /* 用户显式配的 compressionThreshold (0..1)。必须跟 runner 的预门禁同口径,
     否则 override 调低后 runner 放行、guard 仍拦 → 死区原样复活。 */
  overrideRatio?: number,
): ShouldAutoCompactResult {
  // 1. 递归保护：正在压缩中
  if (state().isCompacting) {
    return { should: false, reason: 'already compacting (recursion guard)' };
  }

  // 2. 递归保护：被阻止的查询源
  if (querySource && BLOCKED_QUERY_SOURCES.has(querySource)) {
    return { should: false, reason: `blocked query source: ${querySource}` };
  }

  // 3. 阈值检查 — 走唯一真源, 跟 runner 预门禁同一个数
  const threshold = resolveAutoCompactTriggerTokens({ contextWindow, overrideRatio });
  if (threshold <= 0) {
    return { should: false, reason: 'no valid threshold (contextWindow too small)' };
  }

  /* 4. 熔断检查 —— 放在阈值之后, 且有两条出口(见 CIRCUIT_COOLDOWN_MS 注释):
   *   ① 半开: 冷却期满放行一次尝试
   *   ② 溢出旁路: 已经涨过有效窗口了, 再拦就是**必定** context_length_exceeded,
   *      "白试一次压缩" 严格优于 "保证撞墙" —— 熔断器不该保护到这一步。 */
  if (state().circuitOpen) {
    const cooledDown = Date.now() - state().lastAttemptAt >= CIRCUIT_COOLDOWN_MS;
    const overflowing = contextWindow > 0 && tokenUsage >= getEffectiveContextWindow(contextWindow);
    if (!cooledDown && !overflowing) {
      return {
        should: false,
        reason: `circuit breaker open (${state().consecutiveFailures} consecutive failures)`,
      };
    }
    cliLogger.warn('AutoCompactGuard',
      `Circuit breaker half-open (${cooledDown ? 'cooldown elapsed' : 'context overflowing'}) — retrying compaction`);
  }

  if (tokenUsage < threshold) {
    return { should: false, reason: `below threshold (${tokenUsage} < ${threshold})` };
  }

  return { should: true, reason: `above threshold (${tokenUsage} >= ${threshold})` };
}

/**
 * 手动 /compact 是否值得跑。
 * 不走 auto 的 %-of-window 阈值 (1M 窗下 ~967K 才触发, 测不了)。
 * 默认 memory ≥ 8K 就允许; NEOX_MANUAL_COMPACT_MIN_TOKENS 可覆盖。
 * 注意: 状态栏 ctx 常含 cache-read, 数字会大于 memory 估算。
 */
export function shouldManualCompact(tokenUsage: number): ShouldAutoCompactResult {
  if (state().isCompacting) {
    return { should: false, reason: 'already compacting (recursion guard)' };
  }
  const min = getManualCompactMinTokens();
  if (tokenUsage < min) {
    return { should: false, reason: `below manual min (${tokenUsage} < ${min})` };
  }
  return { should: true, reason: `manual ok (${tokenUsage} >= ${min})` };
}

/** 手动压缩最低 memory token 门槛 (可被 NEOX_MANUAL_COMPACT_MIN_TOKENS 覆盖) */
export function getManualCompactMinTokens(): number {
  const n = Number(process.env.NEOX_MANUAL_COMPACT_MIN_TOKENS);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : MANUAL_COMPACT_MIN_TOKENS;
}

/**
 * 标记开始压缩（获取递归锁）
 * @returns 是否成功获取锁（false = 已在压缩中）
 */
export function acquireCompactLock(): boolean {
  if (state().isCompacting) return false;
  state().isCompacting = true;
  state().lastAttemptAt = Date.now();
  state().totalAttempts++;
  return true;
}

/**
 * 标记压缩成功完成
 */
export function recordCompactSuccess(): void {
  state().isCompacting = false;
  state().consecutiveFailures = 0;
  state().circuitOpen = false;
  state().lastSuccessAt = Date.now();
  state().totalSuccesses++;

  cliLogger.debug('AutoCompactGuard', 'Compact succeeded, circuit breaker reset');
}

/**
 * 标记压缩失败
 */
export function recordCompactFailure(error?: Error): void {
  state().isCompacting = false;
  state().consecutiveFailures++;

  if (state().consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
    state().circuitOpen = true;
    cliLogger.warn('AutoCompactGuard',
      `Circuit breaker OPEN: ${state().consecutiveFailures} consecutive failures. ` +
      `Auto-compact disabled until manual reset. Last error: ${error?.message ?? 'unknown'}`,
    );
  } else {
    cliLogger.warn('AutoCompactGuard',
      `Compact failed (${state().consecutiveFailures}/${MAX_CONSECUTIVE_FAILURES}). ` +
      `Error: ${error?.message ?? 'unknown'}`,
    );
  }
}

/**
 * 释放压缩锁（异常路径使用，正常用 recordSuccess/Failure）
 */
/** True while a compaction holds the lock. Callers check it first: a compaction refused
 * because another one is running did not find "nothing to compact". */
export function isCompactionInProgress(): boolean {
  return state().isCompacting;
}

export function releaseCompactLock(): void {
  state().isCompacting = false;
}

/**
 * 手动重置熔断器（用户明确要求重试时）
 */
export function resetCircuitBreaker(): void {
  state().consecutiveFailures = 0;
  state().circuitOpen = false;
  cliLogger.info('AutoCompactGuard', 'Circuit breaker manually reset');
}

/**
 * 获取当前状态快照（诊断用）
 */
export function getAutoCompactState(): Readonly<AutoCompactState> {
  return { ...state() };
}

/**
 * 完全重置状态（测试用 / 会话重置）
 */
export function resetAutoCompactState(): void {
  stateStore.clearAll();
}
