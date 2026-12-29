/**
 * 用量汇总 (F-02 / F-03 / F-04 / F-08 / F-09) —— Surface「订阅」页每张卡和明细表的数据。
 *
 *   只读本机账本, 纯函数。取不到的项是 null (界面显示「—」), 不编、不拿 0 冒充。
 *   折算 API 价走大脑 (商业版价表); 开源版没有大脑 → 金额 null。
 */

import { getDirectorBrain } from './brainSlot.js';
import type { LedgerRecord } from './ledger.js';
import type { RateLimitInfo } from './usageMeter.js';
import type { DirectorVendor } from './vendors.js';

export type UsageTotals = {
  runs: number;
  ok: number;
  input: number | null;
  cachedInput: number | null;
  output: number | null;
  reasoning: number | null;
  /** 缓存命中率 = cached / input (都有才算) */
  cacheHitRate: number | null;
  /** 首字时间 (prefill) 中位数 */
  ttftMedianMs: number | null;
  /** 生成速度 (decode) 中位数 tok/s */
  decodeMedian: number | null;
  durationMs: number | null;
  /** 折算 API 价 (美元); 价表里没有 / 开源版 = null */
  equivalentUsd: number | null;
  /** 价表是占位 (还没核实的价) */
  priceIsPlaceholder: boolean;
};

export type AccountUsage = {
  accountId: string;
  vendor: DirectorVendor | null;
  totals: UsageTotals;
  /** 按天 (本地日期 YYYY-MM-DD) 的输出 token, 给小柱图 */
  /** 每天: 输出 tokens / 全部 tokens (输入 + 输出) / 按 API 价折算的花费 / 次数 —— 用量首页的堆叠面积、行内走势线用 */
  daily: Array<{ day: string; output: number; tokens: number; usd: number; runs: number }>;
  /** 范围只有一天时: 那天 24 个小时 (用量首页「今天」按小时画) */
  hourly?: Array<{ tokens: number; usd: number }>;
  /** 最近一次看到的额度 */
  rateLimits: RateLimitInfo | null;
};

const sumOrNull = (xs: Array<number | null | undefined>): number | null => {
  const v = xs.filter((x): x is number => typeof x === 'number' && Number.isFinite(x));
  return v.length ? v.reduce((a, b) => a + b, 0) : null;
};
export function median(xs: Array<number | null | undefined>): number | null {
  const v = xs.filter((x): x is number => typeof x === 'number' && Number.isFinite(x) && x > 0).sort((a, b) => a - b);
  if (!v.length) return null;
  const m = v.length >> 1;
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}
const dayOf = (t: number) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

export function totalsOf(records: LedgerRecord[]): UsageTotals {
  const u = records.map((r) => r.usage);
  const input = sumOrNull(u.map((x) => x.input));
  const cachedInput = sumOrNull(u.map((x) => x.cachedInput));
  /* 缓存命中率只算两项都有的那些次, 不拿缺一半的混算 */
  const both = u.filter((x) => typeof x.input === 'number' && typeof x.cachedInput === 'number' && (x.input ?? 0) > 0);
  const hitIn = both.reduce((a, x) => a + (x.input ?? 0), 0);
  const hitCached = both.reduce((a, x) => a + (x.cachedInput ?? 0), 0);

  const brain = getDirectorBrain();
  let usd: number | null = null;
  let placeholder = false;
  if (brain) {
    for (const r of records) {
      const e = brain.equivalentUsd(r.vendor ?? null, r.usage);
      if (!e) continue;
      usd = (usd ?? 0) + e.usd;
      if (e.placeholder) placeholder = true;
    }
  }
  return {
    runs: records.length,
    ok: records.filter((r) => r.ok).length,
    input, cachedInput,
    output: sumOrNull(u.map((x) => x.output)),
    reasoning: sumOrNull(u.map((x) => x.reasoning)),
    cacheHitRate: hitIn > 0 ? hitCached / hitIn : null,
    ttftMedianMs: median(u.map((x) => x.ttftMs)),
    decodeMedian: median(u.map((x) => x.decodeTokPerSec)),
    durationMs: sumOrNull(u.map((x) => x.durationMs)),
    equivalentUsd: usd,
    priceIsPlaceholder: placeholder,
  };
}

