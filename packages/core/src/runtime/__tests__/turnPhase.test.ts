import { describe, it, expect, afterEach } from 'vitest';
import { beginRun, endRun, __resetRunTraceForTest } from '@mevrel/kernel/utils/runTrace.js';
import { setTurnPhase, clearTurnPhase, getTurnPhase, onTurnPhaseChange } from '../turnPhase.js';

const SID = 'sess-phase';

afterEach(() => {
  clearTurnPhase(SID);
  __resetRunTraceForTest();
});

describe('turnPhase', () => {
  it('起跑准备的细节原样带出', () => {
    setTurnPhase(SID, 'preparing', '文件快照');
    expect(getTurnPhase(SID)).toMatchObject({ phase: 'preparing', detail: '文件快照' });
  });

  it('runner 的帧翻译成阶段: 开跑 → 模型; 工具帧 → 工具 (带名字); 压缩帧 → 整理上下文', () => {
    setTurnPhase(SID, 'preparing', '准备上下文');
    const trace = beginRun({ sessionId: SID });
    expect(getTurnPhase(SID)?.phase).toBe('model');

    const tool = trace.pushPhase('tool', 'tool:execute_shell');
    expect(getTurnPhase(SID)).toMatchObject({ phase: 'tool', detail: 'execute_shell' });
    trace.popPhase(tool);
    expect(getTurnPhase(SID)?.phase).toBe('model');

    const compact = trace.pushPhase('autocompact', 'autocompact');
    expect(getTurnPhase(SID)?.phase).toBe('compacting');
    trace.popPhase(compact);
    endRun(trace);
  });

  it('子 Agent 的 run 不改父会话的阶段 (父会话此刻是「工具在跑」)', () => {
    setTurnPhase(SID, 'preparing');
    const parent = beginRun({ sessionId: SID });
    parent.pushPhase('tool', 'tool:agent');
    const child = beginRun({ sessionId: SID, parentRunId: parent.runId });
    child.pushPhase('llm', 'llm:stream');
    expect(getTurnPhase(SID)).toMatchObject({ phase: 'tool', detail: 'agent' });
    endRun(child);
    endRun(parent);
  });

  it('没登记过的会话 (不是 chat 回合) 不凭帧凭空造阶段', () => {
    const trace = beginRun({ sessionId: 'not-a-turn' });
    trace.pushPhase('tool', 'tool:read_file');
    expect(getTurnPhase('not-a-turn')).toBeUndefined();
    endRun(trace);
  });

  it('阶段不变时不重复通知; 回合结束通知 null', () => {
    const seen: Array<string | null> = [];
    const off = onTurnPhaseChange((s, sid) => { if (sid === SID) seen.push(s ? s.phase : null); });
    setTurnPhase(SID, 'model');
    setTurnPhase(SID, 'model');
    setTurnPhase(SID, 'tool', 'x');
    clearTurnPhase(SID);
    off();
    expect(seen).toEqual(['model', 'tool', null]);
  });
});
