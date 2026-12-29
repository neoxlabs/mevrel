import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  activityFailureCount,
  activityDigestDiffTotal,
  activityDigestSummary,
  activityChildTitle,
  isThinkingRow,
  rowStepStatus,
  type Row,
} from './timelineRows';
import './turn-scrubber.css';

export interface TurnMarker {
  /** 0-based turn number */
  turnIndex: number;
  /** Row index inside TimelineSteps `rows` */
  rowIndex: number;
  /** Timeline message id (matches `data-turn-msg-id` on UserCell) */
  id: string;
  /** Compact 1-line label for tooltip preview */
  label: string;
  timestamp?: string;
  /** Number of tool/activity steps executed during this turn */
  stepCount?: number;
  /** Whether any tool step in this turn failed */
  hasFailed?: boolean;
  /** Whether any file edits occurred during this turn */
  hasEdits?: boolean;
}

export interface ScrubberTick {
  /** Unique React key */
  key: string;
  /** Major tick = user prompt; minor tick = tool/reply milestone within a turn */
  kind: 'turn' | 'milestone';
  /** 1-based user turn badge for major ticks, undefined for milestones */
  turnNumber?: number;
  /** Row index inside TimelineSteps `rows` (matches `data-timeline-row-index`) */
  rowIndex: number;
  /** Optional message id for UserCell DOM fallback */
  msgId?: string;
  /** Compact single-line tooltip label */
  label: string;
  /** Optional subtle badge (e.g. "3 步" or "回复") */
  meta?: string;
  timestamp?: string;
  hasFailed?: boolean;
  hasEdits?: boolean;
}

const SYSTEM_ENVELOPE_RE = /^\s*<(?:agent-completion|scheduled-task-fired|background-task-notification|team-alert)\b/i;

