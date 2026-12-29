import { describe, expect, it } from 'vitest';
import { derivePhase, phaseLabel } from './agentPhase';
import type { TimelineEntry } from '../../utils/workspaceUtils';

let seq = 0;
const e = (type: string, extra: Partial<TimelineEntry> = {}): TimelineEntry =>
  ({ id: `e${seq++}`, type, title: '', timestamp: seq, ...extra }) as TimelineEntry;
const base = { streaming: true, approval: false, error: false, justDone: false };
const user = e('user_message');

describe('derivePhase', () => {
  it('不在跑: 空闲 / 完成 / 出错, 审批压过一切', () => {
    expect(derivePhase({ ...base, streaming: false, events: [] }).phase).toBe('idle');
    expect(derivePhase({ ...base, streaming: false, justDone: true, events: [] }).phase).toBe('done');
    expect(derivePhase({ ...base, streaming: false, error: true, events: [] }).phase).toBe('error');
    expect(derivePhase({ ...base, approval: true, events: [] }).phase).toBe('approval');
  });

  it('刚发出去一个字没回 = 连接中; 看门狗报慢 = 连接较慢', () => {
    const old = e('assistant_message', { detail: '上一轮的回答' });
    expect(derivePhase({ ...base, events: [old, user] }).phase).toBe('connecting');
    expect(derivePhase({ ...base, status: '连接较慢, 等待响应中…', events: [user] }).phase).toBe('slow');
  });

  /* 11-10: 回合卡在起跑前的文件快照上 4 分钟, 界面一直写「连接中」, 看着像网络问题 */
  it('运行时显式报「准备中」时照实写在准备什么, 不写连接中; 报了在请求模型才是连接中', () => {
    const prep = derivePhase({ ...base, events: [user], turnPhase: { phase: 'preparing', detail: '文件快照' } });
    expect(prep).toMatchObject({ phase: 'preparing', detail: '文件快照' });
    expect(phaseLabel(prep.phase, true, prep.detail)).toBe('准备中 · 文件快照');
    expect(derivePhase({ ...base, events: [user], turnPhase: { phase: 'model' } }).phase).toBe('connecting');
    expect(derivePhase({ ...base, events: [user], turnPhase: { phase: 'compacting' } }).phase).toBe('compacting');
  });

  it('推理流在出 = 思考; 正文流在出 = 回复; 正文条目还空着仍算思考', () => {
    expect(derivePhase({ ...base, events: [user, e('thinking', { pending: true })] }).phase).toBe('thinking');
    expect(derivePhase({ ...base, events: [user, e('assistant_message', { pending: true, detail: '好的' })] }).phase).toBe('writing');
    expect(derivePhase({ ...base, events: [user, e('assistant_message', { pending: true, detail: '' })] }).phase).toBe('thinking');
  });

  it('工具按名字分: 计划 / 子 Agent / 询问 / 普通工具', () => {
    const t = (toolName: string) => derivePhase({ ...base, events: [user, e('tool_call', { pending: true, toolName })] }).phase;
    expect(t('update_plan')).toBe('planning');
    expect(t('task_create')).toBe('planning');
    expect(t('agent')).toBe('delegating');
    expect(t('ask_user')).toBe('asking');
    expect(t('read_file')).toBe('tool');
  });

  it('工具跑完、模型还没开口 = 整理结果; 刚更新完计划 = 规划', () => {
    expect(derivePhase({ ...base, events: [user, e('tool_result', { toolName: 'read_file' })] }).phase).toBe('working');
    expect(derivePhase({ ...base, events: [user, e('thinking'), e('plan', { title: '已更新' })] }).phase).toBe('planning');
  });

  it('重试 / 换线路 / 压缩 由状态文案的硬信号判定, 带进度', () => {
    const r = derivePhase({ ...base, status: '响应超时，重试中 (2/3)', events: [user, e('thinking', { pending: true })] });
    expect(r).toMatchObject({ phase: 'retrying', detail: '2/3' });
    expect(derivePhase({ ...base, status: '正在切换到备用 Provider: x', events: [user] }).phase).toBe('failover');
    expect(derivePhase({ ...base, events: [user, e('context_compaction', { pending: true })] }).phase).toBe('compacting');
  });

  it('上一轮的条目不算这一轮', () => {
    const prev = e('thinking', { pending: true });
    expect(derivePhase({ ...base, events: [prev, user] }).phase).toBe('connecting');
  });
});

describe('phaseLabel', () => {
  it('中英文 + 进度', () => {
    expect(phaseLabel('retrying', true, '2/3')).toBe('重试中 2/3');
    expect(phaseLabel('planning', false)).toBe('Planning');
  });

  it('提问卡 (type ask_user) 在等 → 等你回答, 不管在不在跑 (F30)', () => {
    const ask = e('ask_user', { pending: true, askUserStatus: 'waiting' } as Partial<TimelineEntry>);
    expect(derivePhase({ ...base, streaming: false, events: [user, ask] }).phase).toBe('asking');
    expect(derivePhase({ ...base, events: [user, ask] }).phase).toBe('asking');
  });

  it('被停下的一轮刚结束 → 已停下, 不是完成 (F57)', () => {
    const stoppedUser = e('user_message', { turnStopped: true } as Partial<TimelineEntry>);
    expect(derivePhase({ ...base, streaming: false, justDone: true, events: [stoppedUser, e('thinking')] }).phase).toBe('stopped');
    expect(derivePhase({ ...base, streaming: false, justDone: true, events: [user, e('thinking')] }).phase).toBe('done');
  });

  it('本轮落了失败卡 → 出错, 不亮「完成」(11-11 断网实拍)', () => {
    expect(derivePhase({ ...base, streaming: false, justDone: true, events: [user, e('runner_error')] }).phase).toBe('error');
    /* 上一轮的失败卡不算这一轮 */
    expect(derivePhase({ ...base, streaming: false, justDone: true, events: [user, e('runner_error'), user, e('thinking')] }).phase).toBe('done');
  });
});