/** 按账号汇总, days 天的按天柱 (含没跑的空天) */
export function summarizeByAccount(records: LedgerRecord[], opts: { now?: number; days?: number } = {}): AccountUsage[] {
  const now = opts.now ?? Date.now();
  const days = opts.days ?? 7;
  const dayKeys = Array.from({ length: days }, (_, i) => dayOf(now - (days - 1 - i) * 86_400_000));
  const brain = getDirectorBrain();
  const groups = new Map<string, LedgerRecord[]>();
  for (const r of records) {
    const k = r.accountId ?? `${r.vendor ?? r.agentId}:?`;
    const g = groups.get(k);
    if (g) g.push(r); else groups.set(k, [r]);
  }
  return [...groups.entries()].map(([accountId, rs]) => {
    const byDay = new Map(dayKeys.map((d) => [d, { day: d, output: 0, tokens: 0, usd: 0, runs: 0 }]));
    for (const r of rs) {
      const d = byDay.get(dayOf(r.at));
      if (!d) continue;
      d.runs += 1;
      d.output += r.usage.output ?? 0;
      d.tokens += (r.usage.input ?? 0) + (r.usage.output ?? 0);
      d.usd += brain?.equivalentUsd(r.vendor ?? null, r.usage)?.usd ?? 0;
    }
    /* 最新的额度: 按额度自己的时间 (本机 Codex 一个会话一条记录, at 是会话开始, 额度是会话最后那一刻的) */
    const withRl = rs.filter((r) => r.usage.rateLimits).sort((a, b) => (b.usage.rateLimits!.at ?? b.at) - (a.usage.rateLimits!.at ?? a.at))[0];
    let hourly: Array<{ tokens: number; usd: number }> | undefined;
    if (days === 1) {
      hourly = Array.from({ length: 24 }, () => ({ tokens: 0, usd: 0 }));
      for (const r of rs) {
        if (dayOf(r.at) !== dayKeys[0]) continue;
        const h = hourly[new Date(r.at).getHours()];
        h.tokens += (r.usage.input ?? 0) + (r.usage.output ?? 0);
        h.usd += brain?.equivalentUsd(r.vendor ?? null, r.usage)?.usd ?? 0;
      }
    }
    return {
      accountId,
      vendor: rs[0].vendor,
      totals: totalsOf(rs),
      daily: [...byDay.values()],
      ...(hourly ? { hourly } : {}),
      rateLimits: withRl?.usage.rateLimits ?? null,
    };
  }).sort((a, b) => (b.totals.output ?? 0) - (a.totals.output ?? 0));
}

/** 一次运行里的一步 (F-06): 外部 Agent 的账本是一次一行, 没有逐步; Neox 自己的轮次有每个工具调用 */
export type RunStep = { name: string; ok: boolean; durationMs: number | null; failure: string | null };
/** 账本记录 + (可选) 逐步 —— Neox 自己的轮次 (neoxUsage.ts) 也转成这个形状一起汇总 */
export type UsageRecord = LedgerRecord & { steps?: RunStep[] | null };

