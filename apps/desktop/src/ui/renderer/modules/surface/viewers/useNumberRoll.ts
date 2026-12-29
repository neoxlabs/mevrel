/**
 * 数字滚动 (I-13): 大数字 (tokens / 百分比 / 折合价) 首次出现或数据变化时, 从旧值滚到新值。
 *
 *   · requestAnimationFrame 驱动, 约 400ms, ease-out (三次) —— 起步快、收尾稳, 不回弹 (数字回弹像算错了)
 *   · 中途又变: 从当前显示的那个值接着滚, 不跳回旧值
 *   · 减少动效 (系统「减弱动态效果」或 Neox 动效档 off) 直接给真值, 不补帧
 *   · 只负责数值, 格式化交给调用方; 宽度抖动靠调用处的 tabular-nums
 *
 * 跟 agent-timeline/hooks/useCountUp 不是一回事: 那个是流式期间追赶增量 (只往上爬), 这个是两个确定值之间的过场。
 */

import React from 'react';

export const ROLL_MS = 400;

export const easeOutCubic = (t: number): number => 1 - Math.pow(1 - Math.min(1, Math.max(0, t)), 3);

/** elapsed 毫秒时该显示的值; 到点 (或 duration<=0) 精确返回 to, 调用方靠它判断结束 */
export function rollAt(from: number, to: number, elapsed: number, duration = ROLL_MS): number {
  if (duration <= 0 || elapsed >= duration) return to;
  return from + (to - from) * easeOutCubic(elapsed / duration);
}

/** 跟 panelSwapMotion / useFollowGlide 同一个判据: <html data-motion="off"> 或系统减弱动态效果 */
export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') return true;
  if (document.documentElement?.getAttribute('data-motion') === 'off') return true;
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
}

type Clock = {
  raf: (cb: (now: number) => void) => number;
  caf: (id: number) => void;
  now: () => number;
};

const realClock = (): Clock | null =>
  typeof requestAnimationFrame === 'function' && typeof performance !== 'undefined'
    ? { raf: (cb) => requestAnimationFrame(cb), caf: (id) => cancelAnimationFrame(id), now: () => performance.now() }
    : null;

/** 起一段滚动, 每帧回调当前值, 最后一帧一定是 to。返回取消函数。不依赖 React, 单测直接喂假时钟。 */
export function startRoll(from: number, to: number, onFrame: (v: number) => void, duration = ROLL_MS, clock: Clock | null = realClock()): () => void {
  if (!clock || from === to || duration <= 0) { onFrame(to); return () => {}; }
  const start = clock.now();
  let id = 0;
  let live = true;
  const tick = (now: number) => {
    if (!live) return;
    const v = rollAt(from, to, now - start, duration);
    onFrame(v);
    if (v !== to) id = clock.raf(tick);
  };
  id = clock.raf(tick);
  return () => { live = false; clock.caf(id); };
}

/** 显示值: null 原样透传 (调用方显示「—」); 第一次拿到数从 0 滚上去 */
export function useNumberRoll(target: number | null, duration = ROLL_MS): number | null {
  const [shown, setShown] = React.useState<number | null>(() => (target == null || prefersReducedMotion() ? target : 0));
  const shownRef = React.useRef(shown);
  React.useEffect(() => {
    const set = (v: number | null) => { shownRef.current = v; setShown(v); };
    if (target == null || !Number.isFinite(target)) { set(target); return; }
    if (prefersReducedMotion()) { set(target); return; }
    return startRoll(shownRef.current ?? 0, target, set, duration);
  }, [target, duration]);
  return shown;
}

/** 叶子组件: 只有这一小段文字每帧重渲染, 整行不动 */
export const RollingNumber: React.FC<{ value: number | null; format: (n: number) => string; empty?: string }> = ({ value, format, empty = '—' }) => {
  const v = useNumberRoll(value);
  return React.createElement(React.Fragment, null, v == null ? empty : format(v));
};
