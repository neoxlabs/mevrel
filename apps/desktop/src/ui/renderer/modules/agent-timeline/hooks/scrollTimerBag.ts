/**
 * Small cancellable timer / rAF / disposer bag for timeline scroll hooks.
 * Ensures delayed restore/expand/drag callbacks never outlive a session switch,
 * user scroll override, or component unmount.
 */
export interface ScrollTimerBag {
  timeout: (fn: () => void, ms: number) => void;
  raf: (fn: () => void) => void;
  clearAll: () => void;
}

export function createScrollTimerBag(): ScrollTimerBag {
  const timeouts = new Set<number>();
  const rafs = new Set<number>();
  return {
    timeout(fn, ms) {
      const id = window.setTimeout(() => {
        timeouts.delete(id);
        fn();
      }, ms);
      timeouts.add(id);
    },
    raf(fn) {
      const id = window.requestAnimationFrame(() => {
        rafs.delete(id);
        fn();
      });
      rafs.add(id);
    },
    clearAll() {
      for (const id of timeouts) window.clearTimeout(id);
      timeouts.clear();
      for (const id of rafs) window.cancelAnimationFrame(id);
      rafs.clear();
    },
  };
}

/**
 * Attach pointer-capture drag listeners for the timeline scroll rail with
 * safe `hasPointerCapture` guard and an unmount-safe disposer.
 */
export function attachScrollRailDrag(opts: {
  target: HTMLElement;
  pointerId: number;
  clientY: number;
  onMove: (clientY: number) => void;
  onEnd: () => void;
}): () => void {
  const { target, pointerId, clientY, onMove, onEnd } = opts;
  try { target.setPointerCapture(pointerId); } catch { /* ignore */ }
  onMove(clientY);
  let active = true;
  const handleMove = (e: PointerEvent) => onMove(e.clientY);
  const cleanup = () => {
    if (!active) return;
    active = false;
    try {
      if (target.hasPointerCapture?.(pointerId)) target.releasePointerCapture(pointerId);
    } catch { /* ignore */ }
    window.removeEventListener('pointermove', handleMove);
    window.removeEventListener('pointerup', cleanup);
    window.removeEventListener('pointercancel', cleanup);
    onEnd();
  };
  window.addEventListener('pointermove', handleMove, { passive: true });
  window.addEventListener('pointerup', cleanup, { once: true });
  window.addEventListener('pointercancel', cleanup, { once: true });
  return cleanup;
}

