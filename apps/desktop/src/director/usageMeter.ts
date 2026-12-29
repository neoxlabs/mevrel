
import { createStreamParser } from '../plugins/externalAgent/streamParsers.js';

export type RateLimitWindow = { usedPercent: number; windowMinutes: number | null; resetsAt: number | null };

export type RateLimitInfo = {
  /** claude-local-estimate = 没有新鲜的 rate_limit_event, 由本机会话记录 + 套餐表估出来的 (claudeLocalUsage.ts) */
  /** claude-oauth-usage = 11-28 用户开了「现查额度」, 问 Anthropic 用量接口拿到的 (claudeLiveUsage.ts) */
  source: 'codex-token-count' | 'claude-rate-limit-event' | 'claude-local-estimate' | 'claude-oauth-usage';
  primary: RateLimitWindow | null;
  secondary: RateLimitWindow | null;
  planType: string | null;
  limitId: string | null;
  /** 撞线类型 (Codex rate_limit_reached_type) / Claude 的 status */
  reached: string | null;
  credits: { hasCredits: boolean; unlimited: boolean; balance: string | null } | null;
  /**
   * Claude 订阅窗口用完后的「额外用量」(组织按量扣钱, A-15): using = 这会儿正在花额外用量;
   *   status / disabledReason 照 rate_limit_info.overageStatus / overageDisabledReason 原样。没报就不带。
   */
  overage?: { status: string | null; using: boolean; disabledReason: string | null; resetsAt: number | null } | null;
  /** 观察到的时刻 (ms) */
  at: number;
};

export type RunUsage = {
  input: number | null;
  cachedInput: number | null;
  cacheCreation: number | null;
  output: number | null;
  reasoning: number | null;
  reasoningInOutput: boolean | null;
  cacheHitRate: number | null;
  ttftMs: number | null;
  ttftSource: 'reported' | 'events' | null;
  durationMs: number | null;
  /** 模型在算的时间 (总耗时减工具时间, 或 CLI 自报) */
  modelMs: number | null;
  decodeTokPerSec: number | null;
  model: string | null;
  turns: number | null;
  /** CLI 自己算的钱 (Claude total_cost_usd); 订阅下只是参考 */
  reportedCostUsd: number | null;
  rateLimits: RateLimitInfo | null;
  resumeId: string | null;
};

export type UsageMeter = {
  feed(line: string, at: number): void;
  /** 事后补进来的额度 (Codex 从会话日志读的) */
  setRateLimits(r: RateLimitInfo | null): void;
  /** 事后补进来的累计 token (会话日志里的 token_count 比 exec 输出更全时) */
  setTotals(t: Partial<Pick<RunUsage, 'input' | 'cachedInput' | 'output' | 'reasoning' | 'model'>>): void;
  readonly resumeId: string | null;
  finish(endedAt: number): RunUsage;
};

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const firstNum = (...vs: unknown[]): number | null => { for (const v of vs) { const n = num(v); if (n !== null) return n; } return null; };

function safeJson(line: string): any {
  const t = line.trim();
  if (!t.startsWith('{')) return null;
  try { return JSON.parse(t); } catch { return null; }
}

/** Codex 的 RateLimitSnapshot (protocol.rs) → 我们的; resets_at 是 unix 秒 */
export function parseCodexRateLimits(rl: unknown, at: number): RateLimitInfo | null {
  if (!rl || typeof rl !== 'object') return null;
  const o = rl as Record<string, any>;
  const win = (w: any): RateLimitWindow | null => {
    if (!w || typeof w !== 'object') return null;
    const used = num(w.used_percent);
    if (used === null) return null;
    const resets = num(w.resets_at);
    return { usedPercent: Math.max(0, Math.min(100, used)), windowMinutes: num(w.window_minutes), resetsAt: resets === null ? null : resets * 1000 };
  };
  const primary = win(o.primary);
  const secondary = win(o.secondary);
  if (!primary && !secondary && !o.credits) return null;
  const c = o.credits && typeof o.credits === 'object' ? o.credits : null;
  return {
    source: 'codex-token-count', primary, secondary,
    planType: typeof o.plan_type === 'string' ? o.plan_type : null,
    limitId: typeof o.limit_id === 'string' ? o.limit_id : null,
    reached: typeof o.rate_limit_reached_type === 'string' ? o.rate_limit_reached_type : null,
    credits: c ? { hasCredits: c.has_credits === true, unlimited: c.unlimited === true, balance: typeof c.balance === 'string' ? c.balance : null } : null,
    at,
  };
}

