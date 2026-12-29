import { describe, it, expect, beforeEach } from 'vitest';
import {
  shouldAutoCompact,
  acquireCompactLock,
  recordCompactFailure,
  resetAutoCompactState,
} from '../autoCompactGuard.js';

describe('AutoCompactGuard circuit breaker recovery', () => {
  beforeEach(() => {
    resetAutoCompactState();
  });

  function tripBreaker(): void {
    for (let i = 0; i < 3; i++) {
      acquireCompactLock();
      recordCompactFailure(new Error(`fail ${i}`));
    }
  }

  it('half-opens after the cooldown elapses', () => {
    tripBreaker();
    expect(shouldAutoCompact(170_000, 200_000).should).toBe(false);

    const realNow = Date.now;
    try {
      Date.now = () => realNow() + 4 * 60_000;   // 冷却 3 分钟 → 已过
      expect(shouldAutoCompact(170_000, 200_000).should).toBe(true);
    } finally {
      Date.now = realNow;
    }
  });

  it('bypasses the breaker once context is already overflowing', () => {
    tripBreaker();
    // 180K = 有效窗口 (200K - 20K 摘要预留): 再拦就是必定 context_length_exceeded
    expect(shouldAutoCompact(185_000, 200_000).should).toBe(true);
    // 没溢出且冷却未到 → 仍然拦
    expect(shouldAutoCompact(170_000, 200_000).should).toBe(false);
  });
});
