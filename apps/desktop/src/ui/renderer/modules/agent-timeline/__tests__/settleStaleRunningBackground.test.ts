import { describe, expect, it } from 'vitest';
import { settleStaleRunning } from '../mapTimeline';
import type { TimelineEntry } from '../../../utils/workspaceUtils';

const user = (id: string) => ({ id, type: 'user_message', content: 'x', timestamp: 1 }) as unknown as TimelineEntry;
const delegation = (id: string, background: boolean) => ({
  id, type: 'agent_delegation', pending: true, delegationStatus: 'running', delegationAgentId: id,
  delegationIsBackground: background, timestamp: 1,
}) as unknown as TimelineEntry;

describe('settleStaleRunning × 后台成员', () => {
  it('新一轮开始时, 还在跑的后台成员不被标成已停止', () => {
    const out = settleStaleRunning([user('u1'), delegation('Agent-1', true), user('u2')]);
    expect((out[1] as any).interrupted).toBeUndefined();
    expect((out[1] as any).delegationStatus).toBe('running');
  });

  it('前台派发卡照旧: 上一轮没收尾就是被停了', () => {
    const out = settleStaleRunning([user('u1'), delegation('Agent-2', false), user('u2')]);
    expect((out[1] as any).interrupted).toBe(true);
  });
});
