import { describe, expect, it } from 'vitest';
import type { LedgerRecord } from '../../director/ledger.js';
import { recentRunsOf } from '../recentRuns.js';

const rec = (over: Partial<LedgerRecord> & { at: number }): LedgerRecord => ({
  v: 1, id: `r${over.at}`, endedAt: over.at + 5000, agentId: 'pi', vendor: 'pi', accountId: null, cliVersion: null, ok: true, error: null,
  usage: { input: 1000, cachedInput: 400, cacheCreation: null, output: 200, reasoning: null, reasoningInOutput: null, cacheHitRate: null, ttftMs: null, ttftSource: null, durationMs: 4200, modelMs: null, decodeTokPerSec: null, model: 'deepseek' } as LedgerRecord['usage'],
  ...over,
});

describe('recentRunsOf (G-06)', () => {
  it('只要这家, 新的在前, 最多 n 条; token = 输入 (含缓存) + 输出', () => {
    const list = [rec({ at: 1 }), rec({ at: 3, sessionId: 's3', task: 'echo B' }), rec({ at: 2, agentId: 'codex' }), rec({ at: 4, ok: false, error: 'x'.repeat(500) })];
    const out = recentRunsOf(list, 'pi', 2);
    expect(out.map((r) => r.at)).toEqual([4, 3]);
    expect(out[0]).toMatchObject({ ok: false, tokens: 1200, durationMs: 4200 });
    expect(out[0].error).toHaveLength(300);
    expect(out[1]).toMatchObject({ sessionId: 's3', task: 'echo B', model: 'deepseek' });
  });
  it('老记录 (agy 口径: 缓存读不在 input 里) 先修正再算; antigravity 也认 agy', () => {
    const old = rec({ at: 9, agentId: 'agy', usage: { ...rec({ at: 0 }).usage, input: 100, cachedInput: 900, output: 50 } });
    expect(recentRunsOf([old], 'antigravity')[0].tokens).toBe(1050);
  });
  it('没用量: tokens = null, 耗时退回首尾时间差', () => {
    const r = rec({ at: 10, usage: { ...rec({ at: 0 }).usage, input: null, output: null, durationMs: null } });
    expect(recentRunsOf([r], 'pi')[0]).toMatchObject({ tokens: null, durationMs: 5000 });
  });
});
