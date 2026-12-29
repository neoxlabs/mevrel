import { describe, it, expect, afterEach } from 'vitest';
import { median, recentRuns, summarizeByAccount, totalsOf, unusualRun } from '../usageSummary.js';
import { registerDirectorBrain, type DirectorBrain } from '../brainSlot.js';
import type { LedgerRecord } from '../ledger.js';
import type { RunUsage } from '../usageMeter.js';

const NOW = Date.parse('2026-11-25T12:00:00');
const u = (over: Partial<RunUsage> = {}): RunUsage => ({
  input: null, cachedInput: null, cacheCreation: null, output: null, reasoning: null, reasoningInOutput: null, cacheHitRate: null,
  ttftMs: null, ttftSource: null, durationMs: null, modelMs: null, decodeTokPerSec: null, model: null, turns: null,
  reportedCostUsd: null, rateLimits: null, resumeId: null, ...over,
});
let n = 0;
const rec = (over: Partial<LedgerRecord> & { usage?: RunUsage } = {}): LedgerRecord => ({
  v: 1, id: `r${++n}`, at: NOW - 3600_000, endedAt: NOW, agentId: 'codex', vendor: 'codex', accountId: 'codex:~/.codex',
  cliVersion: null, ok: true, error: null, usage: u(), ...over,
});

afterEach(() => registerDirectorBrain(null));

describe('totalsOf', () => {
  it('取不到的是 null, 不拿 0 冒充', () => {
    const t = totalsOf([rec(), rec()]);
    expect(t).toMatchObject({ runs: 2, input: null, output: null, cacheHitRate: null, ttftMedianMs: null, decodeMedian: null, equivalentUsd: null });
  });
  it('缓存命中率只算 input / cached 都有的那几次; 速度取中位数', () => {
    const t = totalsOf([
      rec({ usage: u({ input: 1000, cachedInput: 800, output: 100, ttftMs: 900, decodeTokPerSec: 40 }) }),
      rec({ usage: u({ input: 1000, output: 50, ttftMs: 1100, decodeTokPerSec: 60 }) }),
      rec({ usage: u({ input: 1000, cachedInput: 200, ttftMs: 5000, decodeTokPerSec: 50 }) }),
    ]);
    expect(t.input).toBe(3000);
    expect(t.output).toBe(150);
    expect(t.cacheHitRate).toBeCloseTo(0.5);
    expect(t.ttftMedianMs).toBe(1100);
    expect(t.decodeMedian).toBe(50);
  });
  it('有大脑才折算金额, 占位价要标出来', () => {
    registerDirectorBrain({ id: 't', resolvePlan: () => null, advise: () => [], equivalentUsd: (_v, usage) => ({ usd: (usage.output ?? 0) / 1000, priceId: 'x', placeholder: true }) } as DirectorBrain);
    const t = totalsOf([rec({ usage: u({ output: 2000 }) }), rec({ usage: u({ output: 1000 }) })]);
    expect(t.equivalentUsd).toBeCloseTo(3);
    expect(t.priceIsPlaceholder).toBe(true);
  });
});

describe('summarizeByAccount', () => {
  it('按账号分, 7 天柱含空天, 最近一次额度', () => {
    const rl = { source: 'codex-token-count' as const, primary: { usedPercent: 42, windowMinutes: 300, resetsAt: null }, secondary: null, planType: 'plus', limitId: null, reached: null, credits: null, at: NOW };
    const s = summarizeByAccount([
      rec({ usage: u({ output: 10 }) }),
      rec({ at: NOW - 2 * 86_400_000, usage: u({ output: 5, rateLimits: rl }) }),
      rec({ accountId: 'antigravity:~/.gemini', vendor: 'antigravity', usage: u({ output: 1 }) }),
    ], { now: NOW });
    expect(s.map((x) => x.accountId)).toEqual(['codex:~/.codex', 'antigravity:~/.gemini']);
    expect(s[0].daily).toHaveLength(7);
    expect(s[0].daily.at(-1)).toMatchObject({ output: 10, runs: 1 });
    expect(s[0].daily.at(-3)).toMatchObject({ output: 5, runs: 1 });
    expect(s[0].rateLimits?.primary?.usedPercent).toBe(42);
  });
});

describe('recentRuns / unusualRun', () => {
  it('明细按时间倒序', () => {
    const rows = recentRuns([rec({ at: 1 }), rec({ at: 3 }), rec({ at: 2 })]);
    expect(rows.map((r) => r.at)).toEqual([3, 2, 1]);
  });
  it('比平时多 3 倍提醒; 历史不够不判', () => {
    const hist = Array.from({ length: 6 }, () => rec({ usage: u({ input: 1000, output: 100 }) }));
    expect(unusualRun(rec({ usage: u({ input: 5000, output: 500 }) }), hist)).toContain('5 倍');
    expect(unusualRun(rec({ usage: u({ input: 1500, output: 100 }) }), hist)).toBeNull();
    expect(unusualRun(rec({ usage: u({ input: 9000 }) }), hist.slice(0, 3))).toBeNull();
  });
  it('median', () => { expect(median([3, null, 1, 2])).toBe(2); expect(median([])).toBeNull(); });
});
