import { describe, it, expect } from 'vitest';
import { captureTaskAgentRuntimeError, resolveTaskAgentRunError } from '../taskAgentRunFailure.js';

const truncated = { type: 'status', status: 'error', message: '❌ Tool write_file: content truncated during streaming' } as any;

describe('resolveTaskAgentRunError · 可恢复的中途错误', () => {
  it('中途 status/error + 正常收尾 → 不算失败', () => {
    const err = captureTaskAgentRuntimeError(truncated);
    expect(resolveTaskAgentRunError({ failed: false, interrupted: false, output: 'slug.py 写好了, 12 passed' }, err, 'x')).toBeNull();
  });

  it('中途 status/error + 没有任何输出 → 仍算失败', () => {
    const err = captureTaskAgentRuntimeError(truncated);
    expect(resolveTaskAgentRunError({ failed: false, interrupted: false, output: '' }, err, 'x')).toContain('truncated');
  });

  it('真正的 error 事件 (不是 status) → 仍算失败', () => {
    const err = captureTaskAgentRuntimeError({ type: 'error', message: '429 rate limited' } as any);
    expect(resolveTaskAgentRunError({ failed: false, interrupted: false, output: '做了一半' }, err, 'x')).toBe('429 rate limited');
  });

  it('summary.failed 为真 → 失败, 带上错因', () => {
    const err = captureTaskAgentRuntimeError(truncated);
    expect(resolveTaskAgentRunError({ failed: true, interrupted: false, output: 'x' }, err, 'd')).toContain('truncated');
  });
});
