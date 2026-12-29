/**
 * Agent 线程这边的值守 (主进程和 Agent 线程只靠 sessions.json 互通):
 *   · 预热: 渲染层选中会话 / 输入框获得焦点 → 主进程写 warmAt → 这里见到就提前起好后台进程 (Codex app-server + 线程 resume)
 *   · 清理: 绑定没了 (会话被删) → 关掉它的后台进程
 * 一秒看一次文件 mtime, 没变就什么都不做, 很便宜。
 */
import type { BindingStore } from './types.js';

interface ResolverLike {
  warm: (sessionId: string) => Promise<void>;
  prune: () => void;
}

export function startOrchWorkerLoop(bindings: BindingStore, resolver: ResolverLike, intervalMs = 1000): () => void {
  const seen = new Map<string, number>();
  const timer = setInterval(() => {
    for (const b of bindings.list()) {
      if (!b.warmAt || b.warmAt <= (seen.get(b.sessionId) ?? 0)) continue;
      seen.set(b.sessionId, b.warmAt);
      /* 太旧的请求 (线程重启前留下的) 不理 */
      if (Date.now() - b.warmAt > 60_000) continue;
      void resolver.warm(b.sessionId);
    }
    resolver.prune();
  }, intervalMs);
  (timer as { unref?: () => void }).unref?.();
  return () => clearInterval(timer);
}
