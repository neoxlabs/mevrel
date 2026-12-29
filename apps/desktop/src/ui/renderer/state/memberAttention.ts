import { useSyncExternalStore } from 'react';
import { HUB_NAME } from '../modules/agentHub/hubNames';

export interface MemberWaiting {
  agentId: string;
  /** 给人看的名字 (成员名 / 外部 Agent 名) */
  name: string;
  /** 它跑的模型 / 外部 Agent id —— 界面据此挂 logo */
  model?: string;
  /** 它停在的那一行 */
  prompt: string;
  since: number;
}

/** sub_agent 事件里这边要用的几项 */
export interface SubAgentAttentionEvent {
  action?: string;
  agentId?: string;
  name?: string;
  description?: string;
  status?: string;
  model?: string;
  awaitingInput?: string;
  background?: boolean;
}

/** 成员给人看的名字: 派活时起的名字 → 外部 Agent 的产品名 → 成员 id (Codex-1 这种) */
export function memberLabel(ev: { name?: string; model?: string; agentId?: string }): string {
  return (ev.name && ev.name.trim()) || (ev.model ? HUB_NAME[ev.model] : undefined) || ev.agentId || '';
}

const bySession = new Map<string, MemberWaiting[]>();
const listeners = new Set<() => void>();
const EMPTY: MemberWaiting[] = [];

function emit(): void {
  for (const fn of listeners) { try { fn(); } catch { /* ignore */ } }
}

export function ingestMemberAttention(sessionId: string, ev: SubAgentAttentionEvent, now = Date.now()): MemberWaiting | null {
  if (!sessionId || !ev?.agentId) return null;
  const list = bySession.get(sessionId) ?? EMPTY;
  const idx = list.findIndex((m) => m.agentId === ev.agentId);
  const ended = ev.action === 'done' || ev.action === 'aborted' || (ev.status && ev.status !== 'running');
  const prompt = !ended && typeof ev.awaitingInput === 'string' ? ev.awaitingInput.trim() : '';
  if (!prompt) {
    if (idx < 0) return null;
    const next = list.filter((_, i) => i !== idx);
    if (next.length) bySession.set(sessionId, next); else bySession.delete(sessionId);
    emit();
    return null;
  }
  if (idx >= 0 && list[idx]!.prompt === prompt) return null;
  const entry: MemberWaiting = {
    agentId: ev.agentId,
    name: memberLabel(ev),
    ...(ev.model ? { model: ev.model } : {}),
    prompt,
    since: idx >= 0 ? list[idx]!.since : now,
  };
  bySession.set(sessionId, idx >= 0 ? list.map((m, i) => (i === idx ? entry : m)) : [...list, entry]);
  emit();
  return idx >= 0 ? null : entry;
}

/** 用户点了停 / 看过了: 先从界面上撤掉 (引擎的收尾事件随后也会撤, 幂等) */
export function dismissMemberAttention(sessionId: string, agentId: string): void {
  ingestMemberAttention(sessionId, { agentId, action: 'done' });
}

export function getMembersWaiting(sessionId: string | null | undefined): MemberWaiting[] {
  return (sessionId && bySession.get(sessionId)) || EMPTY;
}

export function useMembersWaiting(sessionId: string | null | undefined): MemberWaiting[] {
  return useSyncExternalStore(
    (fn) => { listeners.add(fn); return () => { listeners.delete(fn); }; },
    () => getMembersWaiting(sessionId),
    () => EMPTY,
  );
}

export function _resetMemberAttentionForTest(): void {
  bySession.clear();
  listeners.clear();
}
