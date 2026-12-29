import { flushSync } from 'react-dom';
import { getPanelLayout, setPanelLayout, type PanelLayoutMode } from './panelLayoutStore';


const SWAP_DURATION_MS = 560;
const SWAP_EASING = 'cubic-bezier(0.32, 0.72, 0, 1)';

function motionDisabled(): boolean {
  if (typeof window === 'undefined') return true;
  if (document.documentElement.getAttribute('data-motion') === 'off') return true;
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
}

function panes(): HTMLElement[] {
  const shell = document.querySelector('.neox-shell');
  if (!shell) return [];
  return ['.neox-shell__main', '.neox-shell__right'].flatMap((sel) => {
    const el = shell.querySelector(sel);
    return el instanceof HTMLElement ? [el] : [];
  });
}

const DRAG_THRESHOLD = 120;
const INTERACTIVE = 'button, a, input, textarea, select, [role="tab"], [role="button"], .sfc-tab, [contenteditable="true"]';

export function installSurfaceSwapDrag(chrome: HTMLElement): () => void {
  let start: { x: number; id: number; pane: HTMLElement } | null = null;
  let moved = false;

  const onDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    const layout = getPanelLayout();
    if (layout !== 'split' && layout !== 'swap') return;
    if ((e.target as Element | null)?.closest(INTERACTIVE)) return;
    const pane = chrome.closest('.neox-shell__right');
    if (!(pane instanceof HTMLElement)) return;
    start = { x: e.clientX, id: e.pointerId, pane };
    moved = false;
  };
  const onMove = (e: PointerEvent) => {
    if (!start || e.pointerId !== start.id) return;
    const dx = e.clientX - start.x;
    if (!moved) {
      if (Math.abs(dx) < 6) return;
      moved = true;
      chrome.setPointerCapture(e.pointerId);
      start.pane.getAnimations().forEach((a) => a.cancel());
      start.pane.style.zIndex = '2';
      document.body.style.cursor = 'grabbing';
    }
    /* 阻尼: 跟手但越拖越沉, 板子不会被一把甩出窗口 */
    const damped = Math.sign(dx) * Math.pow(Math.abs(dx), 0.88);
    start.pane.style.transform = `translateX(${damped}px) scale(0.985)`;
  };
  const onUp = (e: PointerEvent) => {
    if (!start || e.pointerId !== start.id) return;
    const { pane } = start;
    const dx = e.clientX - start.x;
    start = null;
    document.body.style.cursor = '';
    if (!moved) return;
    try { chrome.releasePointerCapture(e.pointerId); } catch { /* 已释放 */ }
    const layout = getPanelLayout();
    const towardChat = layout === 'split' ? dx < -DRAG_THRESHOLD : dx > DRAG_THRESHOLD;
    if (towardChat && !motionDisabled()) {
      /* 先把当前跟手位置交给 FLIP 当起点, 再清掉内联 transform */
      setPanelLayoutAnimated(layout === 'split' ? 'swap' : 'split', pane);
    } else {
      const from = pane.style.transform;
      pane.style.transform = '';
      if (from && !motionDisabled()) {
        pane.animate([{ transform: from }, { transform: 'none' }], { duration: 420, easing: 'cubic-bezier(0.34, 1.3, 0.5, 1)' })
          .onfinish = () => { pane.style.zIndex = ''; };
      } else {
        pane.style.zIndex = '';
      }
    }
  };

  chrome.addEventListener('pointerdown', onDown);
  chrome.addEventListener('pointermove', onMove);
  chrome.addEventListener('pointerup', onUp);
  chrome.addEventListener('pointercancel', onUp);
  return () => {
    chrome.removeEventListener('pointerdown', onDown);
    chrome.removeEventListener('pointermove', onMove);
    chrome.removeEventListener('pointerup', onUp);
    chrome.removeEventListener('pointercancel', onUp);
  };
}

/** 切版面; split ⇄ swap 之间带过场, 其余直接切。
 *  dragged: 拖拽松手时传进来的那块板 —— 它此刻带着跟手的内联 transform, 量完起点再清掉。 */
export function setPanelLayoutAnimated(next: PanelLayoutMode, dragged?: HTMLElement): void {
  const prev = getPanelLayout();
  const sideSwap = (prev === 'split' && next === 'swap') || (prev === 'swap' && next === 'split');
  const shell = document.querySelector('.neox-shell');
  if (!sideSwap || motionDisabled() || !shell?.classList.contains('has-surface')) {
    if (dragged) { dragged.style.transform = ''; dragged.style.zIndex = ''; }
    setPanelLayout(next);
    return;
  }

  const els = panes();
  for (const el of els) el.getAnimations().forEach((a) => a.cancel());
  /* 起点用视觉位置 (含跟手的 transform); 缩放是绕中心的, 用中心点算位移, 不受 scale 影响 */
  const center = (el: HTMLElement) => { const r = el.getBoundingClientRect(); return r.left + r.width / 2; };
  const before = els.map(center);
  const startScale = els.map((el) => (el === dragged ? 0.985 : 1));
  if (dragged) dragged.style.transform = '';
  flushSync(() => setPanelLayout(next));
  els.forEach((el, i) => {
    const dx = before[i]! - center(el);
    if (Math.abs(dx) < 1) { el.style.zIndex = ''; return; }
    /* 被拖的 / 往左走的那块浮在上面, 另一块沉下去: 交错时有前后层次 */
    el.style.zIndex = el === dragged || (!dragged && dx > 0) ? '2' : '1';
    const s0 = startScale[i]!;
    const anim = el.animate(
      [
        { transform: `translateX(${dx}px) scale(${s0})` },
        { transform: `translateX(${dx * 0.5}px) scale(0.97)`, offset: 0.45 },
        { transform: 'translateX(0) scale(1)' },
      ],
      { duration: SWAP_DURATION_MS, easing: SWAP_EASING },
    );
    anim.onfinish = anim.oncancel = () => { el.style.zIndex = ''; };
  });
}