/** 明细 (I-10 / F-06): 每次一行; 展开看的字段 (缓存写入 / 模型时间 / 轮数 / 版本 / 渠道 / 每步) 一起带上 */
export type RunRow = {
  id: string; at: number; agentId: string; accountId: string | null; vendor: DirectorVendor | null; ok: boolean; error: string | null;
  model: string | null; input: number | null; cachedInput: number | null; cacheCreation: number | null; output: number | null; reasoning: number | null;
  ttftMs: number | null; modelMs: number | null; decodeTokPerSec: number | null; durationMs: number | null; turns: number | null;
  equivalentUsd: number | null; reportedCostUsd: number | null;
  cliVersion: string | null; kind: string | null; channel: string | null;
  /** null = 没有逐步数据 (外部 Agent / 超出读取上限的旧轮次) */
  steps: RunStep[] | null;
};
export function recentRuns(records: UsageRecord[], limit = 50): RunRow[] {
  const brain = getDirectorBrain();
  return [...records].sort((a, b) => b.at - a.at).slice(0, limit).map((r) => ({
    id: r.id, at: r.at, agentId: r.agentId, accountId: r.accountId, vendor: r.vendor, ok: r.ok, error: r.error,
    model: r.usage.model ?? r.meta?.model ?? null,
    input: r.usage.input, cachedInput: r.usage.cachedInput, cacheCreation: r.usage.cacheCreation ?? null,
    output: r.usage.output, reasoning: r.usage.reasoning,
    ttftMs: r.usage.ttftMs, modelMs: r.usage.modelMs ?? null, decodeTokPerSec: r.usage.decodeTokPerSec, durationMs: r.usage.durationMs,
    turns: r.usage.turns ?? null,
    equivalentUsd: brain ? brain.equivalentUsd(r.vendor ?? null, r.usage)?.usd ?? null : null,
    reportedCostUsd: r.usage.reportedCostUsd ?? null,
    cliVersion: r.cliVersion ?? null, kind: r.meta?.kind ?? null, channel: r.meta?.channel ?? null,
    steps: r.steps ?? null,
  }));
}

export type Bucket = { key: string; cached: number; fresh: number; output: number; usd: number | null; runs: number };
export type AgentBreakdown = { daily: Bucket[]; byModel: Bucket[]; byWorkspace: Bucket[]; byAccount: Bucket[]; placeholder: boolean };
export function agentBreakdown(records: LedgerRecord[], opts: { now?: number; days: number }): AgentBreakdown {
  const brain = getDirectorBrain();
  const now = opts.now ?? Date.now();
  const day0 = new Date(now); day0.setHours(0, 0, 0, 0);
  const daily = new Map<string, Bucket>();
  for (let i = opts.days - 1; i >= 0; i--) { const k = dayOf(day0.getTime() - i * 86_400_000); daily.set(k, { key: k, cached: 0, fresh: 0, output: 0, usd: null, runs: 0 }); }
  const byModel = new Map<string, Bucket>(); const byWs = new Map<string, Bucket>(); const byAcc = new Map<string, Bucket>();
  let placeholder = false;
  const add = (m: Map<string, Bucket>, key: string, r: LedgerRecord, usd: number | null) => {
    const b = m.get(key) ?? { key, cached: 0, fresh: 0, output: 0, usd: null, runs: 0 };
    const cached = r.usage.cachedInput ?? 0;
    b.cached += cached; b.fresh += Math.max(0, (r.usage.input ?? 0) - cached); b.output += r.usage.output ?? 0; b.runs += 1;
    if (usd != null) b.usd = (b.usd ?? 0) + usd;
    m.set(key, b);
  };
  for (const r of records) {
    const e = brain ? brain.equivalentUsd(r.vendor ?? null, r.usage) : null;
    if (e?.placeholder) placeholder = true;
    const usd = e ? e.usd : null;
    const dk = dayOf(r.at);
    if (daily.has(dk)) add(daily, dk, r, usd);
    add(byModel, r.usage.model ?? r.meta?.model ?? '—', r, usd);
    const ws = r.meta?.kind === 'local' && r.meta.channel ? r.meta.channel : null;
    if (ws) add(byWs, ws, r, usd);
    if (r.accountId) add(byAcc, r.accountId, r, usd);
  }
  const tot = (b: Bucket) => b.cached + b.fresh + b.output;
  const sorted = (m: Map<string, Bucket>) => [...m.values()].sort((a, b) => (b.usd ?? 0) - (a.usd ?? 0) || tot(b) - tot(a));
  return { daily: [...daily.values()], byModel: sorted(byModel), byWorkspace: sorted(byWs).slice(0, 30), byAccount: sorted(byAcc), placeholder };
}