export function parseClaudeRateLimitEvent(ev: any, at: number, prev: RateLimitInfo | null): RateLimitInfo | null {
  const info = ev?.rate_limit_info ?? ev?.rateLimitInfo ?? ev;
  if (!info || typeof info !== 'object') return prev;
  const status = typeof info.status === 'string' ? info.status : null;
  const util = firstNum(info.utilization, info.usedPercent, info.used_percent);
  const resets = firstNum(info.resetsAt, info.resets_at);
  const kind = String(info.rateLimitType ?? info.rate_limit_type ?? '');
  const ms = (t: number | null) => (t === null ? null : t < 1e12 ? t * 1000 : t);
  const isOverage = kind === 'overage';
  const weekly = /seven_day|week/.test(kind);
  const scoped = /^seven_day_/.test(kind);
  const used = util !== null ? Math.max(0, Math.min(100, util <= 1 ? util * 100 : util)) : status === 'rejected' && kind && !isOverage ? 100 : null;
  const window: RateLimitWindow | null = used === null || isOverage ? null : {
    usedPercent: used,
    windowMinutes: /five_hour|5h/.test(kind) ? 300 : weekly ? 10080 : null,
    resetsAt: ms(resets),
  };
  const base: RateLimitInfo = prev ?? { source: 'claude-rate-limit-event', primary: null, secondary: null, planType: null, limitId: null, reached: null, credits: null, at };
  const next: RateLimitInfo = { ...base, at, ...(kind ? { limitId: kind } : {}) };
  if (window) {
    if (!weekly) next.primary = window;
    else if (!scoped || !base.secondary || window.usedPercent >= base.secondary.usedPercent) next.secondary = window;
  }
  /* 状态: 最近一条说了算; allowed = 没事 (不留着上一条的 rejected)。overage 那条的 status 说的是额外用量, 不是订阅窗口 */
  if (status && !isOverage) next.reached = status === 'allowed' ? null : status;
  const hasOverage = info.overageStatus !== undefined || info.isUsingOverage !== undefined || info.overageDisabledReason !== undefined || isOverage;
  if (hasOverage) {
    next.overage = {
      status: typeof info.overageStatus === 'string' ? info.overageStatus : isOverage ? status : base.overage?.status ?? null,
      using: info.isUsingOverage === true,
      disabledReason: typeof info.overageDisabledReason === 'string' ? info.overageDisabledReason : null,
      resetsAt: ms(firstNum(info.overageResetsAt)) ?? (isOverage ? ms(resets) : null),
    };
  }
  return next;
}

/**
 * Claude result 的 model_usage_since_last_result / modelUsage ({模型: {inputTokens, cacheReadInputTokens, cacheCreationInputTokens,
 *   outputTokens, thinkingTokens?, costUSD}}) 各模型相加。空对象 / 不是对象 → null (退回 usage)。
 */
export function claudeModelUsage(mu: unknown): { input: number; cw: number; cr: number; output: number; thinking: number | null; cost: number | null } | null {
  if (!mu || typeof mu !== 'object' || Array.isArray(mu)) return null;
  const rows = Object.values(mu as Record<string, any>).filter((r) => r && typeof r === 'object');
  if (!rows.length) return null;
  const sum = (k: string) => rows.reduce((a, r) => a + (num(r[k]) ?? 0), 0);
  const any = (k: string) => rows.some((r) => num(r[k]) !== null);
  return {
    input: sum('inputTokens'), cw: sum('cacheCreationInputTokens'), cr: sum('cacheReadInputTokens'), output: sum('outputTokens'),
    thinking: any('thinkingTokens') ? sum('thinkingTokens') : null,
    cost: any('costUSD') ? sum('costUSD') : null,
  };
}

