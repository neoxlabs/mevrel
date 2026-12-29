/**
 * F-11: Neox 自己 (统筹会话用的模型) 的用量并进 Director 用量表, 一处看全。
 *
 *   来源: 本机库 agent_turn_metrics (一轮一行: 模型调用次数 / tokens / 首个动作 / 墙钟 / 失败归因)
 *         + agent_tool_metrics (这一轮每个工具调用一行: 名字 / 成败 / 耗时)。核心的 TurnMetricsCollector 每轮结束落库,
 *         订阅 (Neox Cloud) 和自带 Key 都有 —— token_usage 表只记自带 Key, 不用它。
 *   转成账本记录的形状 (agentId = accountId = 'neox', vendor null), 汇总 / 明细 / 导出跟外部 Agent 走同一套。
 *
 *   口径: 库里的 input_tokens 是各家的 prompt_tokens —— OpenAI 系含缓存命中, Anthropic 系不含。
 *   Claude 模型或「缓存命中 > 输入」(只有不含的那种才会) 时把缓存加回去, 统一成账本的「输入含缓存」。
 *   一轮没报 token (输入输出都是 0) 记 null, 不拿 0 冒充。没有生成速度 / 模型时间 / 缓存写入 → null。
 */

import type { RunStep, UsageRecord } from './usageSummary.js';

/** agent_turn_metrics 的一行 (只列用到的列) */
export type TurnMetricRow = {
  id: string; timestamp: number; session_id?: string | null; turn_index?: number | null;
  provider?: string | null; model?: string | null; inferences?: number | null; turn_error?: string | null;
  ttfa_ms?: number | null; duration_ms?: number | null;
  input_tokens?: number | null; output_tokens?: number | null; cache_read_tokens?: number | null;
};
/** agent_tool_metrics 的一行 */
export type ToolMetricRow = {
  id: string; timestamp: number; session_id?: string | null; turn_index?: number | null;
  tool_name: string; success?: number | null; duration_ms?: number | null; error_kind?: string | null; failure_class?: string | null;
};

export const NEOX_ACCOUNT = 'neox';

const n = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const turnKey = (r: { session_id?: string | null; turn_index?: number | null; timestamp: number }) => `${r.session_id ?? ''}|${r.turn_index ?? ''}|${r.timestamp}`;
/** 工具行 id = `${turn 前缀}-t${序号}` —— 按序号排回调用顺序 */
const toolSeq = (id: string) => Number(/-t(\d+)$/.exec(id)?.[1] ?? 0);

/**
 * toolsComplete=false 表示工具行读到了上限: 比最早那条工具行还旧的轮次, 步骤记 null (不知道), 而不是「没调工具」。
 */
export function neoxRecords(turns: TurnMetricRow[], tools: ToolMetricRow[], opts: { toolsComplete?: boolean } = {}): UsageRecord[] {
  const byTurn = new Map<string, ToolMetricRow[]>();
  for (const t of tools) {
    const k = turnKey(t);
    const g = byTurn.get(k);
    if (g) g.push(t); else byTurn.set(k, [t]);
  }
  const oldestTool = opts.toolsComplete === false && tools.length ? Math.min(...tools.map((t) => t.timestamp)) : -Infinity;
  return turns.filter((r) => r && typeof r.timestamp === 'number').map((r): UsageRecord => {
    const dur = n(r.duration_ms);
    const rawIn = n(r.input_tokens) ?? 0;
    const out = n(r.output_tokens) ?? 0;
    const cached = n(r.cache_read_tokens) ?? 0;
    const reported = rawIn > 0 || out > 0;
    const excludesCache = /claude|anthropic/i.test(`${r.model ?? ''} ${r.provider ?? ''}`) || cached > rawIn;
    const input = reported ? (excludesCache ? rawIn + cached : rawIn) : null;
    const steps: RunStep[] | null = r.timestamp < oldestTool ? null
      : (byTurn.get(turnKey(r)) ?? []).sort((a, b) => toolSeq(a.id) - toolSeq(b.id)).map((t) => ({
        name: t.tool_name, ok: t.success !== 0, durationMs: n(t.duration_ms), failure: t.success === 0 ? (t.failure_class ?? t.error_kind ?? null) : null,
      }));
    return {
      v: 1, id: `neox-${r.id}`, at: dur != null ? r.timestamp - dur : r.timestamp, endedAt: r.timestamp,
      agentId: NEOX_ACCOUNT, vendor: null, accountId: NEOX_ACCOUNT, cliVersion: null,
      ok: !r.turn_error, error: r.turn_error || null,
      ...(r.provider ? { meta: { channel: r.provider } } : {}),
      usage: {
        input, cachedInput: reported ? cached : null, cacheCreation: null, output: reported ? out : null, reasoning: null, reasoningInOutput: null,
        cacheHitRate: input ? cached / input : null,
        ttftMs: n(r.ttfa_ms), ttftSource: n(r.ttfa_ms) != null ? 'events' : null,
        durationMs: dur, modelMs: null, decodeTokPerSec: null, model: r.model || null, turns: n(r.inferences),
        reportedCostUsd: null, rateLimits: null, resumeId: null,
      },
      steps,
    };
  });
}
