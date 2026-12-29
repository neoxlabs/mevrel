
import { setRunTraceListener, type RunTrace } from '@mevrel/kernel/utils/runTrace.js';

export type TurnPhaseName = 'preparing' | 'model' | 'tool' | 'compacting';

export interface TurnPhaseState {
  sessionId: string;
  phase: TurnPhaseName;
  /** 人读细节: 「文件快照」/ 工具名 */
  detail?: string;
  /** 进入这个阶段的时刻 */
  since: number;
}

type Listener = (state: TurnPhaseState | null, sessionId: string) => void;

const phases = new Map<string, TurnPhaseState>();
const listeners = new Set<Listener>();

function emit(sessionId: string): void {
  const state = phases.get(sessionId) ?? null;
  for (const l of listeners) {
    try { l(state, sessionId); } catch { /* 订阅方出错不影响登记 */ }
  }
}

/** 登记阶段。跟当前一样 (阶段 + 细节都没变) 时不重复通知 */
export function setTurnPhase(sessionId: string, phase: TurnPhaseName, detail?: string): void {
  if (!sessionId) return;
  const cur = phases.get(sessionId);
  if (cur && cur.phase === phase && cur.detail === detail) return;
  phases.set(sessionId, { sessionId, phase, detail, since: Date.now() });
  emit(sessionId);
}

/** 回合结束 */
export function clearTurnPhase(sessionId: string): void {
  if (!sessionId || !phases.has(sessionId)) return;
  phases.delete(sessionId);
  emit(sessionId);
}

export function getTurnPhase(sessionId: string): TurnPhaseState | undefined {
  return phases.get(sessionId);
}

export function onTurnPhaseChange(listener: Listener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/* ── 从 runner 的 RUNTRACE 帧换算 ────────────────────────────────────────────
 * runner 进出每一层 (llm:stream / tool:<name> / autocompact) 都会 push / pop 一帧, 那就是
 * 显式标记, 这里只做翻译。只看顶层 run (子 Agent 的 run 挂在父 run 的 tool:agent 帧下面,
 * 父会话此刻就是「工具在跑」)。回合还没登记过 (没走 agenticRuntime.chat 的 run) 不管。 */
function phaseFromTrace(trace: RunTrace): { phase: TurnPhaseName; detail?: string } {
  const tools = trace.frames.filter((f) => f.phase === 'tool').map((f) => f.label.replace(/^tool:/, ''));
  if (tools.length > 0) return { phase: 'tool', detail: [...new Set(tools)].join(', ') };
  if (trace.frames.some((f) => f.phase === 'autocompact' || f.phase === 'recover')) return { phase: 'compacting' };
  return { phase: 'model' };
}

setRunTraceListener((trace) => {
  const sid = trace.sessionId;
  if (!sid || trace.parentRunId || trace.ended || !phases.has(sid)) return;
  const next = phaseFromTrace(trace);
  setTurnPhase(sid, next.phase, next.detail);
});

/** 测试用 */
export function __resetTurnPhaseForTest(): void {
  phases.clear();
  listeners.clear();
}
