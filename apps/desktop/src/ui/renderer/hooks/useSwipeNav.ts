/**
 * 两指左右滑 = 后退 / 前进 (11-29 清单 9.4, 学 Safari / Finder): 触控板两指横扫, 或鼠标侧键 (后退 / 前进)。
 *
 * Electron 在 mac 上的 'swipe' 事件只认三指且要系统设置配合, 所以直接听 wheel:
 *   · 横向为主 (|dx| > 1.5 |dy|) 才累计; 手底下是能横滚的东西 (表格 / 代码 / 横滚条) 且还没滚到头, 让给它
 *   · 累计到 ±140 触发一次, 一次手势只触发一次 (停 220ms 算手势结束)
 *   · 边上一个小箭头跟手长出来, 让人知道「再滑一点就回去了」
 * 方向: 两指往右扫 (deltaX < 0) = 后退, 往左扫 = 前进, 跟浏览器一致。
 */
import { useEffect, useRef } from 'react';

export type SwipeState = { acc: number; last: number; fired: boolean };
export const SWIPE_FIRE = 140;
const IDLE_MS = 220;

/** 纯函数: 吃一个 wheel 增量, 吐新状态 + 要不要触发 */
export function swipeStep(s: SwipeState, dx: number, dy: number, now: number): { s: SwipeState; fire?: 'back' | 'forward' } {
  const fresh = now - s.last > IDLE_MS;
  let acc = fresh ? 0 : s.acc;
  let fired = fresh ? false : s.fired;
  if (Math.abs(dx) <= Math.abs(dy) * 1.5) return { s: { acc, last: now, fired } };
  acc += dx;
  if (!fired && Math.abs(acc) >= SWIPE_FIRE) {
    fired = true;
    return { s: { acc, last: now, fired }, fire: acc < 0 ? 'back' : 'forward' };
  }
  return { s: { acc, last: now, fired } };
}

/** 手底下有没有还能往这个方向横滚的东西 (到 root 为止) */
function canScrollX(from: EventTarget | null, root: HTMLElement, dx: number): boolean {
  let el = from instanceof HTMLElement ? from : null;
  while (el && el !== root) {
    if (el.scrollWidth > el.clientWidth + 1) {
      const ov = getComputedStyle(el).overflowX;
      if (ov === 'auto' || ov === 'scroll') {
        if (dx < 0 ? el.scrollLeft > 0 : el.scrollLeft + el.clientWidth < el.scrollWidth - 1) return true;
      }
    }
    if (el.closest('.monaco-editor, .xterm')) return true;
    el = el.parentElement;
  }
  return false;
}

/**
 * root 传元素本身 (调用方用 useState 的回调 ref 拿): 页面在列表 / 详情之间换外壳时, 监听要跟着换到新元素上。
 * 箭头用 fixed 定位挂在 body 上, 不受 root 自己滚动的影响。
 */
export function useSwipeNav(root: HTMLElement | null, opts: { onBack?: () => void; onForward?: () => void }): void {
  const cb = useRef(opts);
  cb.current = opts;
  useEffect(() => {
    if (!root) return;
    let s: SwipeState = { acc: 0, last: 0, fired: false };
    let ind: HTMLDivElement | null = null;
    let hideT = 0;
    let cachedRect: DOMRect | null = null;
    let rectStamp = 0;
    const show = (acc: number) => {
      const dir = acc < 0 ? 'back' : 'forward';
      if ((dir === 'back' && !cb.current.onBack) || (dir === 'forward' && !cb.current.onForward)) return;
      if (!ind) {
        ind = document.createElement('div');
        ind.className = 'nx-swipe-ind';
        ind.innerHTML = '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M10 3.5 5.5 8l4.5 4.5"/></svg>';
        document.body.appendChild(ind);
      }
      const now = performance.now();
      if (!cachedRect || now - rectStamp > IDLE_MS) {
        cachedRect = root.getBoundingClientRect();
        rectStamp = now;
      }
      const r = cachedRect;
      const p = Math.min(1, Math.abs(acc) / SWIPE_FIRE);
      ind.dataset.dir = dir;
      ind.style.top = `${r.top + r.height / 2 - 16}px`;
      ind.style.left = dir === 'back' ? `${r.left + 8}px` : `${r.right - 40}px`;
      ind.style.opacity = String(p);
      ind.style.setProperty('--p', String(p));
      window.clearTimeout(hideT);
      hideT = window.setTimeout(() => { if (ind) ind.style.opacity = '0'; cachedRect = null; }, IDLE_MS);
    };
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey) return;
      /* 竖向滚动零开销短路: 先判 |dx| > 1.5|dy| 再查 canScrollX,
       * 避免每次竖滚都爬整条祖先 DOM 调 getComputedStyle 触发重排。 */
      if (Math.abs(e.deltaX) <= Math.abs(e.deltaY) * 1.5) return;
      if (canScrollX(e.target, root, e.deltaX)) return;
      const r = swipeStep(s, e.deltaX, e.deltaY, performance.now());
      s = r.s;
      if (!s.fired) show(s.acc);
      if (r.fire === 'back') cb.current.onBack?.();
      if (r.fire === 'forward') cb.current.onForward?.();
      if (r.fire && ind) ind.style.opacity = '0';
    };
    /* 鼠标侧键: 3 = 后退, 4 = 前进 */
    const onMouse = (e: MouseEvent) => {
      if (e.button === 3 && cb.current.onBack) { e.preventDefault(); cb.current.onBack(); }
      if (e.button === 4 && cb.current.onForward) { e.preventDefault(); cb.current.onForward(); }
    };
    root.addEventListener('wheel', onWheel, { passive: true });
    root.addEventListener('mouseup', onMouse);
    return () => {
      root.removeEventListener('wheel', onWheel);
      root.removeEventListener('mouseup', onMouse);
      window.clearTimeout(hideT);
      ind?.remove();
    };
  }, [root]);
}
