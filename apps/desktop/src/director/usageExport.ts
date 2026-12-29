/**
 * 用量导出 (F-06): 整个筛选范围的每次运行 → CSV / JSON。纯函数, 主进程弹保存框后写盘。
 *
 *   CSV 一次运行一行 (row=run), 有逐步数据的接着每步一行 (row=step, 同一个 run_id) —— 表格里筛 row 就能分开看。
 *   取不到的格子留空, 不写 0。前面带 BOM, Excel 直接打开中文不乱码; 文本格以 = + - @ 开头的加 ' 防公式注入。
 */

import type { RunRow } from './usageSummary.js';

const COLUMNS = [
  'run_id', 'row', 'time', 'agent', 'account', 'model', 'ok', 'error', 'step',
  'input_tokens', 'cached_input_tokens', 'cache_write_tokens', 'output_tokens', 'reasoning_tokens',
  'ttft_ms', 'model_ms', 'duration_ms', 'decode_tok_per_s', 'turns', 'equivalent_usd', 'reported_cost_usd', 'cli_version', 'channel',
] as const;
type Col = typeof COLUMNS[number];
const BOM = String.fromCharCode(0xfeff);

const cell = (v: unknown): string => {
  if (v == null) return '';
  if (typeof v === 'number') return Number.isFinite(v) ? String(Math.round(v * 1000) / 1000) : '';
  if (typeof v === 'boolean') return v ? '1' : '0';
  let s = String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function usageCsv(runs: RunRow[]): string {
  const lines: string[] = [COLUMNS.join(',')];
  const put = (o: Partial<Record<Col, unknown>>) => lines.push(COLUMNS.map((c) => cell(o[c])).join(','));
  for (const r of runs) {
    put({
      run_id: r.id, row: 'run', time: new Date(r.at).toISOString(), agent: r.agentId, account: r.accountId, model: r.model,
      ok: r.ok, error: r.error,
      input_tokens: r.input, cached_input_tokens: r.cachedInput, cache_write_tokens: r.cacheCreation, output_tokens: r.output, reasoning_tokens: r.reasoning,
      ttft_ms: r.ttftMs, model_ms: r.modelMs, duration_ms: r.durationMs, decode_tok_per_s: r.decodeTokPerSec, turns: r.turns,
      equivalent_usd: r.equivalentUsd, reported_cost_usd: r.reportedCostUsd, cli_version: r.cliVersion, channel: r.channel,
    });
    for (const s of r.steps ?? []) {
      put({ run_id: r.id, row: 'step', agent: r.agentId, ok: s.ok, error: s.failure, step: s.name, duration_ms: s.durationMs });
    }
  }
  return `${BOM}${lines.join('\r\n')}\r\n`;
}

export function usageJson(runs: RunRow[], meta: { days: number; exportedAt: number }): string {
  return `${JSON.stringify({ v: 1, exportedAt: new Date(meta.exportedAt).toISOString(), days: meta.days, runs }, null, 2)}\n`;
}
