import { AsyncLocalStorage } from 'node:async_hooks';

/** 主线审批卡上标「是谁在问」: 成员 id + 给人看的名字 + 它跑的模型 (界面据此挂 logo) */
export interface SubAgentAsker {
  id: string;
  name?: string;
  model?: string;
}

const store = new AsyncLocalStorage<SubAgentAsker>();

export function runInSubAgentSession<T>(subSessionId: string, fn: () => T, meta?: { name?: string; model?: string }): T {
  return store.run({ id: subSessionId, ...(meta?.name ? { name: meta.name } : {}), ...(meta?.model ? { model: meta.model } : {}) }, fn);
}

export function currentSubAgentSessionId(): string | undefined {
  return store.getStore()?.id;
}

/** 当前在哪个成员里 (不在子 agent 里 = undefined, 即主 agent 自己) */
export function currentSubAgentAsker(): SubAgentAsker | undefined {
  const s = store.getStore();
  return s ? { ...s } : undefined;
}
