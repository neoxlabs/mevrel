import { useSyncExternalStore } from 'react';

export type TurnPhaseName = 'preparing' | 'model' | 'tool' | 'compacting';

export interface TurnPhaseMirror {
  phase: TurnPhaseName;
  detail?: string;
  since?: number;
}

const phases = new Map<string, TurnPhaseMirror>();
const listeners = new Set<() => void>();
let subscribed = false;

function notify(): void {
  for (const l of listeners) {
    try { l(); } catch { /* 单个订阅者异常不影响其它 */ }
  }
}

/** 收一条 run_state_changed (导出给单测; 正常由下面的 onStream 订阅喂) */
export function ingestRunState(data: {
  sessionId?: string; status?: string; phase?: string; phaseDetail?: string; phaseSince?: number;
}): void {
  const sid = data?.sessionId;
  if (!sid) return;
  const cur = phases.get(sid);
  if (data.status === 'idle' || !data.phase) {
    if (!cur) return;
    phases.delete(sid);
    notify();
    return;
  }
  const next: TurnPhaseMirror = { phase: data.phase as TurnPhaseName, detail: data.phaseDetail, since: data.phaseSince };
  if (cur && cur.phase === next.phase && cur.detail === next.detail) return;
  phases.set(sid, next);
  notify();
}

function ensureSubscribed(): void {
  if (subscribed) return;
  const api = (globalThis as { window?: { neox?: { onStream?: (cb: (d: any) => void) => unknown } } }).window?.neox;
  if (!api?.onStream) return;
  subscribed = true;
  api.onStream((d: any) => {
    if (d?.type === 'run_state_changed') ingestRunState(d);
  });
}

export function getTurnPhase(sessionId: string | null | undefined): TurnPhaseMirror | undefined {
  return sessionId ? phases.get(sessionId) : undefined;
}

export function useTurnPhase(sessionId: string | null | undefined): TurnPhaseMirror | undefined {
  ensureSubscribed();
  return useSyncExternalStore(
    (cb) => { listeners.add(cb); return () => { listeners.delete(cb); }; },
    () => getTurnPhase(sessionId),
    () => undefined,
  );
}