export type UsageFilter = { accounts?: string[]; status?: 'ok' | 'bad'; model?: string; workspace?: string; day?: string };
const recModel = (r: UsageRecord) => r.usage.model ?? r.meta?.model ?? null;
export const recWorkspace = (r: UsageRecord) => (r.meta?.kind === 'local' && r.meta.channel ? r.meta.channel : null);
export function filterUsage(records: UsageRecord[], f?: UsageFilter | null): UsageRecord[] {
  if (!f) return records;
  const acc = f.accounts?.length ? new Set(f.accounts) : null;
  /* 11-27 没有 Director 账号的家 (WorkBuddy / ZCode / DSH …) 账本里 accountId 是空的: 用「agent:<id>」按家筛 */
  return records.filter((r) =>
    (!acc || (r.accountId != null && acc.has(r.accountId)) || acc.has(`agent:${r.agentId}`))
    && (!f.status || (f.status === 'ok' ? r.ok : !r.ok))
    && (!f.model || (recModel(r) ?? '—') === f.model)
    && (!f.workspace || recWorkspace(r) === f.workspace)
    && (!f.day || dayOf(r.at) === f.day));
}
export const runTokens = (r: UsageRecord) => (r.usage.input ?? 0) + (r.usage.output ?? 0);
/** 筛选弹层的选项: 用没筛过的记录算, 选了一项之后别的选项不会跟着消失 */
export function usageFacets(records: UsageRecord[]): { accounts: Array<{ accountId: string; vendor: string | null; runs: number }>; models: Array<{ model: string; runs: number }> } {
  const acc = new Map<string, { accountId: string; vendor: string | null; runs: number }>();
  const mod = new Map<string, number>();
  for (const r of records) {
    if (r.accountId) { const a = acc.get(r.accountId) ?? { accountId: r.accountId, vendor: r.vendor ?? null, runs: 0 }; a.runs++; acc.set(r.accountId, a); }
    const m = recModel(r);
    if (m) mod.set(m, (mod.get(m) ?? 0) + 1);
  }
  return { accounts: [...acc.values()].sort((a, b) => b.runs - a.runs), models: [...mod.entries()].sort((a, b) => b[1] - a[1]).map(([model, runs]) => ({ model, runs })) };
}
export function parseUsageFilter(v: unknown): UsageFilter | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  const accounts = Array.isArray(o.accounts) ? o.accounts.filter((x): x is string => typeof x === 'string' && x.length < 300).slice(0, 50) : undefined;
  const status = o.status === 'ok' || o.status === 'bad' ? o.status : undefined;
  const model = typeof o.model === 'string' && o.model.length < 200 ? o.model : undefined;
  const workspace = typeof o.workspace === 'string' && o.workspace.length < 1000 ? o.workspace : undefined;
  const day = typeof o.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(o.day) ? o.day : undefined;
  const f: UsageFilter = {
    ...(accounts?.length ? { accounts } : {}), ...(status ? { status } : {}), ...(model ? { model } : {}),
    ...(workspace ? { workspace } : {}), ...(day ? { day } : {}),
  };
  return Object.keys(f).length ? f : null;
}

/** V-09: 这一次比该账号平时 (中位数) 多 3 倍以上 → 提醒 */
export function unusualRun(rec: LedgerRecord, history: LedgerRecord[], factor = 3): string | null {
  const tot = (r: LedgerRecord) => (r.usage.input ?? 0) + (r.usage.output ?? 0);
  const peers = history.filter((h) => h.id !== rec.id && h.accountId === rec.accountId && h.ok);
  if (peers.length < 5) return null;
  const m = median(peers.map(tot));
  if (!m) return null;
  const t = tot(rec);
  return t > m * factor ? `这次用量约是平时的 ${Math.round(t / m)} 倍, 看看是不是在反复读大文件或卡在循环里。` : null;
}
