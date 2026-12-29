/* 一批会话「现在什么样」—— 主进程 session:glance (electron/ipc/sessionGlance.ts) 的渲染侧钩子。
 * 工作台卡片和全景墙共用; ids 变了就补拉, 窗口回到前台 / 每 20 秒刷新一次 (等你的状态会变)。 */
import { useEffect, useState } from 'react';

export interface SessionGlance {
  waiting: { kind: 'ask' | 'approval' | 'question'; text: string } | null;
  activity: string;
  lastLine: string;
  lastTs: number;
  /** 最后一轮被用户停下了 */
  stopped?: boolean;
  /** 最后一轮失败了 */
  failed?: boolean;
  /** 最近做出来的成品 (最多 3 个, 新的在前); 老主进程没有这个字段 */
  outputs?: Array<{ path: string; ext: string }>;
}

/** fresh: 绕过主进程缓存 —— 只给少量、要实时的 id 用 (正在跑的卡片快刷) */
export function useSessionGlance(ids: readonly string[], enabled = true, intervalMs = 30_000, fresh = false): Record<string, SessionGlance> {
  const [map, setMap] = useState<Record<string, SessionGlance>>({});
  const key = ids.join('|');
  useEffect(() => {
    if (!enabled || ids.length === 0) return;
    let alive = true;
    let inflight = false;
    const load = async () => {
      if (inflight) return;
      const api = (window as unknown as { neox?: Record<string, any> }).neox;
      if (typeof api?.sessionGlance !== 'function') return;
      inflight = true;
      try {
        const r = await api.sessionGlance(ids, fresh ? { fresh: true } : undefined).catch(() => null);
        if (!alive || !r) return;
        setMap((prev) => {
          let changed = false;
          for (const k of Object.keys(r)) {
            const a = prev[k];
            const b = r[k];
            if (!a || a.lastTs !== b.lastTs || a.lastLine !== b.lastLine || a.activity !== b.activity
              || a.stopped !== b.stopped || a.failed !== b.failed
              || (a.waiting?.text ?? '') !== (b.waiting?.text ?? '')
              || (a.outputs?.length ?? 0) !== (b.outputs?.length ?? 0)) {
              changed = true;
              break;
            }
          }
          return changed ? { ...prev, ...r } : prev;
        });
      } finally {
        inflight = false;
      }
    };
    /* PERF P0-3: 首屏错峰 260ms 拉取 glance，避免在 React 首次 hydration 瞬间触发冷缓存 SQLite 批扫 */
    const bootTimer = window.setTimeout(() => { if (alive && !document.hidden) void load(); }, fresh ? 0 : 260);
    const t = window.setInterval(() => { if (!document.hidden) void load(); }, intervalMs);
    const onFocus = () => { void load(); };
    const onVis = () => { if (!document.hidden) void load(); };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVis);
    return () => {
      alive = false;
      window.clearTimeout(bootTimer);
      window.clearInterval(t);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVis);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, enabled, intervalMs, fresh]);
  return map;
}
