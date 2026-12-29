/** I-05 交接行 / 换人行 / 额度提醒行: 从团队看板成员序列推出来; I-08 派成员的具名工具不再多出一张「完成 + JSON」卡 */
import { describe, it, expect } from 'vitest';
import { handoffInto, quotaAfter, handoffRoles, type HandoffMember } from '../toolCards/directorHandoff';
import { mapTimelineEntries } from '../mapTimeline';
import { __setExternalAgentTools, isMemberLaunch } from '../externalAgentTools';
import type { TimelineEntry } from '../../../utils/workspaceUtils';

const m = (over: Partial<HandoffMember> & { id: string }): HandoffMember => ({ status: 'running', startedAt: 0, ...over });

describe('handoffInto / quotaAfter', () => {
  it('额度到线后同一步换了一家: 「Codex → Antigravity · 额度到线」挂在接手那位上方, 停下那位下方不再说', () => {
    const members = [
      m({ id: 'a', model: 'codex', role: 'implement', task: '修登录', status: 'paused', pauseReason: 'rate_limit', startedAt: 10, endedAt: 50, external: true }),
      m({ id: 'b', model: 'antigravity', role: 'implement', task: '修登录 (接着)', startedAt: 60, external: true }),
    ];
    expect(handoffInto('b', members)).toMatchObject({ kind: 'quota', from: 'codex', to: 'antigravity' });
    expect(quotaAfter('a', members)).toBeNull();
  });

  it('额度到线还没人接: 停下那位下方一行「Codex · 额度到线」', () => {
    const members = [m({ id: 'a', model: 'codex', role: 'implement', status: 'paused', pauseReason: 'rate_limit', startedAt: 10, endedAt: 50, external: true })];
    expect(quotaAfter('a', members)).toEqual({ kind: 'quota', from: 'codex', fromRole: 'implement' });
    expect(handoffInto('a', members)).toBeNull();
  });

  it('断网暂停不算额度提醒', () => {
    const members = [m({ id: 'a', model: 'codex', status: 'paused', pauseReason: 'network', startedAt: 10, endedAt: 50, external: true })];
    expect(quotaAfter('a', members)).toBeNull();
  });

  it('失败后同一份任务书换一家 = 换人; 同一家 = 重跑', () => {
    const swap = [
      m({ id: 'a', model: 'codex', task: '写测试', status: 'failed', startedAt: 10, endedAt: 20, external: true }),
      m({ id: 'b', model: 'kimi_code', task: '写测试', startedAt: 30, external: true }),
    ];
    expect(handoffInto('b', swap)).toMatchObject({ kind: 'swap', from: 'codex', to: 'kimi_code' });
    const rerun = [swap[0], m({ id: 'b', model: 'codex', task: '写测试', startedAt: 30, external: true })];
    expect(handoffInto('b', rerun)?.kind).toBe('rerun');
  });

  it('一步做完交给下一步: 「Codex → Claude Code · 交接」, 悬停是角色', () => {
    const members = [
      m({ id: 'a', model: 'codex', role: 'implement', task: '实现', status: 'completed', startedAt: 10, endedAt: 40, external: true }),
      m({ id: 'b', model: 'claude_code', role: 'review', task: '审查', startedAt: 45, external: true }),
    ];
    const line = handoffInto('b', members);
    expect(line).toMatchObject({ kind: 'handoff', from: 'codex', to: 'claude_code' });
    expect(handoffRoles(line!, true)).toBe('实现 → 审查');
  });

  it('并行分工不画交接: 前一位做完后先有别人开始了', () => {
    const members = [
      m({ id: 'a', model: 'codex', role: 'implement', task: 'x', status: 'completed', startedAt: 10, endedAt: 40, external: true }),
      m({ id: 'c', model: 'antigravity', role: 'frontend', task: 'y', startedAt: 42, external: true }),
      m({ id: 'b', model: 'claude_code', role: 'review', task: 'z', startedAt: 45, external: true }),
    ];
    expect(handoffInto('b', members)).toBeNull();
    expect(handoffInto('c', members)?.kind).toBe('handoff');
  });

  it('同时在跑 / 还没结束的不算前一位; 全是自家模型不画; 看板里没有这位不画', () => {
    const overlap = [
      m({ id: 'a', model: 'codex', task: 't', status: 'running', startedAt: 10, external: true }),
      m({ id: 'b', model: 'antigravity', task: 't', startedAt: 20, external: true }),
    ];
    expect(handoffInto('b', overlap)).toBeNull();
    const own = [
      m({ id: 'a', model: 'deepseek-v4-flash', task: 't', status: 'failed', startedAt: 10, endedAt: 20 }),
      m({ id: 'b', model: 'deepseek-v4-pro', task: 't', startedAt: 30 }),
    ];
    expect(handoffInto('b', own)).toBeNull();
    expect(handoffInto('nobody', overlap)).toBeNull();
  });
});

describe('具名派成员工具 (codex_delegate → background_launched)', () => {
  __setExternalAgentTools([{ id: 'codex', displayName: 'Codex' }]);
  const entry = (output: string): TimelineEntry => ({
    id: 'x1', type: 'tool_result', toolName: 'codex_delegate', toolArgs: { prompt: '修登录' }, success: true, timestamp: 1, output,
  } as unknown as TimelineEntry);
  const launched = JSON.stringify({ status: 'background_launched', agentId: 'Codex-1', executor: 'Codex', still_running: true });

  it('认得出: 只认外部 Agent 工具 + background_launched', () => {
    expect(isMemberLaunch('codex_delegate', launched)).toBe(true);
    expect(isMemberLaunch('codex_delegate', 'Codex 完成（0.4 分钟）')).toBe(false);
    expect(isMemberLaunch('read_file', launched)).toBe(false);
  });

  it('时间线不再给它出卡 (成员卡已经有了); 直派的结果照样出外部 Agent 卡', () => {
    const items = (e: TimelineEntry) => mapTimelineEntries([e] as never) as unknown as Array<{ content?: { type: string } }>;
    expect(items(entry(launched)).some((s) => s.content?.type === 'external_agent')).toBe(false);
    expect(items(entry('Codex 完成（0.4 分钟）\n--- Codex 的输出 ---\n好了')).some((s) => s.content?.type === 'external_agent')).toBe(true);
  });
});
