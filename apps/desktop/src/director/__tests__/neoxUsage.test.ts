import { describe, it, expect } from 'vitest';
import { neoxRecords, type TurnMetricRow, type ToolMetricRow } from '../neoxUsage.js';
import { recentRuns, summarizeByAccount } from '../usageSummary.js';
import { usageCsv, usageJson } from '../usageExport.js';

const T = Date.parse('2026-11-25T10:00:00');
const turn = (over: Partial<TurnMetricRow> = {}): TurnMetricRow => ({
  id: `${T}-3-abc`, timestamp: T, session_id: 's1', turn_index: 3, provider: 'Neox Cloud', model: 'deepseek-v4.1-flash',
  inferences: 4, turn_error: null, ttfa_ms: 800, duration_ms: 12_000, input_tokens: 9000, output_tokens: 600, cache_read_tokens: 7000, ...over,
});
const tool = (i: number, over: Partial<ToolMetricRow> = {}): ToolMetricRow => ({
  id: `${T}-3-t${i}`, timestamp: T, session_id: 's1', turn_index: 3, tool_name: `tool${i}`, success: 1, duration_ms: 100 * (i + 1), ...over,
});

describe('neoxRecords', () => {
  it('一轮一条, 每个工具调用按顺序成一步, 失败带归因', () => {
    const [r] = neoxRecords([turn()], [tool(1), tool(0, { success: 0, failure_class: 'not_found' })]);
    expect(r).toMatchObject({ agentId: 'neox', accountId: 'neox', vendor: null, at: T - 12_000, endedAt: T, ok: true, meta: { channel: 'Neox Cloud' } });
    expect(r.usage).toMatchObject({ input: 9000, cachedInput: 7000, output: 600, ttftMs: 800, durationMs: 12_000, turns: 4, model: 'deepseek-v4.1-flash', decodeTokPerSec: null, cacheCreation: null });
    expect(r.steps).toEqual([
      { name: 'tool0', ok: false, durationMs: 100, failure: 'not_found' },
      { name: 'tool1', ok: true, durationMs: 200, failure: null },
    ]);
  });
  it('Anthropic 口径 (输入不含缓存) 把缓存加回去', () => {
    expect(neoxRecords([turn({ model: 'claude-sonnet-4.5', input_tokens: 200, cache_read_tokens: 8000 })], [])[0].usage.input).toBe(8200);
    expect(neoxRecords([turn({ model: 'x', input_tokens: 200, cache_read_tokens: 8000 })], [])[0].usage.input).toBe(8200);
  });
  it('没报 token 记 null, 不拿 0 冒充; 失败轮次 ok=false', () => {
    const [r] = neoxRecords([turn({ input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, turn_error: 'provider' })], []);
    expect(r.usage).toMatchObject({ input: null, output: null, cachedInput: null });
    expect(r).toMatchObject({ ok: false, error: 'provider', steps: [] });
  });
  it('工具行读到上限时, 比最早那条还旧的轮次步骤是 null (不知道), 不是空', () => {
    const old = turn({ id: 'old', timestamp: T - 60_000 });
    const rs = neoxRecords([turn(), old], [tool(0)], { toolsComplete: false });
    expect(rs.find((r) => r.id === 'neox-old')?.steps).toBeNull();
    expect(rs.find((r) => r.id !== 'neox-old')?.steps).toHaveLength(1);
  });
  it('跟外部账本一起汇总: Neox 自成一个账号, 明细带上步骤', () => {
    const recs = neoxRecords([turn()], [tool(0)]);
    const acc = summarizeByAccount(recs, { now: T, days: 1 });
    expect(acc[0]).toMatchObject({ accountId: 'neox', vendor: null, totals: { runs: 1, output: 600, equivalentUsd: null } });
    expect(recentRuns(recs)[0]).toMatchObject({ agentId: 'neox', turns: 4, channel: 'Neox Cloud', steps: [{ name: 'tool0' }] });
  });
});

describe('usageExport', () => {
  const runs = recentRuns(neoxRecords([turn({ turn_error: '=cmd' })], [tool(0, { tool_name: 'read,file' })]));
  it('CSV: 带 BOM, 运行一行 + 每步一行, 取不到的留空, 防公式注入 / 逗号转义', () => {
    const csv = usageCsv(runs);
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    const lines = csv.slice(1).trim().split('\r\n');
    expect(lines[0].startsWith('run_id,row,time,agent')).toBe(true);
    expect(lines).toHaveLength(3);
    expect(lines[1]).toContain(',run,2026-');
    expect(lines[1]).toContain(",'=cmd,");
    expect(lines[1]).toContain(',9000,7000,,600,,800,,12000,,4,');
    expect(lines[2]).toContain(',step,');
    expect(lines[2]).toContain(',"read,file",');
  });
  it('JSON: 原样带上范围和每次运行 (含步骤)', () => {
    const j = JSON.parse(usageJson(runs, { days: 7, exportedAt: T }));
    expect(j).toMatchObject({ v: 1, days: 7, runs: [{ agentId: 'neox', steps: [{ name: 'read,file' }] }] });
  });
});
