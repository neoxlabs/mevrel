/**
 * V-23 手机那一半 (只做接线): 审批 / 提问 / 一轮结束经转发器报到 phoneAttention,
 * 有推送通道的发行版登记接收方 (pilotPhoneLink.attachAttentionPush) 决定推不推; 没人登记就什么都不发生。
 * 子 agent 冒上来的审批带成员名; 子 agent 自己的轮次结束不算。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../index.js', () => ({
  getMobileBridgeServer: () => ({ listConns: () => [], pushToSessionSubscribers: () => {} }),
  notifyDesktopMobileActiveSession: vi.fn(),
}));
vi.mock('@mevrel/platform/platform/sessionContext.js', () => ({
  SessionContext: { get: () => ({ appendMessage: async () => {} }), onAppend: () => () => {} },
}));
vi.mock('../log.js', () => ({ bridgeLog: () => {}, flushBridgeLogSync: () => {}, BRIDGE_LOG_FILE: '/dev/null' }));

import { _clearAllForwarderStateForTest, handleStreamEvent } from '../agentStreamForwarder.js';
import { setPhoneAttentionSink, notePhoneAttention, type PhoneAttention } from '../phoneAttention.js';

const seen: PhoneAttention[] = [];
beforeEach(() => {
  seen.length = 0;
  _clearAllForwarderStateForTest();
  setPhoneAttentionSink((n) => seen.push(n));
});
afterEach(() => { setPhoneAttentionSink(null); });

describe('转发器 → 手机待办', () => {
  it('子 agent 冒上来的审批: 标出成员 + 命令', async () => {
    await handleStreamEvent({ type: 'approval_needed', sessionId: 's1', requestId: 'perm_1', toolName: 'execute_shell', args: { command: 'npm publish' }, agent: { id: 'A', name: 'Shell' } });
    expect(seen).toEqual([{ kind: 'approval', sessionId: 's1', title: 'Shell 需要你确认', body: 'npm publish' }]);
  });

  it('提问 / 一轮结束; 子 agent 的轮次不算', async () => {
    await handleStreamEvent({ type: 'ask_user_needed', sessionId: 's1', requestId: 'ask_1', questions: [{ question: '用哪个库?' }] });
    await handleStreamEvent({ type: 'turn_complete', sessionId: 's1' });
    await handleStreamEvent({ type: 'turn_complete', sessionId: 's1', taskAgentId: 'Agent-1' });
    expect(seen.map((n) => n.kind)).toEqual(['ask', 'done']);
    expect(seen[0]!.body).toBe('用哪个库?');
  });

  it('没人登记 (开源版) 就什么都不发生', () => {
    setPhoneAttentionSink(null);
    expect(() => notePhoneAttention({ kind: 'done', sessionId: 's1', title: 't', body: '' })).not.toThrow();
    expect(seen).toEqual([]);
  });
});
