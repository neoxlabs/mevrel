/**
 * 首页右下角「成品架 N」(UI 3.0 设计稿) —— 点开成品架 (LibraryPage)。
 * N = 所有会话做出来、文件还在的成品数, 来自 library:session-outputs (主进程 30 秒缓存)。
 */
import React, { useEffect, useState } from 'react';

const SHELF_COUNT_CACHE_KEY = 'neox.shelf.count.v1';

function readCachedShelfCount(): number | null {
  try {
    const raw = localStorage.getItem(SHELF_COUNT_CACHE_KEY);
    if (raw === null) return null;
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0 ? n : null;
  } catch {
    return null;
  }
}

export const ShelfButton: React.FC<{ isZh: boolean }> = ({ isZh }) => {
  const [count, setCount] = useState<number | null>(() => readCachedShelfCount());
  useEffect(() => {
    let alive = true;
    let idleId: number | null = null;
    const api = window.neox as unknown as { librarySessionOutputs?: () => Promise<{ items?: unknown[] }> };
    /* PERF P0-3: 启动阶段直接显示本地缓存角标，延迟到 8s 后空闲时再后台静默刷新，绝不与首屏抢主进程 */
    const runRefresh = () => {
      if (!alive || document.hidden) return;
      api.librarySessionOutputs?.()
        .then((r) => {
          if (!alive) return;
          const next = Array.isArray(r?.items) ? r.items.length : 0;
          setCount(next);
          try { localStorage.setItem(SHELF_COUNT_CACHE_KEY, String(next)); } catch {}
        })
        .catch(() => { /* 老主进程没有这个接口: 不显示数字 */ });
    };
    const timer = window.setTimeout(() => {
      const ric = (window as unknown as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback;
      if (typeof ric === 'function') idleId = ric(runRefresh, { timeout: 4000 });
      else runRefresh();
    }, 8000);
    return () => {
      alive = false;
      window.clearTimeout(timer);
      const cancelRic = (window as unknown as { cancelIdleCallback?: (id: number) => void }).cancelIdleCallback;
      if (idleId !== null && typeof cancelRic === 'function') cancelRic(idleId);
    };
  }, []);
  return (
    <button
      type="button"
      className="atl-shelf-btn"
      onClick={() => window.dispatchEvent(new CustomEvent('neox:open-shelf'))}
      title={isZh ? '成品架 — 所有任务做出来的东西' : 'Shelf — everything your tasks produced'}
    >
      <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" aria-hidden="true"><path d="m8 2 6 3-6 3-6-3z" /><path d="m2 8 6 3 6-3M2 11l6 3 6-3" /></svg>
      <span>{isZh ? '成品架' : 'Shelf'}</span>
      {count !== null && count > 0 && <em>{count}</em>}
    </button>
  );
};

export default ShelfButton;
