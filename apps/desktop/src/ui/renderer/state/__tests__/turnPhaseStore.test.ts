import { describe, expect, it } from 'vitest';
import { ingestRunState, getTurnPhase } from '../turnPhaseStore';

/* 只镜像运行时 run_state_changed 里显式登记的阶段, 不自己猜 */
describe('turnPhaseStore', () => {
  it('跟着 run_state_changed 走; idle 或没有阶段就清掉', () => {
    ingestRunState({ sessionId: 's1', status: 'running', phase: 'preparing', phaseDetail: '文件快照' });
    expect(getTurnPhase('s1')).toMatchObject({ phase: 'preparing', detail: '文件快照' });
    ingestRunState({ sessionId: 's1', status: 'running', phase: 'tool', phaseDetail: 'execute_shell' });
    expect(getTurnPhase('s1')).toMatchObject({ phase: 'tool', detail: 'execute_shell' });
    ingestRunState({ sessionId: 's1', status: 'idle' });
    expect(getTurnPhase('s1')).toBeUndefined();
  });

  it('各会话互不影响', () => {
    ingestRunState({ sessionId: 'a', status: 'running', phase: 'model' });
    ingestRunState({ sessionId: 'b', status: 'running', phase: 'preparing' });
    expect(getTurnPhase('a')?.phase).toBe('model');
    expect(getTurnPhase('b')?.phase).toBe('preparing');
  });
});