/** Compact a multi-line prompt or assistant reply into a clean single-line scrubber preview. */
export function compactTurnLabel(raw: string | undefined, maxChars = 48): string {
  const clean = (raw ?? '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/^\s*(?:[#>*\-]+\s+|\d+[.)]\s+)/, '')
    .replace(/[`*_~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return '—';
  return clean.length > maxChars ? `${clean.slice(0, maxChars - 1)}…` : clean;
}

/** Extract user turns from rendered timeline rows (filtering synthetic system envelopes). */
export function extractTurnMarkers(rows: Row[]): TurnMarker[] {
  const markers: TurnMarker[] = [];
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (r.kind !== 'message' || r.message.role !== 'user') continue;
    const text = r.message.text ?? '';
    if (SYSTEM_ENVELOPE_RE.test(text)) continue;
    const hasAttach = Array.isArray(r.message.attachments) && r.message.attachments.length > 0;
    if (!text.trim() && !hasAttach) continue;
    markers.push({
      turnIndex: markers.length,
      rowIndex: i,
      id: r.message.id,
      label: text.trim() ? compactTurnLabel(text) : '[附件]',
      timestamp: r.message.timestamp,
    });
  }
  for (let m = 0; m < markers.length; m++) {
    const start = markers[m]!.rowIndex + 1;
    const end = m + 1 < markers.length ? markers[m + 1]!.rowIndex : rows.length;
    let stepCount = 0;
    let hasFailed = false;
    let hasEdits = false;
    for (let i = start; i < end; i++) {
      const r = rows[i]!;
      if (r.kind === 'activity') {
        stepCount += r.opCount || 0;
        if (activityFailureCount(r) > 0) hasFailed = true;
        const diff = activityDigestDiffTotal(r);
        if (diff && (diff.add > 0 || diff.del > 0)) hasEdits = true;
      } else if (r.kind === 'single') {
        stepCount += 1;
        if (rowStepStatus(r.step) === 'failed') hasFailed = true;
      } else if (r.kind === 'cluster' || r.kind === 'group') {
        stepCount += r.items.length;
        if (r.items.some((s) => rowStepStatus(s) === 'failed')) hasFailed = true;
      }
    }
    if (stepCount > 0) markers[m]!.stepCount = stepCount;
    if (hasFailed) markers[m]!.hasFailed = true;
    if (hasEdits) markers[m]!.hasEdits = true;
  }
  return markers;
}

/**
 * Build graduated scrubber ticks for the left-gutter ruler:
 * - Sessions with >= 8 user turns: one crisp major tick per user turn (sampled up to 28).
 * - Sessions with < 8 user turns: combine major user-turn ticks with minor milestone ticks
 *   for tool/activity blocks and assistant responses so deep 1–6 turn sessions still present
 *   a tactile 7–16 tick precision navigation ruler instead of 2–3 sparse dashes.
 */
export function buildScrubberTicks(rows: Row[], isZh: boolean): ScrubberTick[] {
  const turns = extractTurnMarkers(rows);
  const turnTicks: ScrubberTick[] = turns.map((t) => ({
    key: `t-${t.id}`,
    kind: 'turn',
    turnNumber: t.turnIndex + 1,
    rowIndex: t.rowIndex,
    msgId: t.id,
    label: t.label,
    meta: t.stepCount ? (isZh ? `${t.stepCount} 步` : `${t.stepCount} steps`) : undefined,
    timestamp: t.timestamp,
    hasFailed: t.hasFailed,
    hasEdits: t.hasEdits,
  }));

  if (turns.length >= 8) {
    if (turnTicks.length <= 28) return turnTicks;
    return Array.from({ length: 28 }, (_, idx) => {
      const mapped = Math.round((idx / 27) * (turnTicks.length - 1));
      return turnTicks[mapped]!;
    });
  }

  // Enrich with sub-turn milestone ticks (activity groups, standalone tools/cards, assistant replies)
  const turnByRow = new Map<number, ScrubberTick>(turnTicks.map((t) => [t.rowIndex, t]));
  const combined: ScrubberTick[] = [];

  for (let i = 0; i < rows.length; i++) {
    const turnTick = turnByRow.get(i);
    if (turnTick) {
      combined.push(turnTick);
      continue;
    }
    const r = rows[i]!;
    if (r.kind === 'activity') {
      if ((r.opCount || 0) === 0) continue;
      const digest = activityDigestSummary(r, { withDiff: false });
      const failed = activityFailureCount(r) > 0;
      const diff = activityDigestDiffTotal(r);
      const hasEdits = !!(diff && (diff.add > 0 || diff.del > 0));
      combined.push({
        key: `m-act-${r.id}-${i}`,
        kind: 'milestone',
        rowIndex: i,
        label: compactTurnLabel(digest || (isZh ? '执行工具' : 'Tool activity'), 42),
        meta: r.opCount > 1 ? (isZh ? `${r.opCount} 步` : `${r.opCount} steps`) : undefined,
        hasFailed: failed,
        hasEdits,
      });
    } else if (r.kind === 'single' || r.kind === 'cluster' || r.kind === 'group') {
      if (isThinkingRow(r)) continue;
      const title = activityChildTitle(r);
      if (!title.trim()) continue;
      const failed = r.kind === 'single'
        ? rowStepStatus(r.step) === 'failed'
        : r.items.some((s) => rowStepStatus(s) === 'failed');
      combined.push({
        key: `m-step-${i}`,
        kind: 'milestone',
        rowIndex: i,
        label: compactTurnLabel(title, 42),
        meta: r.kind !== 'single' && r.items.length > 1
          ? (isZh ? `${r.items.length} 步` : `${r.items.length} steps`)
          : undefined,
        hasFailed: failed,
      });
    } else if (r.kind === 'message' && r.message.role === 'assistant') {
      const text = (r.message.text ?? '').trim();
      if (!text) continue;
      combined.push({
        key: `m-asst-${r.message.id}-${i}`,
        kind: 'milestone',
        rowIndex: i,
        label: compactTurnLabel(text, 42),
        meta: isZh ? '回复' : 'Reply',
        timestamp: r.message.timestamp,
      });
    }
  }

  // Keep ruler balanced (cap at 18 ticks while preserving ALL major user turns)
  if (combined.length <= 18) return combined;
  const targetMinors = Math.max(0, 18 - turns.length);
  const minors = combined.filter((t) => t.kind === 'milestone');
  const keepMinorKeys = new Set<string>();
  if (targetMinors > 0 && minors.length > 0) {
    for (let k = 0; k < targetMinors; k++) {
      const idx = targetMinors === 1
        ? Math.floor(minors.length / 2)
        : Math.round((k / (targetMinors - 1)) * (minors.length - 1));
      keepMinorKeys.add(minors[idx]!.key);
    }
  }
  return combined.filter((t) => t.kind === 'turn' || keepMinorKeys.has(t.key));
}

interface TurnScrubberProps {
  rows: Row[];
  scrollerRef: React.RefObject<HTMLElement | null>;
  windowingActive: boolean;
  scrollToIndex?: (index: number, options?: { align?: 'start' | 'center' | 'end' | 'auto'; behavior?: 'auto' | 'smooth' }) => void;
  /** Notify scroll controller before jumping so streaming auto-follow yields immediately */
  onUserJump?: () => void;
  isZh: boolean;
}

export const TurnScrubber: React.FC<TurnScrubberProps> = React.memo(({
  rows,
  scrollerRef,
  windowingActive,
  scrollToIndex,
  onUserJump,
  isZh,
}) => {
  const ticks = useMemo(() => buildScrubberTicks(rows, isZh), [rows, isZh]);
  const [activeIdx, setActiveIdx] = useState<number>(() => Math.max(0, ticks.length - 1));
  const rafRef = useRef<number | null>(null);
  const jumpLockUntilRef = useRef<number>(0);

  // Clamp activeIdx when tick list shrinks (e.g. session switch)
  useEffect(() => {
    setActiveIdx((prev) => Math.min(prev, Math.max(0, ticks.length - 1)));
  }, [ticks.length]);

  // Sync active tick to the row currently closest to the upper-third of the viewport
  useEffect(() => {
    if (ticks.length < 2) return;
    const scroller = scrollerRef.current;
    if (!scroller) return;

    const computeActive = () => {
      rafRef.current = null;
      if (performance.now() < jumpLockUntilRef.current) return;
      const scrollerRect = scroller.getBoundingClientRect();
      // Align with jumpTo's -48px top padding so the clicked tick stays highlighted after settling
      const anchorY = scrollerRect.top + 84;

      // If scrolled essentially to bottom, highlight the final tick cleanly
      if (scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= 24) {
        const last = ticks.length - 1;
        setActiveIdx((prev) => (prev === last ? prev : last));
        return;
      }

      const rowNodes = scroller.querySelectorAll<HTMLElement>('[data-timeline-row-index]');
      if (rowNodes.length > 0) {
        const byRowIdx = new Map<number, HTMLElement>();
        rowNodes.forEach((n) => {
          const idx = Number(n.dataset.timelineRowIndex);
          if (Number.isFinite(idx)) byRowIdx.set(idx, n);
        });
        let bestIdx = -1;
        for (let i = 0; i < ticks.length; i++) {
          const el = byRowIdx.get(ticks[i]!.rowIndex);
          if (!el) continue;
          const top = el.getBoundingClientRect().top;
          if (top <= anchorY) {
            bestIdx = i;
          } else if (bestIdx < 0) {
            bestIdx = i;
            break;
          }
        }
        if (bestIdx >= 0) {
          setActiveIdx((prev) => (prev === bestIdx ? prev : bestIdx));
          return;
        }
      }

      const maxScroll = Math.max(1, scroller.scrollHeight - scroller.clientHeight);
      const ratio = Math.min(1, Math.max(0, scroller.scrollTop / maxScroll));
      const approx = Math.min(ticks.length - 1, Math.round(ratio * (ticks.length - 1)));
      setActiveIdx((prev) => (prev === approx ? prev : approx));
    };

    const onScroll = () => {
      if (rafRef.current !== null) return;
      rafRef.current = requestAnimationFrame(computeActive);
    };

    computeActive();
    scroller.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      scroller.removeEventListener('scroll', onScroll);
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    };
  }, [ticks, scrollerRef]);

  const jumpTo = useCallback((tick: ScrubberTick, tickIdx: number) => {
    setActiveIdx(tickIdx);
    jumpLockUntilRef.current = performance.now() + 620;
    onUserJump?.();
    const scroller = scrollerRef.current;
    if (!scroller) return;
    if (windowingActive && scrollToIndex) {
      scrollToIndex(tick.rowIndex, { align: 'start', behavior: 'smooth' });
      return;
    }
    const target =
      scroller.querySelector<HTMLElement>(`[data-timeline-row-index="${tick.rowIndex}"]`)
      ?? (tick.msgId ? scroller.querySelector<HTMLElement>(`[data-turn-msg-id="${CSS.escape(tick.msgId)}"]`) : null);
    if (target) {
      const targetTop = target.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop - 48;
      scroller.scrollTo({ top: Math.max(0, targetTop), behavior: 'smooth' });
    }
  }, [scrollerRef, windowingActive, scrollToIndex, onUserJump]);

  if (ticks.length < 2) return null;

  return (
    <nav
      className="atl-turn-scrubber"
      aria-label={isZh ? '对话进度导览' : 'Conversation timeline navigation'}
    >
      {ticks.map((t, idx) => {
        const isActive = idx === activeIdx;
        const prefix = t.kind === 'turn' && t.turnNumber !== undefined ? `#${t.turnNumber}` : '↳';
        return (
          <button
            key={t.key}
            type="button"
            className={`atl-turn-scrubber__tick is-${t.kind}${isActive ? ' is-active' : ''}`}
            aria-label={`${t.kind === 'turn' && t.turnNumber ? (isZh ? `第 ${t.turnNumber} 轮` : `Turn ${t.turnNumber}`) : (isZh ? '节点' : 'Step')}: ${t.label}`}
            aria-current={isActive ? 'step' : undefined}
            onClick={(e) => {
              if (e.detail > 0) e.currentTarget.blur();
              jumpTo(t, idx);
            }}
          >
            <span className="atl-turn-scrubber__bar" aria-hidden="true" />
            {(t.hasFailed || t.hasEdits) && (
              <span
                className={`atl-turn-scrubber__dot${t.hasFailed ? ' is-err' : ' is-edit'}`}
                aria-hidden="true"
              />
            )}
            <span className="atl-turn-scrubber__tip" role="tooltip">
              <span className={`atl-turn-scrubber__num${t.kind === 'milestone' ? ' is-sub' : ''}`}>{prefix}</span>
              <span className="atl-turn-scrubber__text">{t.label}</span>
              {t.meta ? (
                <span className={`atl-turn-scrubber__meta${t.hasFailed ? ' is-err' : ''}`}>
                  {t.meta}
                </span>
              ) : null}
              {t.timestamp && <span className="atl-turn-scrubber__time">{t.timestamp}</span>}
            </span>
          </button>
        );
      })}
    </nav>
  );
});

TurnScrubber.displayName = 'TurnScrubber';
export default TurnScrubber;
