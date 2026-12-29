/**
 * BrowserLiveOverlay — Antigravity-grade live AI cursor + thinking capsule + element highlight + click ripple
 *
 * Mounted on BOTH:
 *   1. Embedded right-side AgentBrowserView (`mode="contain"`, full bottom control dock)
 *   2. Inline chat BrowserVisualCard (`mode="cover-top"`, `compact`)
 *
 * Driven directly by `window.neox.onBrowserVisual` (worker → main → renderer push bus).
 * Uses a single RAF spring loop ONLY while the cursor is visibly moving; settles to 0 idle CPU.
 */
import React, { useEffect, useId, useRef, useState } from 'react';
import './browser-live-overlay.css';

export interface BrowserVisualRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface BrowserVisualEventPayload {
  kind: 'cursor' | 'step' | 'status' | 'thinking';
  ts: number;
  phase?: 'thinking' | 'move' | 'act' | 'done' | 'idle';
  action?: string;
  label?: string;
  thinking?: string;
  x?: number;
  y?: number;
  viewportW?: number;
  viewportH?: number;
  rect?: BrowserVisualRect;
  stepIndex?: number;
  totalSteps?: number;
  stepStatus?: 'running' | 'ok' | 'error';
  durationMs?: number;
  url?: string;
  title?: string;
  running?: boolean;
  headless?: boolean;
  browser?: string;
  controlOwner?: 'agent' | 'user';
  active?: boolean;
  sessionId?: string;
}

interface MappedBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

function mapPoint(
  px: number,
  py: number,
  vw: number,
  vh: number,
  stageW: number,
  stageH: number,
  mode: 'contain' | 'cover-top',
): { x: number; y: number; scale: number } {
  const fw = vw > 0 ? vw : stageW || 1280;
  const fh = vh > 0 ? vh : stageH || 800;
  if (mode === 'cover-top') {
    const s = Math.max(stageW / fw, stageH / fh);
    const ox = (stageW - fw * s) / 2;
    return { x: ox + px * s, y: py * s, scale: s };
  }
  const s = Math.min(stageW / fw, stageH / fh);
  const ox = (stageW - fw * s) / 2;
  const oy = (stageH - fh * s) / 2;
  return { x: ox + px * s, y: oy + py * s, scale: s };
}

