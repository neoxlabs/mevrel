import { useLayoutEffect, useRef } from 'react';
import { getMotionSpeedScale, isMotionChannelEnabled } from '../../../state/motionPreferences';

/** 位移小于这个值不做动画 —— 也避免把普通重排误当成布局切换 */
export const FLIP_MIN_DELTA_PX = 24;
/** 位移动画时长 —— 300ms + Apple 风格平滑减速曲线，起手零延迟、落底柔顺 */
export const FLIP_DURATION_MS = 300;
const FLIP_EASING = 'cubic-bezier(0.22, 1, 0.36, 1)';

interface BoxSnapshot {
  top: number;
  left: number;
  width: number;
  height: number;
}

export function shouldPlayComposerFlip(input: {
  enabled: boolean;
  wasCentered: boolean;
  centered: boolean;
  startTop: number | null;
  endTop: number;
}): boolean {
  const { enabled, wasCentered, centered, startTop, endTop } = input;
  if (!enabled) return false;
  if (!wasCentered || centered) return false;
  if (startTop == null) return false;
  return Math.abs(startTop - endTop) >= FLIP_MIN_DELTA_PX;
}

function measureComposerBox(slot: HTMLElement): BoxSnapshot {
  const target = slot.querySelector<HTMLElement>('.atl-composer__box') ?? slot;
  const r = target.getBoundingClientRect();
  return { top: r.top, left: r.left, width: r.width, height: r.height };
}

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function useComposerFlip(centered: boolean, enabled = true) {
  const slotRef = useRef<HTMLDivElement | null>(null);
  const prevCenteredRef = useRef(centered);
  /** 居中态下实时追踪的可见卡片 (.atl-composer__box) 位置与尺寸 */
  const centeredBoxRef = useRef<BoxSnapshot | null>(null);
  const activeAnimRef = useRef<Animation | null>(null);
  const rafRef = useRef<number | null>(null);
  const clearTimerRef = useRef<number | null>(null);

  const cancelActive = (el?: HTMLElement | null) => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (clearTimerRef.current !== null) {
      window.clearTimeout(clearTimerRef.current);
      clearTimerRef.current = null;
    }
    if (activeAnimRef.current) {
      try { activeAnimRef.current.cancel(); } catch { /* ignore */ }
      activeAnimRef.current = null;
    }
    const node = el ?? slotRef.current;
    if (node) {
      node.style.transition = '';
      node.style.transform = '';
      node.style.transformOrigin = '';
      node.style.willChange = '';
    }
  };

  useLayoutEffect(() => {
    const slot = slotRef.current;
    const wasCentered = prevCenteredRef.current;
    prevCenteredRef.current = centered;
    if (!slot) return;

    if (centered) {
      /* 切回空态（如新建会话）时立即撤掉任何在途动画，确保零残留 */
      cancelActive(slot);
      const capture = () => {
        if (slotRef.current === slot) {
          centeredBoxRef.current = measureComposerBox(slot);
        }
      };
      capture();
      /* 居中态下输入多行文字、挂附件、兄弟节点 (如 WorkStarters/CodeEmptyTop) 挂载撑位、
       * 或窗口缩放都会改 slot 的真实 top，不一定触发 AgentTimelineView 重渲染。
       * 监听自身 + 舞台父容器尺寸变化，并在回车/点击发送前的捕获阶段刷新一次快照，
       * 保证 FLIP 起点与用户按回车那一毫秒的视觉位置 0px 误差。 */
      const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(capture) : null;
      ro?.observe(slot);
      const box = slot.querySelector<HTMLElement>('.atl-composer__box');
      if (box && box !== slot) ro?.observe(box);
      const stage = slot.parentElement;
      if (stage) ro?.observe(stage);
      const mo = stage && typeof MutationObserver !== 'undefined'
        ? new MutationObserver(() => requestAnimationFrame(capture))
        : null;
      if (stage && mo) mo.observe(stage, { childList: true });
      const captureOnSubmitIntent = (e: Event) => {
        if (e.type === 'keydown' && (e as KeyboardEvent).key !== 'Enter') return;
        capture();
      };
      slot.addEventListener('keydown', captureOnSubmitIntent, true);
      slot.addEventListener('pointerdown', captureOnSubmitIntent, true);
      window.addEventListener('resize', capture, { passive: true });
      return () => {
        ro?.disconnect();
        mo?.disconnect();
        slot.removeEventListener('keydown', captureOnSubmitIntent, true);
        slot.removeEventListener('pointerdown', captureOnSubmitIntent, true);
        window.removeEventListener('resize', capture);
      };
    }

    /* Last: 此刻 slot 已切换为 .atl-bottom-float 且在首帧绘制之前，量到的即终态 */
    cancelActive(slot);
    const endBox = measureComposerBox(slot);
    const startBox = centeredBoxRef.current;
    centeredBoxRef.current = null;

    const allow = enabled
      && isMotionChannelEnabled('composer')
      && !prefersReducedMotion()
      && (typeof document === 'undefined' || !document.hidden);
    if (!shouldPlayComposerFlip({
      enabled: allow,
      wasCentered,
      centered,
      startTop: startBox?.top ?? null,
      endTop: endBox.top,
    })) {
      return;
    }

    const durationMs = Math.round(FLIP_DURATION_MS * getMotionSpeedScale());

    const start = startBox as BoxSnapshot;
    const deltaY = start.top - endBox.top;
    const startCenterX = start.left + start.width / 2;
    const endCenterX = endBox.left + endBox.width / 2;
    const deltaX = Math.abs(startCenterX - endCenterX) >= 1 ? startCenterX - endCenterX : 0;
    /* 从居中窄卡 (640px) 过渡到底部宽卡 (720px) 时补一点克制的等比缩放，
     * 避免单帧宽度突跳，同时不拉伸文字/圆钮比例，也零触发布局重排与 ResizeObserver。 */
    const startScale = start.width > 0 && endBox.width > start.width + 8 ? 0.96 : 1;

    const slotRect = slot.getBoundingClientRect();
    const originX = endCenterX - slotRect.left;
    const originY = endBox.top - slotRect.top;
    slot.style.transformOrigin = `${originX.toFixed(1)}px ${originY.toFixed(1)}px`;
    slot.style.willChange = 'transform';

    const fromTransform = startScale !== 1
      ? `translate3d(${deltaX.toFixed(2)}px, ${deltaY.toFixed(2)}px, 0) scale(${startScale})`
      : `translate3d(${deltaX.toFixed(2)}px, ${deltaY.toFixed(2)}px, 0)`;
    const toTransform = startScale !== 1
      ? 'translate3d(0px, 0px, 0) scale(1)'
      : 'translate3d(0px, 0px, 0)';

    if (typeof slot.animate === 'function') {
      const cleanup = () => {
        if (clearTimerRef.current !== null) {
          window.clearTimeout(clearTimerRef.current);
          clearTimerRef.current = null;
        }
        activeAnimRef.current = null;
        slot.style.willChange = '';
        slot.style.transformOrigin = '';
      };
      const anim = slot.animate(
        [
          { transform: fromTransform },
          { transform: toTransform },
        ],
        {
          duration: durationMs,
          easing: FLIP_EASING,
          fill: 'none',
        },
      );
      activeAnimRef.current = anim;
      anim.onfinish = cleanup;
      anim.oncancel = cleanup;
      clearTimerRef.current = window.setTimeout(cleanup, durationMs + 150);
      return;
    }

    /* 兜底（如不支持 WAAPI 的测试环境）：退回轻量 CSS transition */
    slot.style.transition = 'none';
    slot.style.transform = fromTransform;
    rafRef.current = requestAnimationFrame(() => {
      if (slotRef.current !== slot) { cancelActive(slot); return; }
      slot.style.transition = `transform ${durationMs}ms ${FLIP_EASING}`;
      slot.style.transform = toTransform;
      const done = () => {
        slot.removeEventListener('transitionend', done);
        slot.removeEventListener('transitioncancel', done);
        cancelActive(slot);
      };
      slot.addEventListener('transitionend', done);
      slot.addEventListener('transitioncancel', done);
      clearTimerRef.current = window.setTimeout(done, durationMs + 150);
    });
  }, [centered, enabled]);

  useLayoutEffect(() => () => {
    cancelActive();
  }, []);

  return slotRef;
}
