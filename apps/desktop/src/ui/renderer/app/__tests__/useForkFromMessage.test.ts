/**
 * 「从这里分叉」界面侧的两个判断: 还在跑的那一轮不让分 (分出去是半截), 失败文案按原因说人话。
 * 两套日志怎么切见 electron/services/__tests__/sessionFork.test.ts。
 */
import { describe, it, expect } from 'vitest';
import { forkFailureText, forkTargetsRunningTurn } from '../useForkFromMessage';

const tl = [
  { id: 'u1', type: 'user_message' }, { id: 'a1', type: 'assistant_message' },
  { id: 'u2', type: 'user_message' }, { id: 't2', type: 'tool_call' },
];

describe('forkTargetsRunningTurn', () => {
  it('会话在跑、点的是最后一轮 → 拦', () => {
    expect(forkTargetsRunningTurn(tl, 'u2', true)).toBe(true);
    expect(forkTargetsRunningTurn(tl, 't2', true)).toBe(true);
  });
  it('会话在跑、点的是更早的一轮 → 放行 (那一轮早收尾了)', () => {
    expect(forkTargetsRunningTurn(tl, 'a1', true)).toBe(false);
  });
  it('会话没在跑 → 放行', () => {
    expect(forkTargetsRunningTurn(tl, 'u2', false)).toBe(false);
  });
});

describe('forkFailureText', () => {
  it('按原因给一句话, 中英各一套', () => {
    expect(forkFailureText('cloud-session', true)).toBe('云端会话暂不支持分叉');
    expect(forkFailureText('history-mismatch', true)).toContain('对不上');
    expect(forkFailureText(undefined, false)).toBe('Fork failed');
  });
});
