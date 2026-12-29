/**
 * 调用上限的空位 (Agent Hub → 调用 → 最多同时跑几个)
 *
 *   G-01 到上限不再直接失败: 排队, 前面的跑完一个就轮到下一个 (先到先跑); 排队时给成员输出一句「排队中 (Codex 2/2 在跑)」。
 *   G-02 按账号分别算: key 用账号 id (`codex:~/.codex-bnb1`), 两个 Codex 账号各有各的上限; 没有账号概念的家用 agentId。
 *   上限每次都现读 (getCap), 用户跑到一半把上限调大, 排着的马上能进。对话里停掉 = 退出排队。
 */

type Waiter = { resolve: (ok: boolean) => void; getCap: () => number | undefined };
const active = new Map<string, number>();
const queues = new Map<string, Waiter[]>();

export const slotsActive = (key: string): number => active.get(key) ?? 0;
export const slotsQueued = (key: string): number => queues.get(key)?.length ?? 0;

function wake(key: string): void {
  const q = queues.get(key);
  while (q?.length) {
    const cap = q[0].getCap();
    if (cap && slotsActive(key) >= cap) return;
    const w = q.shift()!;
    active.set(key, slotsActive(key) + 1);
    w.resolve(true);
  }
}

/**
 * 占一个位。返回释放函数; 排队时被停掉返回 null。
 * onQueued 只在真要排队时调一次 (n = 在跑几个, cap = 上限, ahead = 前面还有几个在排)。
 */
export async function acquireSlot(
  key: string, getCap: () => number | undefined,
  opts: { signal?: AbortSignal; onQueued?: (info: { running: number; cap: number; ahead: number }) => void } = {},
): Promise<(() => void) | null> {
  const release = () => {
    let done = false;
    return () => {
      if (done) return;
      done = true;
      active.set(key, Math.max(0, slotsActive(key) - 1));
      wake(key);
    };
  };
  const cap = getCap();
  if (!cap || (slotsActive(key) < cap && !slotsQueued(key))) {
    active.set(key, slotsActive(key) + 1);
    return release();
  }
  if (opts.signal?.aborted) return null;
  const q = queues.get(key) ?? [];
  queues.set(key, q);
  opts.onQueued?.({ running: slotsActive(key), cap, ahead: q.length });
  const ok = await new Promise<boolean>((resolve) => {
    const w: Waiter = { resolve, getCap };
    q.push(w);
    opts.signal?.addEventListener('abort', () => {
      const i = q.indexOf(w);
      if (i >= 0) { q.splice(i, 1); resolve(false); }
    }, { once: true });
  });
  return ok ? release() : null;
}

/** 上限改大了: 排着的能进几个进几个 (设置页保存后调) */
export function recheckSlots(): void { for (const k of queues.keys()) wake(k); }

export function __resetSlots(): void { active.clear(); queues.clear(); }