/** Gemini / agy 的 usage, 多认几种写法 (文档是 snake_case, Gemini API 是 *TokenCount) */
export function normalizeGeminiUsage(u: any): { input: number | null; cached: number | null; output: number | null; reasoning: number | null } | null {
  if (!u || typeof u !== 'object') return null;
  const native = firstNum(u.input_tokens, u.inputTokens, u.prompt_tokens);
  const promptCount = firstNum(u.promptTokenCount);
  const output = firstNum(u.output_tokens, u.outputTokens, u.candidates_tokens, u.candidatesTokenCount);
  const reasoning = firstNum(u.thinking_tokens, u.thinkingTokens, u.thoughts_tokens, u.thoughtsTokenCount, u.reasoning_tokens);
  const cached = firstNum(u.cache_read_tokens, u.cacheReadTokens, u.cached_tokens, u.cachedContentTokenCount);
  if (native === null && promptCount === null && output === null && reasoning === null && cached === null) return null;
  const input = native !== null ? native + (cached ?? 0) : promptCount;
  return { input, cached, output, reasoning };
}

/** 工具区间取并集的总长 */
function unionMs(intervals: Array<[number, number]>): number {
  const sorted = intervals.filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0]);
  let total = 0;
  let cur: [number, number] | null = null;
  for (const [a, b] of sorted) {
    if (!cur || a > cur[1]) { if (cur) total += cur[1] - cur[0]; cur = [a, b]; }
    else cur[1] = Math.max(cur[1], b);
  }
  if (cur) total += cur[1] - cur[0];
  return total;
}

type State = {
  input: number | null; cached: number | null; creation: number | null; output: number | null; reasoning: number | null;
  reasoningInOutput: boolean | null;
  t0: number | null; firstOutputAt: number | null;
  open: Map<string, number>; intervals: Array<[number, number]>;
  reportedTtft: number | null; reportedDuration: number | null; reportedModelMs: number | null;
  model: string | null; turns: number | null; cost: number | null;
  rateLimits: RateLimitInfo | null; resumeId: string | null;
};

const CODEX_TOOL_ITEM = /command_execution|file_change|mcp_tool_call|web_search|patch/;

