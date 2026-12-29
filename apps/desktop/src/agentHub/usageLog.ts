/**
 * 按 Agent 工具统计 token 消耗 (BACKLOG D66–D80) —— 每跑完一次追加一行, 跨会话、跟会话删除解耦。
 *
 *   ~/.neox/agent-hub/usage/YYYY-MM.jsonl   一行 = 一次运行: { at, agent, input, output, cacheRead, ok, model?, kind?, channel? }
 *   按月滚动, 单个文件超过 8MB 就不再往里写 (一行 ~100 字节, 8 万次运行一个月够了)。
 *   汇总只读最近 2 个月的文件。
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { neoxHome } from '@mevrel/kernel/platform/neoxHome.js';

export type UsageTotals = { input: number; output: number; cacheRead: number };
export type RunMeta = { model?: string; kind?: 'subscription' | 'apiKey' | 'none' | 'unknown'; channel?: string };
export type AgentUsageRecord = UsageTotals & RunMeta & { at: number; agent: string; ok: boolean };
/** 一个模型 (同一模型走订阅 / 走 Key 分两行) 的用量 */
export type ModelUsage = UsageTotals & { model: string; kind: NonNullable<RunMeta['kind']>; channel?: string; runs: number };
export type AgentUsageSummary = {
  agent: string;
  runs: number;
  today: UsageTotals;
  week: UsageTotals;
  /** 最近 7 天每天的总 token (旧 → 新), 画小柱图用 */
  days: number[];
  /** 同上, 按输入 / 输出 / 缓存读分开 (堆叠柱图用) */
  dayParts: UsageTotals[];
  /** 最近 7 天跑过几次、成了几次 */
  okRuns: number;
  /** 7 天按模型拆 (多的在前) */
  weekModels: ModelUsage[];
  /** 每天按模型拆 (旧 → 新, 跟 days 对齐) */
  dayModels: ModelUsage[][];
};

const MAX_FILE_BYTES = 8 * 1024 * 1024;
const dir = () => neoxHome('agent-hub', 'usage');
const monthFile = (t: number) => {
  const d = new Date(t);
  return path.join(dir(), `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}.jsonl`);
};

const zero = (): UsageTotals => ({ input: 0, output: 0, cacheRead: 0 });
const add = (a: UsageTotals, b: UsageTotals) => { a.input += b.input; a.output += b.output; a.cacheRead += b.cacheRead; };
export const totalOf = (u: UsageTotals) => u.input + u.output + u.cacheRead;

/** 一次运行收尾时记一笔; 没有任何用量 (CLI 不报) 也记, runs 才数得对。写不进去不影响派活 */
export function recordAgentUsage(agent: string, usage: UsageTotals, ok: boolean, meta: RunMeta = {}, at = Date.now()): void {
  try {
    const f = monthFile(at);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    try { if (fs.statSync(f).size > MAX_FILE_BYTES) return; } catch { /* 新文件 */ }
    const rec: AgentUsageRecord = {
      at, agent, ok,
      input: Math.max(0, Math.round(usage.input)), output: Math.max(0, Math.round(usage.output)), cacheRead: Math.max(0, Math.round(usage.cacheRead)),
      ...(meta.model ? { model: meta.model } : {}), ...(meta.kind ? { kind: meta.kind } : {}), ...(meta.channel ? { channel: meta.channel } : {}),
    };
    fs.appendFileSync(f, `${JSON.stringify(rec)}\n`, { mode: 0o600 });
  } catch { /* 统计丢一笔不能让派活失败 */ }
}

function startOfDay(t: number): number { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); }

/** 纯函数: 记录 → 每个 Agent 的今天 / 7 天 / 每日 */
export function summarize(records: AgentUsageRecord[], now = Date.now()): AgentUsageSummary[] {
  const today0 = startOfDay(now);
  const week0 = today0 - 6 * 86_400_000;
  const by = new Map<string, AgentUsageSummary>();
  /* 按模型累计: agent → (第几天 | 'week') → 模型行 */
  const models = new Map<string, Map<number | 'week', Map<string, ModelUsage>>>();
  const bump = (agent: string, slot: number | 'week', r: AgentUsageRecord, u: UsageTotals) => {
    let a = models.get(agent); if (!a) models.set(agent, a = new Map());
    let m = a.get(slot); if (!m) a.set(slot, m = new Map());
    const model = typeof r.model === 'string' && r.model ? r.model : '';
    const kind = r.kind ?? 'unknown';
    const key = `${kind}\u0000${model}`;
    let row = m.get(key);
    if (!row) m.set(key, row = { model, kind, channel: r.channel, runs: 0, ...zero() });
    row.runs += 1; add(row, u);
  };
  const sorted = (m?: Map<string, ModelUsage>) => [...(m?.values() ?? [])].sort((a, b) => totalOf(b) - totalOf(a));
  for (const r of records) {
    if (!r || typeof r.agent !== 'string' || typeof r.at !== 'number') continue;
    let s = by.get(r.agent);
    if (!s) { s = { agent: r.agent, runs: 0, okRuns: 0, today: zero(), week: zero(), days: new Array(7).fill(0), dayParts: Array.from({ length: 7 }, zero), weekModels: [], dayModels: [] }; by.set(r.agent, s); }
    const u = { input: r.input || 0, output: r.output || 0, cacheRead: r.cacheRead || 0 };
    if (r.at >= week0 && r.at <= now) {
      s.runs += 1;
      if (r.ok) s.okRuns += 1;
      add(s.week, u);
      bump(r.agent, 'week', r, u);
      const di = Math.round((startOfDay(r.at) - week0) / 86_400_000);
      if (di >= 0 && di < 7) { s.days[di] += totalOf(u); add(s.dayParts[di], u); bump(r.agent, di, r, u); }
      if (r.at >= today0) add(s.today, u);
    }
  }
  for (const s of by.values()) {
    const m = models.get(s.agent);
    s.weekModels = sorted(m?.get('week'));
    s.dayModels = Array.from({ length: 7 }, (_, i) => sorted(m?.get(i)));
  }
  return [...by.values()];
}

let cache: { at: number; value: AgentUsageSummary[] } | null = null;
/** 读最近两个月的文件汇总; 30 秒缓存 (Hub 列表刷新频繁) */
export function agentUsageSummary(now = Date.now()): AgentUsageSummary[] {
  if (cache && now - cache.at < 30_000) return cache.value;
  const records: AgentUsageRecord[] = [];
  const prev = new Date(now); prev.setDate(1); prev.setMonth(prev.getMonth() - 1);
  for (const f of new Set([monthFile(prev.getTime()), monthFile(now)])) {
    let text = '';
    try { text = fs.readFileSync(f, 'utf8'); } catch { continue; }
    for (const l of text.split('\n')) {
      if (!l) continue;
      try { records.push(JSON.parse(l)); } catch { /* 坏行跳过 */ }
    }
  }
  const value = summarize(records, now);
  cache = { at: now, value };
  return value;
}

export function __resetUsageCache(): void { cache = null; }
