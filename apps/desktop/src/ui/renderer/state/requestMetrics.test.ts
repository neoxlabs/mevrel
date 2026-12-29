import { describe, expect, it } from 'vitest';
import { clearContextSnapshot, getContextSnapshot, setContextSnapshot } from './contextSnapshot';
import { formatCachePercent, isMainRequestCompletion, measuredRequestSpeed, requestCacheFraction, type RequestMetrics } from './requestMetrics';

describe('request cache: inclusive provider input; no extra reads or writes in the denominator', () => {
  it.each([
    [28300, 6016, '21.3%'], [24634, 24320, '98.7%'], [28159, 24704, '87.7%'],
    [28519, 28288, '99.2%'], [28925, 28672, '99.1%'], [29776, 29056, '97.6%'],
    [100, 100, '100%'], [100000, 99999, '>99.9%'], [100000, 1, '<0.1%'],
  ])('%i input / %i read → %s', (inputTokens, cacheReadTokens, expected) => {
    const usage = { inputTokens, cacheReadTokens, cacheWriteTokens: Math.min(2, inputTokens - cacheReadTokens) };
    expect(formatCachePercent(requestCacheFraction(usage))).toBe(expected);
  });

  it('distinguishes an explicitly measured zero from an absent/legacy zero', () => {
    expect(requestCacheFraction({ inputTokens: 100, cacheReadTokens: 0, cacheReadReported: true })).toBe(0);
    expect(formatCachePercent(0)).toBe('0%');
    expect(requestCacheFraction({ inputTokens: 100, cacheReadTokens: 0 })).toBeNull();
    expect(requestCacheFraction({ inputTokens: 100 })).toBeNull();
    expect(requestCacheFraction({ inputTokens: 100, cacheReadTokens: 10, cacheReadReported: false })).toBeNull();
  });

  it.each<RequestMetrics>([
    { inputTokens: 0, cacheReadTokens: 0, cacheReadReported: true }, { inputTokens: NaN, cacheReadTokens: 1 },
    { inputTokens: 100, cacheReadTokens: -1 }, { inputTokens: 100, cacheReadTokens: 101 }, { inputTokens: 100, cacheReadTokens: 1.1 },
    { inputTokens: 100, cacheReadTokens: 1, usageEstimated: true }, { inputTokens: 100, cacheReadTokens: 1, requestUsageMissing: true },
  ])('hides impossible or estimated usage %j', (bad) => expect(formatCachePercent(requestCacheFraction(bad))).toBe('—'));
});

const time = 1796885995000;
const measured = { outputTokens: 208, elapsedMs: 1600, tokensPerSecond: 130, includesReasoning: true } as const;
const sample = { completedAt: time, model: 'deepseek-v4.1-flash', inputTokens: 28925, cacheReadTokens: 28672, outputTokens: 208, totalTokens: 29133, requestSpeed: measured };
describe('same-request output throughput', () => {
  it('uses only the validated request envelope; never session totals or generationMs', () => {
    expect(measuredRequestSpeed(sample)).toEqual(measured);
    const old = { outputTokens: 208, generationMs: 100, sessionCache: { outputTokens: 56789 } };
    expect(measuredRequestSpeed(old)).toBeNull();
    expect(measuredRequestSpeed({ ...sample, outputTokens: 207 })).toBeNull();
    expect(measuredRequestSpeed({ ...sample, requestSpeed: { ...measured, elapsedMs: 0 } })).toBeNull();
    expect(measuredRequestSpeed({ ...sample, requestSpeed: { ...measured, tokensPerSecond: Infinity } })).toBeNull();
    expect(measuredRequestSpeed({ ...sample, usageEstimated: true })).toBeNull();
  });
});

describe('per-session request identity, not a turn or a compaction gauge', () => {
  it('excludes side agents, aggregate/compaction updates, estimates and unmarked worker mirrors', () => {
    expect(isMainRequestCompletion(sample)).toBe(true);
    expect(isMainRequestCompletion({ ...sample, requestUsageMissing: true })).toBe(true);
    for (const extra of [{taskAgentId:'a'}, {sessionUsageOnly:true}, {compacted:true}, {usageEstimated:true}, {completedAt:undefined}, {completedAt:Infinity}]) {
      expect(isMainRequestCompletion({ ...sample, ...extra })).toBe(false);
    }
  });
  it('late DB hydration cannot splice metrics or leak a previous session; valid no-usage completion invalidates its predecessor', () => {
    const base = { tokensUsed: 100, contextWindow: 1000, sessionId: 'metrics-test-a', updatedAt: time };
    try {
      setContextSnapshot({ ...base, latestRequestUsage: sample });
      setContextSnapshot({ ...base, tokensUsed: 50, latestRequestUsage: { ...sample, completedAt: time - 100, outputTokens: 4 } });
      expect(getContextSnapshot(base.sessionId)?.tokensUsed).toBe(50);
      expect(getContextSnapshot(base.sessionId)?.latestRequestUsage).toEqual(sample);
      setContextSnapshot({ ...base, sessionId: 'metrics-test-b' });
      expect(getContextSnapshot('metrics-test-b')?.latestRequestUsage).toBeUndefined();
      const missing = { completedAt: time + 100, inputTokens: 0, outputTokens: 0, totalTokens: 0, requestUsageMissing: true };
      setContextSnapshot({ ...base, latestRequestUsage: missing });
      expect(getContextSnapshot(base.sessionId)?.latestRequestUsage).toEqual(missing);
      expect(measuredRequestSpeed(getContextSnapshot(base.sessionId)?.latestRequestUsage)).toBeNull();
    } finally { clearContextSnapshot(base.sessionId); clearContextSnapshot('metrics-test-b'); }
  });
});
