import { useEffect, useRef, useState } from 'react';
import { msSinceStreamFreeze } from '../../state/streamActivity';
import { isTimelineUserScrollGuardActive } from './timelineScrollGuard';


const STREAM_LAG_S = 0.15;
const STREAM_MAX_CPS = 1500;
const DRAIN_LAG_S = 0.25;
const DRAIN_MIN_CPS = 300;
const DRAIN_MAX_CPS = 2400;
const RATE_TAU_MS = 80;
/* 渲染跟不上 (帧间隔明显超过 60fps) 时隔帧提交, 把主线程让给布局 —— 推进速度不变, 只是少画一半 */
const SLOW_FRAME_MS = 28;
export const FLUSH_TAIL = 80;

export interface PacerState {
  /** 已显示的字数 (带小数, 小数部分是下一帧的进度) */
  shown: number;
  /** 当前速度, 字 / 秒 */
  rate: number;
}

/** 推进一帧。纯函数, 便于测试。 */
export function pacerStep(s: PacerState, targetLen: number, streaming: boolean, dtMs: number): PacerState {
  const dt = Math.max(0, Math.min(64, dtMs));
  const backlog = Math.max(0, targetLen - s.shown);
  if (backlog <= 0) return { shown: Math.min(s.shown, targetLen), rate: streaming ? s.rate * 0.5 : 0 };
  const desired = streaming
    ? Math.min(STREAM_MAX_CPS, backlog / STREAM_LAG_S)
    : Math.min(DRAIN_MAX_CPS, Math.max(DRAIN_MIN_CPS, backlog / DRAIN_LAG_S));
  const k = 1 - Math.exp(-dt / RATE_TAU_MS);
  const rate = s.rate + (desired - s.rate) * k;
  const shown = Math.min(targetLen, s.shown + (rate * dt) / 1000);
  return { shown, rate };
}

function safeEnd(text: string, index: number): number {
  if (index <= 0 || index >= text.length) return Math.max(0, Math.min(index, text.length));
  const code = text.charCodeAt(index);
  /* 不切在 UTF-16 代理对中间, 否则半个 emoji 渲染成替换符 */
  if (code >= 0xdc00 && code <= 0xdfff) return index - 1;
  return index;
}

/**
 * 返回此刻该显示的那一截文字。
 *   streaming: 上游还在出字。结束后会用收尾速度把剩下的吐完 (同样平滑), 不是一下落地。
 *   instant: 立刻显示全文 (用户按了停止 —— 停止的语义是「立刻静止」)。
 */
export function useStreamPacer(content: string, streaming: boolean, instant = false): string {
  const [visible, setVisible] = useState(content);
  const latestRef = useRef(content);
  const streamingRef = useRef(streaming);
  const stateRef = useRef<PacerState>({ shown: content.length, rate: 0 });
  const endRef = useRef(content.length);
  const rafRef = useRef<number | null>(null);
  const lastAtRef = useRef<number | null>(null);
  const skipRef = useRef(false);

  const stop = () => {
    if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    rafRef.current = null;
    lastAtRef.current = null;
  };

  useEffect(() => {
    latestRef.current = content;
    streamingRef.current = streaming;

    /* 内容变短 (重试 / 编辑 / 换了一条) → 直接对齐, 不倒着「删字」 */
    if (content.length < endRef.current) {
      stateRef.current = { shown: content.length, rate: 0 };
      endRef.current = content.length;
      setVisible(content);
    }

    const frozen = msSinceStreamFreeze() < 400;
    const tailOnly = !streaming && content.length - endRef.current <= FLUSH_TAIL;
    if (instant || frozen || tailOnly) {
      stop();
      stateRef.current = { shown: content.length, rate: 0 };
      endRef.current = content.length;
      setVisible(content);
      return;
    }
    if (endRef.current >= content.length) {
      /* 已经追平; 文字一样但对象变了 (例如同长度替换) 时也同步一次 */
      if (endRef.current === content.length) setVisible(content);
      return;
    }
    if (rafRef.current !== null) return;

    const tick = (now: number) => {
      const last = lastAtRef.current;
      lastAtRef.current = now;
      if (last === null) { rafRef.current = requestAnimationFrame(tick); return; }
      const dt = now - last;
      /* 用户正在滚时间线: 暂停推进 (不抢滚动的那几帧), 时间不累积, 松手后从原速继续 */
      if (isTimelineUserScrollGuardActive()) { rafRef.current = requestAnimationFrame(tick); return; }
      const target = latestRef.current;
      const next = pacerStep(stateRef.current, target.length, streamingRef.current, dt);
      stateRef.current = next;
      const end = safeEnd(target, Math.floor(next.shown));
      const slow = dt > SLOW_FRAME_MS;
      skipRef.current = slow ? !skipRef.current : false;
      const done = end >= target.length;
      if (end !== endRef.current && (!skipRef.current || done)) {
        endRef.current = end;
        setVisible(target.slice(0, end));
      }
      if (done && !streamingRef.current) { stop(); return; }
      if (done) {
        /* 追平了但上游还开着: 停掉循环, 下一段内容到来时 effect 会重新拉起 */
        stop();
        return;
      }
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
  }, [content, streaming, instant]);

  useEffect(() => stop, []);

  if (!streaming && content.length >= endRef.current && content.length - endRef.current <= FLUSH_TAIL) return content;
  return visible;
}
