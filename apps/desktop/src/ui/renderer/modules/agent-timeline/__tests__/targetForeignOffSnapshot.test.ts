/* 12-15: 成员子会话起 runner 时各广播一次自己的 off, 把统筹会话的目标横幅顶掉 15 秒 */
import { describe, expect, it } from 'vitest';
import { isForeignOffSnapshot, shallowEqualSnapshot, type TargetIndicatorState } from '../targetIndicatorStore';

describe('shallowEqualSnapshot × 块状态', () => {
  const base = {
    sessionId: 's', status: 'active', target: 't', rationale: null, createdAt: 1, updatedAt: 1, maxRunTimeMs: null,
    lastDoneCheck: null, abandonReason: null, elapsedMs: 0, subMissionCount: 2, completedSubMissions: 0, phase: 'execute',
    subMissions: [{ id: 'b1', description: 'x', status: 'in_progress', owner: 'Agent-1' }, { id: 'b2', description: 'y', status: 'pending' }],
  } as unknown as TargetIndicatorState;

  it('块从进行中变成待核验 (数量没变) 也算变化', () => {
    const next = { ...base, subMissions: [{ ...base.subMissions[0], status: 'review' as const }, base.subMissions[1]] };
    expect(shallowEqualSnapshot(base, next)).toBe(false);
  });

  it('什么都没变就是相等 (不多渲染)', () => {
    expect(shallowEqualSnapshot(base, { ...base, subMissions: base.subMissions.map((m) => ({ ...m })) })).toBe(true);
  });
});

describe('isForeignOffSnapshot', () => {
  const lead = { sessionId: 'session-lead', status: 'active' as const };

  it('别的会话 (成员子会话) 的 off 不顶掉当前目标', () => {
    expect(isForeignOffSnapshot(lead, { sessionId: 'Agent-1#7', status: 'off' })).toBe(true);
  });

  it('同一会话的 off 照常生效 (目标真结束了)', () => {
    expect(isForeignOffSnapshot(lead, { sessionId: 'session-lead', status: 'off' })).toBe(false);
  });

  it('别的会话有目标在跑就照常换 (横幅自己按当前会话过滤)', () => {
    expect(isForeignOffSnapshot(lead, { sessionId: 'session-other', status: 'active' })).toBe(false);
  });

  it('store 还是空的: 什么都收', () => {
    expect(isForeignOffSnapshot({ sessionId: null, status: 'off' }, { sessionId: 'Agent-1', status: 'off' })).toBe(false);
  });
});
