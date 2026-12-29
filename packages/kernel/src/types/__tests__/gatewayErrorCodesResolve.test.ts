import { describe, it, expect } from 'vitest';
import { ERROR_CODES, ERROR_CODE_ALIASES, ErrorCategory } from '../errors.js';

const GATEWAY_CODES = [
  'quota.rate_limit',
  'quota.exhausted',
  'upstream.rate_limited',
  'upstream.circuit_open',
  'system.busy',
  'model.capability_unsupported',
] as const;

/** 重试没有意义的 —— 判成可重试的代价是客户端对着一件永远不会成功的事一直重发 */
const NON_RETRYABLE_CODES = ['model.capability_unsupported'] as const;

/** 高负载类 —— 用户没做错任何事, 必须是"可重试", 不能被当成致命错误 */
const HIGH_LOAD_CODES = [
  'quota.rate_limit',
  'upstream.rate_limited',
  'upstream.circuit_open',
  'system.busy',
] as const;

function resolve(code: string) {
  const direct = ERROR_CODES[code];
  if (direct) return direct;
  const alias = ERROR_CODE_ALIASES[code];
  return alias ? ERROR_CODES[alias] : undefined;
}

describe('网关错误码在客户端可解析', () => {
  for (const code of GATEWAY_CODES) {
    it(`${code} 能解析到文案`, () => {
      const r = resolve(code);
      expect(
        r,
        `网关会发 ${code}, 但 kernel 既没注册也没别名 —— 客户端会落到通用兜底文案, ` +
          `而且不会有任何报错提示我们漏了.`,
      ).toBeTruthy();
      expect(r!.defaultMessage.zh.length).toBeGreaterThan(0);
      expect(r!.defaultMessage.en.length).toBeGreaterThan(0);
    });
  }

  for (const code of HIGH_LOAD_CODES) {
    it(`${code} 必须是可重试 (高负载不是用户的错)`, () => {
      const r = resolve(code)!;
      expect(
        r.retryable,
        `${code} 被标成不可重试. 高负载场景用户没做错任何事, 标成致命错误会让客户端` +
          `停止重试并显示红色报错 —— 而正确行为是等一下自动恢复.`,
      ).toBe(true);
      expect(r.category).toBe(ErrorCategory.RETRYABLE_RATE_LIMIT);
    });
  }

  for (const code of NON_RETRYABLE_CODES) {
    it(`${code} 必须是不可重试 (重试永远不会成功)`, () => {
      const r = resolve(code)!;
      expect(
        r.retryable,
        `${code} 被标成可重试. 这类错误换多少次、等多久都一样 —— 标成可重试会让客户端` +
          `对着一件永远不会成功的事一直重发 (线上见过 4 秒一次).`,
      ).toBe(false);
    });
  }
});