export const BrowserLiveOverlay: React.FC<{
  stageRef: React.RefObject<HTMLDivElement | null>;
  frameWidth: number;
  frameHeight: number;
  mode: 'contain' | 'cover-top';
  compact?: boolean;
  zh: boolean;
}> = ({ stageRef, frameWidth, frameHeight, mode, compact = false, zh }) => {
  const gradId = useId().replace(/:/g, '');
  const cursorElRef = useRef<HTMLDivElement>(null);

  const [active, setActive] = useState(false);
  const [owner, setOwner] = useState<'agent' | 'user'>('agent');
  const [phase, setPhase] = useState<'thinking' | 'move' | 'act' | 'done' | 'idle'>('idle');
  const [badgeText, setBadgeText] = useState('');
  const [stepProgress, setStepProgress] = useState<{ index: number; total: number } | null>(null);
  const [pressed, setPressed] = useState(false);
  const [flip, setFlip] = useState<{ x: boolean; y: boolean }>({ x: false, y: false });
  const [highlightBox, setHighlightBox] = useState<MappedBox | null>(null);
  const [ripple, setRipple] = useState<{ id: number; x: number; y: number } | null>(null);
  const [hasCursorPos, setHasCursorPos] = useState(false);
  const [switchingOwner, setSwitchingOwner] = useState(false);

  /* Imperative spring state so cursor glides smoothly at 60fps without React re-renders per frame */
  const animRef = useRef({
    curX: 0,
    curY: 0,
    targetX: 0,
    targetY: 0,
    initialized: false,
    rafId: 0,
  });
  const rectTimerRef = useRef(0);
  const pressTimerRef = useRef(0);
  const rippleSeqRef = useRef(0);
  const dimsRef = useRef({ fw: frameWidth, fh: frameHeight });
  dimsRef.current = { fw: frameWidth, fh: frameHeight };

  const startGlide = (tx: number, ty: number) => {
    const a = animRef.current;
    const st = stageRef.current?.getBoundingClientRect();
    const maxW = st?.width || 400;
    const maxH = st?.height || 300;
    const clampedX = Math.max(4, Math.min(tx, maxW - 12));
    const clampedY = Math.max(4, Math.min(ty, maxH - 12));
    a.targetX = clampedX;
    a.targetY = clampedY;
    setFlip({
      x: clampedX > maxW - (compact ? 150 : 175),
      y: clampedY > maxH - 72,
    });
    if (!a.initialized) {
      a.curX = clampedX;
      a.curY = clampedY;
      a.initialized = true;
      setHasCursorPos(true);
      if (cursorElRef.current) {
        cursorElRef.current.style.transform = `translate3d(${Math.round(clampedX - 4)}px, ${Math.round(clampedY - 3)}px, 0)`;
      }
      return;
    }
    setHasCursorPos(true);
    if (a.rafId) return;
    const tick = () => {
      const dx = a.targetX - a.curX;
      const dy = a.targetY - a.curY;
      if (Math.hypot(dx, dy) < 0.75) {
        a.curX = a.targetX;
        a.curY = a.targetY;
        a.rafId = 0;
      } else {
        a.curX += dx * 0.28;
        a.curY += dy * 0.28;
        a.rafId = requestAnimationFrame(tick);
      }
      if (cursorElRef.current) {
        cursorElRef.current.style.transform = `translate3d(${Math.round(a.curX - 4)}px, ${Math.round(a.curY - 3)}px, 0)`;
      }
    };
    a.rafId = requestAnimationFrame(tick);
  };

  useEffect(() => {
    const api = (window as any).neox;
    if (typeof api?.onBrowserVisual !== 'function') return;
    const off = api.onBrowserVisual((ev: BrowserVisualEventPayload) => {
      if (!ev || typeof ev !== 'object') return;
      if (ev.controlOwner === 'agent' || ev.controlOwner === 'user') setOwner(ev.controlOwner);

      if (ev.kind === 'status') {
        if (ev.active === false || ev.running === false) {
          setActive(false);
          setPhase('idle');
          setStepProgress(null);
          setHighlightBox(null);
          return;
        }
        if (ev.active === true) setActive(true);
        if (ev.phase) setPhase(ev.phase);
        if (ev.label) setBadgeText(ev.label);
        return;
      }

      if (ev.kind === 'thinking') {
        setActive(true);
        setPhase('thinking');
        setBadgeText(ev.thinking || ev.label || (zh ? '思考下一步…' : 'Thinking…'));
        /* Park cursor nicely if this is the first visual signal before any click */
        const st = stageRef.current?.getBoundingClientRect();
        if (st && st.width > 40 && st.height > 40 && !animRef.current.initialized) {
          startGlide(st.width * 0.56, st.height * 0.44);
        }
        return;
      }

      if (ev.kind === 'step') {
        setActive(true);
        if (typeof ev.stepIndex === 'number' && typeof ev.totalSteps === 'number' && ev.totalSteps > 0) {
          setStepProgress({ index: ev.stepIndex + 1, total: ev.totalSteps });
        }
        if (ev.label) setBadgeText(ev.label);
        setPhase(ev.stepStatus === 'running' ? 'move' : 'done');
        return;
      }

      if (ev.kind === 'cursor') {
        setActive(true);
        if (ev.phase) setPhase(ev.phase);
        if (ev.label) setBadgeText(ev.label);
        const st = stageRef.current?.getBoundingClientRect();
        if (!st || st.width <= 0 || st.height <= 0) return;
        const vw = ev.viewportW || dimsRef.current.fw || st.width;
        const vh = ev.viewportH || dimsRef.current.fh || st.height;
        if (typeof ev.x === 'number' && typeof ev.y === 'number') {
          const pt = mapPoint(ev.x, ev.y, vw, vh, st.width, st.height, mode);
          startGlide(pt.x, pt.y);
          if (ev.phase === 'act') {
            setPressed(true);
            window.clearTimeout(pressTimerRef.current);
            pressTimerRef.current = window.setTimeout(() => setPressed(false), 200);
            setRipple({ id: ++rippleSeqRef.current, x: Math.round(pt.x), y: Math.round(pt.y) });
          }
        }
        if (ev.rect && ev.rect.width > 0 && ev.rect.height > 0) {
          const tl = mapPoint(ev.rect.x, ev.rect.y, vw, vh, st.width, st.height, mode);
          setHighlightBox({
            x: Math.round(tl.x),
            y: Math.round(tl.y),
            w: Math.max(8, Math.round(ev.rect.width * tl.scale)),
            h: Math.max(8, Math.round(ev.rect.height * tl.scale)),
          });
          window.clearTimeout(rectTimerRef.current);
          rectTimerRef.current = window.setTimeout(() => setHighlightBox(null), 1400);
        }
      }
    });
    return () => {
      off?.();
      if (animRef.current.rafId) cancelAnimationFrame(animRef.current.rafId);
      window.clearTimeout(rectTimerRef.current);
      window.clearTimeout(pressTimerRef.current);
    };
  }, [stageRef, mode, compact, zh]);

  /* Sync initial cursor position once mounted into DOM */
  useEffect(() => {
    if (hasCursorPos && cursorElRef.current) {
      const a = animRef.current;
      cursorElRef.current.style.transform = `translate3d(${Math.round(a.curX - 4)}px, ${Math.round(a.curY - 3)}px, 0)`;
    }
  }, [hasCursorPos, active]);

  const toggleOwner = async () => {
    const api = (window as any).neox;
    if (typeof api?.externalChromeSetOwner !== 'function' || switchingOwner) return;
    const next = owner === 'agent' ? 'user' : 'agent';
    setSwitchingOwner(true);
    try {
      await api.externalChromeSetOwner(next);
      setOwner(next);
    } finally {
      setSwitchingOwner(false);
    }
  };

  if (!active) return null;

  const isAgentControlling = owner === 'agent';
  const showSpinner = isAgentControlling && (phase === 'thinking' || phase === 'move' || phase === 'act');
  const displayBadge = badgeText || (phase === 'thinking' ? (zh ? '思考下一步…' : 'Thinking…') : (zh ? '操作页面中…' : 'Acting…'));

  return (
    <div className={`nx-blo${compact ? ' nx-blo--compact' : ''}`} aria-hidden={compact ? 'true' : undefined}>
      {isAgentControlling && <div className="nx-blo__frame" />}

      {isAgentControlling && highlightBox && (
        <div
          className="nx-blo__rect"
          style={{
            transform: `translate3d(${highlightBox.x}px, ${highlightBox.y}px, 0)`,
            width: highlightBox.w,
            height: highlightBox.h,
          }}
        />
      )}

      {isAgentControlling && ripple && (
        <div
          key={ripple.id}
          className="nx-blo__ripple"
          style={{ '--rx': `${ripple.x}px`, '--ry': `${ripple.y}px` } as React.CSSProperties}
        />
      )}

      {isAgentControlling && hasCursorPos && (
        <div
          ref={cursorElRef}
          className={`nx-blo__cursor${pressed ? ' is-pressed' : ''}${flip.x ? ' is-flip-x' : ''}${flip.y ? ' is-flip-y' : ''}`}
        >
          <svg className="nx-blo__arrow" viewBox="0 0 22 24" fill="none" aria-hidden="true">
            <path
              d="M4.2 2.8 18.4 13.3l-6.6 1.15-3.45 6.45L4.2 2.8Z"
              fill="#ffffff"
              stroke="rgba(16,18,24,0.92)"
              strokeWidth="1.5"
              strokeLinejoin="round"
            />
          </svg>
          <div className="nx-blo__badge">
            {showSpinner ? (
              <svg className="nx-blo__ring" viewBox="0 0 14 14" aria-hidden="true">
                <defs>
                  <linearGradient id={gradId} x1="0" y1="0" x2="1" y2="1">
                    <stop offset="0" stopColor="#3fd0b0" />
                    <stop offset="0.55" stopColor="#a98bff" />
                    <stop offset="1" stopColor="#ff8fb1" />
                  </linearGradient>
                </defs>
                <circle
                  cx="7"
                  cy="7"
                  r="5"
                  fill="none"
                  stroke={`url(#${gradId})`}
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeDasharray="22 9"
                />
              </svg>
            ) : (
              <span className="nx-blo__dot" />
            )}
            <span className="nx-blo__badge-text">{displayBadge}</span>
          </div>
        </div>
      )}

      {!compact && (
        <div className="nx-blo__dock-wrap">
          <div className="nx-blo__dock" role="status" aria-live="polite">
            {showSpinner ? (
              <svg className="nx-blo__ring" viewBox="0 0 14 14" aria-hidden="true">
                <circle
                  cx="7"
                  cy="7"
                  r="5"
                  fill="none"
                  stroke={`url(#${gradId})`}
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeDasharray="22 9"
                />
              </svg>
            ) : (
              <span className="nx-blo__dot" />
            )}
            {stepProgress && (
              <span className="nx-blo__step-pill">{stepProgress.index}/{stepProgress.total}</span>
            )}
            <span className="nx-blo__dock-label">
              {isAgentControlling
                ? displayBadge
                : (zh ? '你正在操作 · Agent 已暂停' : 'You are in control · Agent paused')}
            </span>
            <button
              type="button"
              className="nx-blo__takeover"
              disabled={switchingOwner}
              onClick={(e) => { e.stopPropagation(); void toggleOwner(); }}
            >
              {isAgentControlling ? (zh ? '我来操作' : 'Take over') : (zh ? '交还 Agent' : 'Resume Agent')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