export function createUsageMeter(format: string, startedAt: number): UsageMeter {
  const s: State = {
    input: null, cached: null, creation: null, output: null, reasoning: null, reasoningInOutput: null,
    t0: null, firstOutputAt: null, open: new Map(), intervals: [],
    reportedTtft: null, reportedDuration: null, reportedModelMs: null,
    model: null, turns: null, cost: null, rateLimits: null, resumeId: null,
  };
  const firstOutput = (at: number) => { if (s.firstOutputAt === null) s.firstOutputAt = at; };
  const openTool = (id: string | undefined, at: number) => { if (id) s.open.set(id, at); };
  const closeTool = (id: string | undefined, at: number, durMs?: number | null) => {
    const start = id ? s.open.get(id) : undefined;
    if (id) s.open.delete(id);
    if (start !== undefined) s.intervals.push([start, at]);
    else if (durMs && durMs > 0) s.intervals.push([at - durMs, at]);
  };

  const feedCodex = (ev: any, at: number) => {
    if (ev.type === 'thread.started' && typeof ev.thread_id === 'string') { s.resumeId = ev.thread_id; return; }
    if (ev.type === 'turn.started') { if (s.t0 === null) s.t0 = at; return; }
    if (ev.type === 'item.started' || ev.type === 'item.completed' || ev.type === 'item.updated') {
      firstOutput(at);
      const item = ev.item ?? {};
      if (CODEX_TOOL_ITEM.test(String(item.type ?? ''))) {
        if (ev.type === 'item.started') openTool(String(item.id), at);
        else if (ev.type === 'item.completed') closeTool(String(item.id), at);
      }
      return;
    }
    if (ev.type === 'turn.completed' && ev.usage) {
      /* exec 的 usage 是整个会话的累计 (usage_from_last_total), 多轮也取最后一条, 不相加 */
      const u = ev.usage;
      s.input = firstNum(u.input_tokens); s.cached = firstNum(u.cached_input_tokens); s.output = firstNum(u.output_tokens);
      s.reasoning = firstNum(u.reasoning_output_tokens);
      s.reasoningInOutput = true;
      s.turns = (s.turns ?? 0) + 1;
      return;
    }
    /* token_count: 会话日志形态 {type:event_msg,payload:{type:token_count}}、老 exec 的 {msg:{type:token_count}}、裸的 */
    const tc = ev.type === 'event_msg' && ev.payload?.type === 'token_count' ? ev.payload
      : ev.msg?.type === 'token_count' ? ev.msg
        : ev.type === 'token_count' ? ev : null;
    if (tc) {
      const total = tc.info?.total_token_usage;
      if (total) {
        s.input = firstNum(total.input_tokens); s.cached = firstNum(total.cached_input_tokens);
        s.output = firstNum(total.output_tokens); s.reasoning = firstNum(total.reasoning_output_tokens);
        s.reasoningInOutput = true;
      }
      const rl = parseCodexRateLimits(tc.rate_limits, at);
      if (rl) s.rateLimits = rl;
    }
  };

  /* Claude 没有 result 时的退路: 每条 assistant 消息的 usage (按消息 id 去重, 各项取最大) */
  const claudeMsgUsage = new Map<string, { input: number; cw: number; cr: number; output: number }>();
  /* model_usage_since_last_result 是「上一条 result 以来」, 多条 result 要相加 */
  let claudeSince: { input: number; cw: number; cr: number; output: number; thinking: number | null; cost: number | null } | null = null;
  const feedClaude = (ev: any, at: number) => {
    switch (ev.type) {
      case 'system':
        if (typeof ev.session_id === 'string') s.resumeId = ev.session_id;
        if (typeof ev.model === 'string') s.model = ev.model;
        if (s.t0 === null) s.t0 = at;
        return;
      case 'assistant': {
        firstOutput(at);
        if (typeof ev.message?.model === 'string') s.model = ev.message.model;
        for (const b of Array.isArray(ev.message?.content) ? ev.message.content : []) if (b?.type === 'tool_use') openTool(String(b.id), at);
        const u = ev.message?.usage;
        const id = typeof ev.message?.id === 'string' ? ev.message.id : null;
        if (id && u && typeof u === 'object' && ev.message?.model !== '<synthetic>') {
          const prev = claudeMsgUsage.get(id) ?? { input: 0, cw: 0, cr: 0, output: 0 };
          claudeMsgUsage.set(id, {
            input: Math.max(prev.input, num(u.input_tokens) ?? 0), cw: Math.max(prev.cw, num(u.cache_creation_input_tokens) ?? 0),
            cr: Math.max(prev.cr, num(u.cache_read_input_tokens) ?? 0), output: Math.max(prev.output, num(u.output_tokens) ?? 0),
          });
        }
        return;
      }
      case 'user':
        for (const b of Array.isArray(ev.message?.content) ? ev.message.content : []) if (b?.type === 'tool_result') closeTool(String(b.tool_use_id), at);
        return;
      case 'rate_limit_event':
        s.rateLimits = parseClaudeRateLimitEvent(ev, at, s.rateLimits);
        return;
      case 'result': {
        const since = claudeModelUsage(ev.model_usage_since_last_result);
        if (since) {
          const acc = claudeSince ?? { input: 0, cw: 0, cr: 0, output: 0, thinking: null, cost: null };
          acc.input += since.input; acc.cw += since.cw; acc.cr += since.cr; acc.output += since.output;
          if (since.thinking !== null) acc.thinking = (acc.thinking ?? 0) + since.thinking;
          if (since.cost !== null) acc.cost = (acc.cost ?? 0) + since.cost;
          claudeSince = acc;
          s.input = acc.input + acc.cw + acc.cr; s.cached = acc.cr; s.creation = acc.cw; s.output = acc.output;
          s.reasoning = acc.thinking ?? firstNum(ev.usage?.output_tokens_details?.thinking_tokens);
          s.cost = acc.cost ?? num(ev.total_cost_usd);
        } else {
          const u = ev.usage ?? {};
          const inTok = num(u.input_tokens);
          const cw = num(u.cache_creation_input_tokens);
          const cr = num(u.cache_read_input_tokens);
          if (inTok !== null || cw !== null || cr !== null) {
            s.input = (inTok ?? 0) + (cw ?? 0) + (cr ?? 0);
            s.cached = cr; s.creation = cw;
          }
          s.output = num(u.output_tokens);
          s.reasoning = firstNum(u.output_tokens_details?.thinking_tokens);
          s.cost = num(ev.total_cost_usd);
        }
        s.reasoningInOutput = true;
        s.reportedTtft = num(ev.ttft_ms);
        s.reportedDuration = num(ev.duration_ms);
        s.reportedModelMs = num(ev.duration_api_ms);
        s.turns = num(ev.num_turns);
        if (typeof ev.session_id === 'string') s.resumeId = ev.session_id;
        if (ev.modelUsage && typeof ev.modelUsage === 'object') {
          const models = Object.keys(ev.modelUsage);
          if (models.length === 1) s.model = models[0];
        }
        return;
      }
      default:
    }
  };

  /* agy: 事件名在 event (文档) 或 type; 负载包在同名字段里或直接平铺 —— 都认 */
  let agyStepUsage: { input: number; cached: number; output: number; reasoning: number } | null = null;
  const feedAgy = (ev: any, at: number) => {
    const kind = String(ev.event ?? ev.type ?? '').toLowerCase();
    if (kind === 'init') {
      if (typeof ev.conversation_id === 'string') s.resumeId = ev.conversation_id;
      const model = ev.init?.model ?? ev.model;
      if (typeof model === 'string') s.model = model;
      if (s.t0 === null) s.t0 = at;
      return;
    }
    if (kind === 'step_update' || kind === 'step') {
      const st = ev.step_update ?? ev.step ?? ev;
      const stepType = String(st.step_type ?? st.stepType ?? '').toLowerCase();
      if (stepType && stepType !== 'user_input') firstOutput(at);
      const state = String(st.state ?? '').toUpperCase();
      const id = st.step_index ?? st.stepIndex;
      if (stepType === 'tool') {
        if (state === 'ACTIVE') openTool(String(id), at);
        else if (state === 'DONE') closeTool(String(id), at, (num(st.duration_seconds) ?? 0) * 1000);
      }
      const u = normalizeGeminiUsage(st.usage);
      if (u) {
        agyStepUsage ??= { input: 0, cached: 0, output: 0, reasoning: 0 };
        agyStepUsage.input += u.input ?? 0; agyStepUsage.cached += u.cached ?? 0; agyStepUsage.output += u.output ?? 0; agyStepUsage.reasoning += u.reasoning ?? 0;
      }
      return;
    }
    if (kind === 'result') {
      const r = ev.result ?? ev;
      if (typeof r.conversation_id === 'string') s.resumeId = r.conversation_id;
      const u = normalizeGeminiUsage(r.usage);
      if (u) { s.input = u.input; s.cached = u.cached; s.output = u.output; s.reasoning = u.reasoning; s.reasoningInOutput = false; }
      const dur = num(r.duration_seconds);
      if (dur !== null) s.reportedDuration = dur * 1000;
      s.turns = num(r.num_turns);
    }
  };

  /* 其余几家: 借时间线解析器认出的 usage (它的 input 不含缓存读) */
  const generic = createStreamParser(format);
  const feedGeneric = (line: string, at: number) => {
    for (const ev of generic.feed(line)) {
      if (ev.resumeId) s.resumeId = ev.resumeId;
      /* 对面实际请求的模型 (审计: 渠道 / 本地代理可能换模型, 以 CLI 报的为准) */
      if (ev.model) s.model = ev.model;
      if (ev.text || ev.step) firstOutput(at);
      if (ev.step?.phase === 'start') openTool(ev.step.id, at);
      if (ev.step?.phase === 'end') closeTool(ev.step.id, at);
      if (ev.usage) {
        s.input = (s.input ?? 0) + ev.usage.input + ev.usage.cacheRead;
        s.cached = (s.cached ?? 0) + ev.usage.cacheRead;
        s.output = (s.output ?? 0) + ev.usage.output;
      }
    }
  };

  return {
    feed(line, at) {
      if (format === 'codex-json' || format === 'claude-stream-json' || format === 'agy-stream-json') {
        const ev = safeJson(line);
        if (!ev || typeof ev !== 'object') return;
        if (format === 'codex-json') feedCodex(ev, at);
        else if (format === 'claude-stream-json') feedClaude(ev, at);
        else feedAgy(ev, at);
        return;
      }
      feedGeneric(line, at);
    },
    setRateLimits(r) { if (r) s.rateLimits = r; },
    setTotals(t) {
      if (t.input !== undefined && t.input !== null) s.input = t.input;
      if (t.cachedInput !== undefined && t.cachedInput !== null) s.cached = t.cachedInput;
      if (t.output !== undefined && t.output !== null) s.output = t.output;
      if (t.reasoning !== undefined && t.reasoning !== null) { s.reasoning = t.reasoning; s.reasoningInOutput ??= true; }
      if (t.model) s.model = t.model;
    },
    get resumeId() { return s.resumeId; },
    finish(endedAt) {
      if (format === 'agy-stream-json' && s.input === null && s.output === null && agyStepUsage) {
        s.input = agyStepUsage.input; s.cached = agyStepUsage.cached; s.output = agyStepUsage.output; s.reasoning = agyStepUsage.reasoning; s.reasoningInOutput = false;
      }
      if (format === 'claude-stream-json' && s.input === null && s.output === null && claudeMsgUsage.size) {
        const t = [...claudeMsgUsage.values()].reduce((a, u) => ({ input: a.input + u.input, cw: a.cw + u.cw, cr: a.cr + u.cr, output: a.output + u.output }), { input: 0, cw: 0, cr: 0, output: 0 });
        s.input = t.input + t.cw + t.cr; s.cached = t.cr; s.creation = t.cw; s.output = t.output; s.reasoningInOutput = true;
      }
      /* 还开着的工具 (被中断) 算到结束 */
      for (const start of s.open.values()) s.intervals.push([start, endedAt]);
      s.open.clear();
      const durationMs = s.reportedDuration ?? Math.max(0, endedAt - startedAt);
      const ttftMs = s.reportedTtft ?? (s.firstOutputAt !== null ? Math.max(0, s.firstOutputAt - (s.t0 ?? startedAt)) : null);
      const toolMs = unionMs(s.intervals);
      const modelMs = s.reportedModelMs ?? (durationMs > 0 ? Math.max(0, durationMs - toolMs) : null);
      const generated = s.output === null ? null : s.output + (s.reasoningInOutput === false ? (s.reasoning ?? 0) : 0);
      const window = modelMs === null ? null : modelMs - (ttftMs !== null && ttftMs < modelMs ? ttftMs : 0);
      const decode = generated !== null && generated > 0 && window !== null && window >= 200 ? Math.round((generated / (window / 1000)) * 10) / 10 : null;
      const cacheHitRate = s.input && s.cached !== null ? Math.max(0, Math.min(1, s.cached / s.input)) : null;
      return {
        input: s.input, cachedInput: s.cached, cacheCreation: s.creation, output: s.output, reasoning: s.reasoning,
        reasoningInOutput: s.output === null && s.reasoning === null ? null : s.reasoningInOutput,
        cacheHitRate, ttftMs, ttftSource: s.reportedTtft !== null ? 'reported' : ttftMs !== null ? 'events' : null,
        durationMs, modelMs, decodeTokPerSec: decode, model: s.model, turns: s.turns, reportedCostUsd: s.cost,
        rateLimits: s.rateLimits, resumeId: s.resumeId,
      };
    },
  };
}
