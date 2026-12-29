import { describe, it, expect } from 'vitest';
import { settleByTeamMembers, pickStatus } from '../mapTimeline';
import type { TimelineEntry } from '../../../utils/workspaceUtils';

const deleg = (id: string, status: 'running' | 'completed' = 'running'): TimelineEntry => ({
  id: `e-${id}`, type: 'agent_delegation', timestamp: 1, delegationAgentId: id, delegationStatus: status, delegationIsBackground: true,
} as unknown as TimelineEntry);

describe('settleByTeamMembers', () => {
  it('账本说被重启打断 → 卡片收成「已中断」, 步骤不再是 running (计时停)', () => {
    const e = deleg('a1');
    const [out] = settleByTeamMembers([e], new Map([['a1', 'interrupted']]));
    expect(out).not.toBe(e);
    expect(out.delegationStatus).toBe('interrupted');
    expect(pickStatus(out)).toBe('interrupted');
  });

  it('交付 / 失败 / 停掉各自映射; 暂停和卡住不动 (还可能接着干)', () => {
    const m = new Map([['c', 'completed'], ['f', 'failed'], ['s', 'aborted'], ['p', 'paused'], ['k', 'stalled']]);
    const out = settleByTeamMembers(['c', 'f', 's', 'p', 'k'].map((id) => deleg(id)), m);
    expect(out.map((x) => x.delegationStatus)).toEqual(['completed', 'error', 'aborted', 'running', 'running']);
    expect(pickStatus(out[1])).toBe('failed');
  });

  it('账本里没这个人 / 卡片本来就收尾了: 原样返回同一个数组', () => {
    const list = [deleg('x'), deleg('y', 'completed')];
    expect(settleByTeamMembers(list, new Map([['y', 'interrupted']]))).toBe(list);
    expect(settleByTeamMembers(list, undefined)).toBe(list);
  });

  it('同一条每次拿到同一个副本 (分段缓存要靠对象身份命中)', () => {
    const e = deleg('a1');
    const m = new Map([['a1', 'interrupted']]);
    expect(settleByTeamMembers([e], m)[0]).toBe(settleByTeamMembers([e], m)[0]);
  });
});
