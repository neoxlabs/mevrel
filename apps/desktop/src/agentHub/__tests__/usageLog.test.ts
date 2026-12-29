import { describe, expect, it } from 'vitest';
import { summarize, totalOf, type AgentUsageRecord } from '../usageLog.js';

const DAY = 86_400_000;
const now = new Date(2026, 10, 15, 21, 0, 0).getTime();
const rec = (agent: string, daysAgo: number, input: number, output = 0, cacheRead = 0): AgentUsageRecord => ({ at: now - daysAgo * DAY, agent, ok: true, input, output, cacheRead });

describe('按 Agent 的 token 统计 (D71)', () => {
  it('今天 / 7 天 / 每日分开算, 7 天以外的不算', () => {
    const [codex, pi] = summarize([rec('codex', 0, 100, 10, 50), rec('codex', 1, 200), rec('codex', 9, 999), rec('pi', 6, 7)], now)
      .sort((a, b) => a.agent.localeCompare(b.agent));
    expect(codex.runs).toBe(2);
    expect(totalOf(codex.today)).toBe(160);
    expect(totalOf(codex.week)).toBe(360);
    expect(codex.days[6]).toBe(160);
    expect(codex.days[5]).toBe(200);
    expect(pi.days[0]).toBe(7);
    expect(totalOf(pi.today)).toBe(0);
  });

  it('每天按输入 / 输出 / 缓存读拆开, 记成功次数', () => {
    const [codex] = summarize([rec('codex', 0, 100, 10, 50), rec('codex', 2, 5, 6, 7), { ...rec('codex', 2, 1), ok: false }], now);
    expect(codex.dayParts[6]).toEqual({ input: 100, output: 10, cacheRead: 50 });
    expect(codex.dayParts[4]).toEqual({ input: 6, output: 6, cacheRead: 7 });
    expect(codex.days[4]).toBe(19);
    expect(codex.runs).toBe(3);
    expect(codex.okRuns).toBe(2);
  });

  it('按模型拆: 同模型走订阅和走 Key 分两行, 旧记录 (没 model) 单独一行, 多的在前', () => {
    const [codex] = summarize([
      { ...rec('codex', 0, 100), model: 'gpt-5.5', kind: 'subscription', channel: 'ChatGPT 订阅' },
      { ...rec('codex', 0, 50), model: 'gpt-5.5', kind: 'subscription' },
      { ...rec('codex', 0, 30), model: 'gpt-5.5', kind: 'apiKey', channel: 'A6 · a6api.vip' },
      rec('codex', 1, 999),
    ], now);
    expect(codex.dayModels[6].map((m) => [m.model, m.kind, totalOf(m), m.runs])).toEqual([
      ['gpt-5.5', 'subscription', 150, 2],
      ['gpt-5.5', 'apiKey', 30, 1],
    ]);
    expect(codex.dayModels[5]).toEqual([expect.objectContaining({ model: '', kind: 'unknown', input: 999 })]);
    expect(codex.weekModels[0]).toEqual(expect.objectContaining({ model: '', input: 999 }));
    expect(codex.weekModels).toHaveLength(3);
    expect(codex.dayModels[0]).toEqual([]);
  });

  it('坏记录跳过, 不抛', () => {
    expect(summarize([null as unknown as AgentUsageRecord, { at: 'x' } as unknown as AgentUsageRecord], now)).toEqual([]);
  });
});
