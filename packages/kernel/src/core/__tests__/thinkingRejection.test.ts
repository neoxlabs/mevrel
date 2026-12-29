import { describe, expect, test } from 'vitest';
import { ErrorCategory } from '../../types/errors.js';
import { isThinkingParamRejected } from '../thinkingRejection.js';

const bad = (message: string) => ({ category: ErrorCategory.FATAL_INVALID, message });

describe('上游拒收思考参数 (12-03)', () => {
  test('11-27 实例: 中转站嫌 budget_tokens 太小', () => {
    expect(isThinkingParamRejected(bad('invalid Claude request: thinking: budget_tokens must be at least 1024 when type is enabled'))).toBe(true);
  });
  test('常见变体: 不支持 thinking / reasoning_effort', () => {
    expect(isThinkingParamRejected(bad('thinking is not supported for this model'))).toBe(true);
    expect(isThinkingParamRejected(bad("Unsupported value: 'reasoning_effort' does not support 'minimal'"))).toBe(true);
    expect(isThinkingParamRejected(bad('extra inputs are not permitted: enable_thinking'))).toBe(true);
  });
  test('别的 400 / 非 400 不认', () => {
    expect(isThinkingParamRejected(bad('max_tokens must be at least 1'))).toBe(false);
    expect(isThinkingParamRejected(bad('Bad request'))).toBe(false);
    expect(isThinkingParamRejected({ category: ErrorCategory.RETRYABLE_HTTP, message: 'thinking: budget_tokens must be at least 1024' })).toBe(false);
    expect(isThinkingParamRejected(null)).toBe(false);
  });
});
