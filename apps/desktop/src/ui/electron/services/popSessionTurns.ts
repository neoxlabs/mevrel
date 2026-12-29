export interface PoppableSession {
  popItem(): Promise<unknown | null>;
  addItems(items: unknown[]): Promise<void>;
}

export function isRealUserItem(item: unknown): boolean {
  const it = item as { type?: string; data?: { role?: string; content?: unknown } } | null;
  if (!it || it.type !== 'message' || it.data?.role !== 'user') return false;
  const c = it.data.content;
  /* Anthropic 形状的工具结果也挂在 user 角色上 —— 不是人说的话 */
  if (Array.isArray(c) && c.length > 0 && c.every((p) => (p as { type?: string })?.type === 'tool_result')) return false;
  return true;
}

/** @returns 实际撤掉的轮数 */
export async function popSessionTurns(session: PoppableSession, count: number): Promise<number> {
  let done = 0;
  for (let t = 0; t < Math.max(1, count); t++) {
    const popped: unknown[] = [];
    let found = false;
    for (;;) {
      const it = await session.popItem();
      if (!it) break;
      popped.push(it);
      if (isRealUserItem(it)) { found = true; break; }
    }
    if (!found) {
      if (popped.length) await session.addItems(popped.reverse());
      break;
    }
    done++;
  }
  return done;
}
