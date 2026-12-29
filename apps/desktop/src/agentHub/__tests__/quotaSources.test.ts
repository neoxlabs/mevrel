/** 统一额度契约 + 通用中转 + GLM / OpenCode 解析 (不联网, 不碰真凭据) */
import { describe, it, expect } from 'vitest';
import { allowedSource, errorSnapshot, ms, pct, tightestWindow } from '../quotaTypes.js';
import { parseGlmQuota } from '../glmQuota.js';
import { parseOpenCodeGoUsage, extractJsonObject } from '../opencodeQuota.js';
import { parseSub2Api, relayBases } from '../relayQuota.js';

describe('额度契约', () => {
  it('归一化百分比 / 时间戳 / 最紧窗口', () => {
    expect(pct(142)).toBe(100);
    expect(pct(-3)).toBe(0);
    expect(ms(1796140799)).toBe(1796140799000);
    expect(ms('2026-11-28T00:00:00Z')).toBe(Date.parse('2026-11-28T00:00:00Z'));
    expect(tightestWindow({ windows: [{ id: 'a', kind: 'weekly', label: '周', usedPercent: 20 }, { id: 'b', kind: 'session', label: '5 小时', usedPercent: 81 }] })?.id).toBe('b');
  });

  it('封号风险只允许官方 CLI / 中转余额 / 本地状态', () => {
    expect(allowedSource('ban-risk', 'official-cli')).toBe(true);
    expect(allowedSource('ban-risk', 'relay-balance')).toBe(true);
    expect(allowedSource('ban-risk', 'official-api')).toBe(false);
    expect(allowedSource('safe', 'official-api')).toBe(true);
  });

  it('失败快照带分类和动作', () => {
    const s = errorSnapshot('opencode', { kind: 'expired', message: '订阅结束', action: { kind: 'open-url', label: '续订', url: 'https://x' } });
    expect(s.error).toEqual({ kind: 'expired', message: '订阅结束', action: { kind: 'open-url', label: '续订', url: 'https://x' } });
    expect(s.windows).toEqual([]);
  });
});

describe('GLM Coding Plan', () => {
  it('TOKENS_LIMIT 按 5 小时 / 周排, TIME_LIMIT 是工具额度', () => {
    const p = parseGlmQuota({
      success: true,
      data: {
        level: 'max',
        limits: [
          { type: 'TOKENS_LIMIT', usage: 1000, currentValue: 250, nextResetTime: 1796140799000 },
          { type: 'TOKENS_LIMIT', usage: 10000, remaining: 9000, nextResetTime: 1796745599000 },
          { type: 'TIME_LIMIT', unit: 5, number: 1, percentage: 12.5 },
        ],
      },
    });
    expect(p?.level).toBe('max');
    expect(p?.windows).toEqual([
      { id: 'plan-0', kind: 'session', label: '5 小时', usedPercent: 25, resetsAt: 1796140799000, count: { used: 250, total: 1000, unit: 'prompts' } },
      { id: 'plan-1', kind: 'weekly', label: '本周', usedPercent: 10, resetsAt: 1796745599000, count: { used: 1000, total: 10000, unit: 'prompts' } },
      { id: 'time', kind: 'monthly', label: '工具额度', usedPercent: 13 },
    ]);
  });

  it('业务失败 / 没额度返回 null', () => {
    expect(parseGlmQuota({ success: false })).toBeNull();
    expect(parseGlmQuota({ data: { limits: [] } })).toBeNull();
  });
});

describe('OpenCode Go', () => {
  it('rolling / weekly / monthly → 统一窗口', () => {
    expect(parseOpenCodeGoUsage({
      usage: {
        rolling: { percent: 12.6, resetsAt: '2026-11-28T05:00:00Z' },
        weekly: { percent: 44 },
        monthly: { percent: 5, resetsAt: '2026-12-01T00:00:00Z' },
      },
    })).toEqual([
      { id: 'rolling', kind: 'session', label: '5 小时', usedPercent: 13, resetsAt: Date.parse('2026-11-28T05:00:00Z') },
      { id: 'weekly', kind: 'weekly', label: '本周', usedPercent: 44 },
      { id: 'monthly', kind: 'monthly', label: '本月', usedPercent: 5, resetsAt: Date.parse('2026-12-01T00:00:00Z') },
    ]);
  });

  it('Console 的 text/javascript 里能抠出 JSON', () => {
    expect(extractJsonObject('self.__s={"usage":{"weekly":{"percent":10}}};')).toEqual({ usage: { weekly: { percent: 10 } } });
    expect(extractJsonObject('not json')).toBeNull();
  });
});

describe('通用中转', () => {
  it('base 同时给 origin 和 /v1', () => {
    expect(relayBases('https://a6api.vip/v1/')).toEqual({ origin: 'https://a6api.vip', v1: 'https://a6api.vip/v1' });
    expect(relayBases('https://relay.example.com')).toEqual({ origin: 'https://relay.example.com', v1: 'https://relay.example.com/v1' });
  });

  it('Sub2API 兼容 data.balance / data.user / 顶层', () => {
    expect(parseSub2Api({ data: { balance: 12.5, currency: 'CNY' } })).toEqual({ currency: 'CNY', available: 12.5 });
    expect(parseSub2Api({ data: { user: { quota: 3 } } })).toEqual({ currency: 'USD', available: 3 });
    expect(parseSub2Api({ remaining: 7 })).toEqual({ currency: 'USD', available: 7 });
    expect(parseSub2Api({ nothing: 1 })).toBeNull();
  });
});
