import { describe, it, expect } from 'vitest';
import { neoxErrorCodeOf } from '../errors.js';

describe('neoxErrorCodeOf', () => {
  it('出流前拒绝: HTTP 503 + Neox 错误体 → 取体里的码', () => {
    const err = { code: 'ERR_BAD_RESPONSE', response: { status: 503, data: { error: { code: 'upstream.unavailable' }, type: 'upstream_unavailable' } } };
    expect(neoxErrorCodeOf(err)).toBe('upstream.unavailable');
  });

  it('错误体是字符串也认', () => {
    expect(neoxErrorCodeOf({ response: { data: '{"error":{"code":"upstream.circuit_open"}}' } })).toBe('upstream.circuit_open');
  });

  it('流里报的错: 码挂在 error.code 上', () => {
    expect(neoxErrorCodeOf(Object.assign(new Error('上游服务暂时不可用'), { code: 'upstream.unavailable' }))).toBe('upstream.unavailable');
  });

  it('系统 / axios 的码不算 (ECONNRESET / ERR_BAD_RESPONSE), 别家中转的错误体也不算', () => {
    expect(neoxErrorCodeOf({ code: 'ECONNRESET' })).toBeNull();
    expect(neoxErrorCodeOf({ code: 'ERR_BAD_RESPONSE', response: { data: { error: { code: 'rate_limit_exceeded' } } } })).toBeNull();
    expect(neoxErrorCodeOf({ response: { data: 'not json' } })).toBeNull();
    expect(neoxErrorCodeOf(null)).toBeNull();
  });
});
