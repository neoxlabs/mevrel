/** 用量页整页筛选: 先筛记录再汇总; 选项用没筛过的; 入参不可信 */
import { describe, it, expect } from 'vitest';
import { filterUsage, usageFacets, parseUsageFilter, type UsageRecord } from '../usageSummary.js';

const rec = (id: string, accountId: string, vendor: string, ok: boolean, model: string): UsageRecord =>
  ({ id, at: 1, agentId: vendor, accountId, vendor, ok, error: null, usage: { model, input: 10, output: 5 } } as unknown as UsageRecord);
const all = [
  rec('1', 'claude:~/.claude-a', 'claude', true, 'opus'),
  rec('2', 'claude:~/.claude-b', 'claude', false, 'opus'),
  rec('3', 'codex:~/.codex-a6', 'codex', true, 'gpt-x'),
  rec('4', 'neox', 'neox', true, 'deepseek-v4.1-flash'),
];

describe('filterUsage', () => {
  it('按账号 / 结果 / 模型叠加筛', () => {
    expect(filterUsage(all, { accounts: ['claude:~/.claude-a', 'claude:~/.claude-b'] }).map((r) => r.id)).toEqual(['1', '2']);
    expect(filterUsage(all, { status: 'bad' }).map((r) => r.id)).toEqual(['2']);
    expect(filterUsage(all, { model: 'opus', status: 'ok' }).map((r) => r.id)).toEqual(['1']);
    expect(filterUsage(all, null)).toBe(all);
  });
  it('选项来自全部记录, 按次数排', () => {
    const f = usageFacets(all);
    expect(f.accounts.map((a) => a.accountId)).toHaveLength(4);
    expect(f.models[0]).toEqual({ model: 'opus', runs: 2 });
  });
  it('下钻: 工作区 (本机会话的 cwd) / 某一天', () => {
    const local = { ...rec('5', 'claude:a', 'claude', true, 'opus'), at: new Date(2026, 10, 24, 9).getTime(), meta: { kind: 'local', channel: '/r/Neox' } } as UsageRecord;
    const other = { ...local, id: '6', at: new Date(2026, 10, 25, 9).getTime(), meta: { kind: 'local', channel: '/r/KY' } } as UsageRecord;
    expect(filterUsage([local, other], { workspace: '/r/Neox' }).map((r) => r.id)).toEqual(['5']);
    expect(filterUsage([local, other], { day: '2026-11-25' }).map((r) => r.id)).toEqual(['6']);
    expect(parseUsageFilter({ day: '2026-11-25', workspace: '/r/x' })).toEqual({ day: '2026-11-25', workspace: '/r/x' });
    expect(parseUsageFilter({ day: 'yesterday' })).toBeNull();
  });

  it('入参校验: 非法的丢掉, 全空返回 null', () => {
    expect(parseUsageFilter({ status: 'weird', accounts: [1, 'x'], model: 5 })).toEqual({ accounts: ['x'] });
    expect(parseUsageFilter({})).toBeNull();
    expect(parseUsageFilter('nope')).toBeNull();
  });
});
