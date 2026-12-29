import { describe, expect, it } from 'vitest';
import { byokFailureText, classifyByokFailure, isByokModel } from '../byokAnomaly';

describe('自带 Key 出错的三类人话 (U-6)', () => {
  it('Key 无效', () => {
    expect(classifyByokFailure('auth.invalid_key', '')).toBe('key');
    expect(classifyByokFailure('HTTP_401', 'Unauthorized')).toBe('key');
    expect(classifyByokFailure(undefined, 'Incorrect API key provided: sk-***')).toBe('key');
    expect(classifyByokFailure(undefined, '401 {"error":"invalid_api_key"}')).toBe('key');
  });
  it('额度用完 (余额不足回 403 的也算额度)', () => {
    expect(classifyByokFailure('quota.exhausted', '')).toBe('quota');
    expect(classifyByokFailure('HTTP_403', 'Insufficient Balance')).toBe('quota');
    expect(classifyByokFailure(undefined, 'You exceeded your current quota, please check your plan')).toBe('quota');
    expect(classifyByokFailure(undefined, '账户余额不足')).toBe('quota');
  });
  it('网络不通', () => {
    expect(classifyByokFailure(undefined, 'getaddrinfo ENOTFOUND api.example.com')).toBe('network');
    expect(classifyByokFailure('network.timeout', '')).toBe('network');
    expect(classifyByokFailure(undefined, 'fetch failed')).toBe('network');
  });
  it('认不出就不管; 匿名 key 轮换不算 Key 无效', () => {
    expect(classifyByokFailure('model.not_found', 'Model x is not supported')).toBeNull();
    expect(classifyByokFailure('auth.anonymous.invalid_key', '')).toBeNull();
  });
  it('自己补的兜底卡不猜原因 (文案里的「网络」不算连不上, 12-14)', () => {
    expect(classifyByokFailure('EMPTY_RESPONSE', '这次请求没成功，也没有收到原因。可能是模型服务或网络临时出了问题，可以重试或换个模型。')).toBeNull();
    expect(classifyByokFailure('TURN_FAILED', 'This turn did not finish (connection or model error)')).toBeNull();
    expect(classifyByokFailure('TIMELINE_TURN_WITHOUT_EVENTS', '可能是网络波动')).toBeNull();
    expect(classifyByokFailure('MODEL_NOT_SUPPORTED', 'Model not exist.')).toBeNull();
  });
  it('只认自带 Key 的模型; 文案不带内部词', () => {
    expect(isByokModel({ providerId: 'neox-cloud' })).toBe(false);
    expect(isByokModel({ providerId: 'deepseek' })).toBe(true);
    expect(isByokModel(null)).toBe(false);
    for (const k of ['key', 'quota', 'network'] as const) expect(byokFailureText(k, true)).not.toMatch(/BYOK|401|402|capability/);
  });
});
