/**
 * overlayAnnotations — 7-Primitive Visual Annotation Layer + Aurora Edge Glow + Ghost Preview (SD-131 ~ SD-135)
 *
 * Modular canvas renderer imported by overlay-entry.ts so overlay-entry stays lean & readable.
 * Renders:
 *  1. highlight_box   — glowing rounded rectangle + optional pill label
 *  2. arrow           — smooth curved quadratic Bezier arrow with anti-aliased head
 *  3. callout         — frosted glass tooltip badge with tone accent dot
 *  4. spotlight       — inverse dimmed backdrop punching a luminous rounded window over target
 *  5. numbered_steps  — ① ② ③ badges connected by dashed flow curves
 *  6. freehand_circle — organic hand-drawn double-loop highlighter ellipse
 *  7. clear           — clears all active annotations cleanly
 * Plus:
 *  - Ghost Preview Reticle (pre-click aiming ring ~200ms before click)
 *  - Aurora Edge Glow skin (subtle luminous iridescent screen border instead of heavy blue wash)
 */

export type SkydiveAnnotationPrimitive =
  | { kind: 'highlight_box'; x: number; y: number; w: number; h: number; label?: string; color?: string; ttlMs?: number }
  | { kind: 'arrow'; fromX: number; fromY: number; toX: number; toY: number; label?: string; color?: string; ttlMs?: number }
  | { kind: 'callout'; x: number; y: number; text: string; tone?: 'info' | 'warn' | 'success'; ttlMs?: number }
  | { kind: 'spotlight'; x: number; y: number; w: number; h: number; dimAlpha?: number; label?: string; ttlMs?: number }
  | { kind: 'numbered_steps'; steps: Array<{ n: number; x: number; y: number; text?: string }>; color?: string; ttlMs?: number }
  | { kind: 'freehand_circle'; x: number; y: number; rx: number; ry?: number; label?: string; color?: string; ttlMs?: number }
  | { kind: 'clear' };

export interface OverlayAnnotationPayload {
  annotations: SkydiveAnnotationPrimitive[];
  skin?: 'aurora' | 'classic';
  ghostTarget?: { x: number; y: number; label?: string } | null;
  ttlMs?: number;
}

interface ActiveAnnotation {
  item: Exclude<SkydiveAnnotationPrimitive, { kind: 'clear' }>;
  t0: number;
  ttlMs: number;
}

interface GhostTarget {
  x: number;
  y: number;
  label?: string;
  t0: number;
  ttlMs: number;
}

const DEFAULT_COLOR = '#38bdf8';
const TONE_COLORS: Record<'info' | 'warn' | 'success', string> = {
  info: '#38bdf8',
  warn: '#fb923c',
  success: '#34d399',
};

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

function roundRect(x: number, y: number, w: number, h: number, r: number): Path2D {
  const p = new Path2D();
  const rr = Math.min(r, w / 2, h / 2);
  p.moveTo(x + rr, y);
  p.arcTo(x + w, y, x + w, y + h, rr);
  p.arcTo(x + w, y + h, x, y + h, rr);
  p.arcTo(x, y + h, x, y, rr);
  p.arcTo(x, y, x + w, y, rr);
  p.closePath();
  return p;
}

export class OverlayAnnotationStore {
  private items: ActiveAnnotation[] = [];
  private ghost: GhostTarget | null = null;
  public skin: 'aurora' | 'classic' = 'aurora';

  apply(payload: OverlayAnnotationPayload, now = performance.now()): void {
    if (payload.skin) this.skin = payload.skin;

    const defaultTtl = payload.ttlMs ?? 6500;
    const hasClear = payload.annotations.some((a) => a.kind === 'clear');
    if (hasClear) {
      this.items = [];
      this.ghost = null;
    }

    for (const raw of payload.annotations) {
      if (raw.kind === 'clear') continue;
      this.items.push({
        item: raw,
        t0: now,
        ttlMs: raw.ttlMs ?? defaultTtl,
      });
    }

    if (payload.ghostTarget === null) {
      this.ghost = null;
    } else if (payload.ghostTarget) {
      this.ghost = {
        x: payload.ghostTarget.x,
        y: payload.ghostTarget.y,
        label: payload.ghostTarget.label,
        t0: now,
        ttlMs: 1400,
      };
    }
  }

  clear(): void {
    this.items = [];
    this.ghost = null;
  }

  hasActive(now = performance.now()): boolean {
    this.prune(now);
    return this.items.length > 0 || this.ghost !== null;
  }

  prune(now = performance.now()): void {
    this.items = this.items.filter((a) => now - a.t0 < a.ttlMs);
    if (this.ghost && now - this.ghost.t0 >= this.ghost.ttlMs) {
      this.ghost = null;
    }
  }

  drawAuroraEdgeGlow(ctx: CanvasRenderingContext2D, vw: number, vh: number, now: number, alpha: number): void {
    if (alpha <= 0.001) return;
    const phase = (now / 2600) % 1;
    const pulse = 0.72 + 0.28 * Math.sin(phase * Math.PI * 2);

    ctx.save();
    ctx.globalAlpha = alpha * pulse;

    const grad = ctx.createLinearGradient(0, 0, vw, vh);
    grad.addColorStop(0, 'rgba(56, 189, 248, 0.85)');
    grad.addColorStop(0.35, 'rgba(129, 140, 248, 0.85)');
    grad.addColorStop(0.7, 'rgba(192, 132, 252, 0.82)');
    grad.addColorStop(1, 'rgba(34, 211, 238, 0.85)');

    // Soft outer halo inset into the viewport edge
    ctx.lineWidth = 10;
    ctx.strokeStyle = grad;
    ctx.shadowColor = 'rgba(56, 189, 248, 0.65)';
    ctx.shadowBlur = 24;
    ctx.strokeRect(3, 3, vw - 6, vh - 6);

    // Crisp hairline inner rim
    ctx.shadowBlur = 0;
    ctx.lineWidth = 2;
    ctx.strokeStyle = 'rgba(224, 242, 254, 0.85)';
    ctx.strokeRect(2, 2, vw - 4, vh - 4);
    ctx.restore();
  }

  render(ctx: CanvasRenderingContext2D, vw: number, vh: number, now: number): void {
    this.prune(now);

    // Draw spotlights first so labels/arrows stay bright on top of the dim cutout
    for (const active of this.items) {
      if (active.item.kind !== 'spotlight') continue;
      const a = this.fadeEnvelope(now, active.t0, active.ttlMs);
      if (a <= 0.01) continue;
      this.drawSpotlight(ctx, active.item, vw, vh, a, now);
    }

    for (const active of this.items) {
      if (active.item.kind === 'spotlight') continue;
      const a = this.fadeEnvelope(now, active.t0, active.ttlMs);
      if (a <= 0.01) continue;
      const progress = clamp01((now - active.t0) / 360);
      switch (active.item.kind) {
        case 'highlight_box':
          this.drawHighlightBox(ctx, active.item, a, now);
          break;
        case 'arrow':
          this.drawArrow(ctx, active.item, a, progress);
          break;
        case 'callout':
          this.drawCallout(ctx, active.item, vw, vh, a);
          break;
        case 'numbered_steps':
          this.drawNumberedSteps(ctx, active.item, a);
          break;
        case 'freehand_circle':
          this.drawFreehandCircle(ctx, active.item, a, progress);
          break;
      }
    }

    if (this.ghost) {
      const a = this.fadeEnvelope(now, this.ghost.t0, this.ghost.ttlMs);
      if (a > 0.01) this.drawGhostTarget(ctx, this.ghost, a, now);
    }
  }

  private fadeEnvelope(now: number, t0: number, ttlMs: number): number {
    const elapsed = now - t0;
    const fadeIn = clamp01(elapsed / 220);
    const fadeOut = clamp01((ttlMs - elapsed) / 420);
    return fadeIn * fadeOut;
  }

  private drawPillBadge(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    text: string,
    accent: string,
    alpha: number,
  ): void {
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.font = '600 12.5px -apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", sans-serif';
    ctx.textBaseline = 'middle';
    const padX = 10;
    const dotR = 3.5;
    const gap = 7;
    const tw = ctx.measureText(text).width;
    const w = padX * 2 + dotR * 2 + gap + tw;
    const h = 26;

    const p = roundRect(x, y, w, h, 13);
    ctx.fillStyle = 'rgba(10, 14, 28, 0.88)';
    ctx.shadowColor = 'rgba(0,0,0,0.45)';
    ctx.shadowBlur = 14;
    ctx.fill(p);

    ctx.shadowBlur = 0;
    ctx.strokeStyle = accent;
    ctx.lineWidth = 1.25;
    ctx.stroke(p);

    ctx.fillStyle = accent;
    ctx.beginPath();
    ctx.arc(x + padX + dotR, y + h / 2, dotR, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#f8fafc';
    ctx.fillText(text, x + padX + dotR * 2 + gap, y + h / 2 + 0.5);
    ctx.restore();
  }

  private drawSpotlight(
    ctx: CanvasRenderingContext2D,
    item: Extract<SkydiveAnnotationPrimitive, { kind: 'spotlight' }>,
    vw: number,
    vh: number,
    alpha: number,
    now: number,
  ): void {
    ctx.save();
    ctx.globalAlpha = alpha;
    const dimAlpha = item.dimAlpha ?? 0.46;

    // Even-odd inverse mask: dims everything EXCEPT the spotlight cutout
    ctx.beginPath();
    ctx.rect(0, 0, vw, vh);
    const r = 14;
    const x = item.x;
    const y = item.y;
    const w = item.w;
    const h = item.h;
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
    ctx.fillStyle = `rgba(2, 6, 23, ${dimAlpha})`;
    ctx.fill('evenodd');

    // Pulsing luminous halo around spotlight cutout
    const pulse = 0.8 + 0.2 * Math.sin(now / 260);
    const box = roundRect(x - 2, y - 2, w + 4, h + 4, r + 2);
    ctx.strokeStyle = `rgba(56, 189, 248, ${0.9 * pulse})`;
    ctx.lineWidth = 2.5;
    ctx.shadowColor = '#38bdf8';
    ctx.shadowBlur = 22;
    ctx.stroke(box);
    ctx.restore();

    if (item.label) {
      this.drawPillBadge(ctx, x, Math.max(12, y - 34), item.label, '#38bdf8', alpha);
    }
  }

  private drawHighlightBox(
    ctx: CanvasRenderingContext2D,
    item: Extract<SkydiveAnnotationPrimitive, { kind: 'highlight_box' }>,
    alpha: number,
    now: number,
  ): void {
    const color = item.color || DEFAULT_COLOR;
    const pulse = 0.78 + 0.22 * Math.sin(now / 240);
    ctx.save();
    ctx.globalAlpha = alpha;
    const box = roundRect(item.x, item.y, item.w, item.h, 10);
    ctx.fillStyle = 'rgba(56, 189, 248, 0.12)';
    ctx.fill(box);
    ctx.strokeStyle = color;
    ctx.lineWidth = 2.5;
    ctx.shadowColor = color;
    ctx.shadowBlur = 16 * pulse;
    ctx.stroke(box);
    ctx.restore();

    if (item.label) {
      this.drawPillBadge(ctx, item.x, Math.max(10, item.y - 32), item.label, color, alpha);
    }
  }

  private drawArrow(
    ctx: CanvasRenderingContext2D,
    item: Extract<SkydiveAnnotationPrimitive, { kind: 'arrow' }>,
    alpha: number,
    progress: number,
  ): void {
    const color = item.color || '#38bdf8';
    const dx = item.toX - item.fromX;
    const dy = item.toY - item.fromY;
    const dist = Math.hypot(dx, dy) || 1;
    // Slight arc normal to chord so arrows look hand-crafted
    const curve = Math.min(48, dist * 0.18);
    const cx = (item.fromX + item.toX) / 2 - (dy / dist) * curve;
    const cy = (item.fromY + item.toY) / 2 + (dx / dist) * curve;

    // Sample quadratic curve up to progress
    const steps = 24;
    const maxI = Math.max(1, Math.round(steps * progress));
    const ptAt = (t: number) => {
      const u = 1 - t;
      return {
        x: u * u * item.fromX + 2 * u * t * cx + t * t * item.toX,
        y: u * u * item.fromY + 2 * u * t * cy + t * t * item.toY,
      };
    };

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = color;
    ctx.lineWidth = 3.2;
    ctx.lineCap = 'round';
    ctx.shadowColor = color;
    ctx.shadowBlur = 14;
    ctx.beginPath();
    ctx.moveTo(item.fromX, item.fromY);
    let prev = { x: item.fromX, y: item.fromY };
    let tip = prev;
    for (let i = 1; i <= maxI; i++) {
      prev = tip;
      tip = ptAt(i / steps);
      ctx.lineTo(tip.x, tip.y);
    }
    ctx.stroke();

    // Arrowhead
    const angle = Math.atan2(tip.y - prev.y, tip.x - prev.x);
    const headLen = 13;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(tip.x, tip.y);
    ctx.lineTo(tip.x - headLen * Math.cos(angle - Math.PI / 6), tip.y - headLen * Math.sin(angle - Math.PI / 6));
    ctx.lineTo(tip.x - headLen * Math.cos(angle + Math.PI / 6), tip.y - headLen * Math.sin(angle + Math.PI / 6));
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    if (item.label && progress > 0.65) {
      const mid = ptAt(0.5);
      this.drawPillBadge(ctx, mid.x + 8, mid.y - 14, item.label, color, alpha);
    }
  }

  private drawCallout(
    ctx: CanvasRenderingContext2D,
    item: Extract<SkydiveAnnotationPrimitive, { kind: 'callout' }>,
    vw: number,
    vh: number,
    alpha: number,
  ): void {
    const accent = TONE_COLORS[item.tone ?? 'info'];
    ctx.save();
    ctx.font = '600 13px -apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", sans-serif';
    const tw = ctx.measureText(item.text).width;
    const w = Math.min(vw - 24, tw + 40);
    const h = 32;
    const x = Math.max(12, Math.min(item.x, vw - w - 12));
    const y = Math.max(12, Math.min(item.y, vh - h - 12));
    ctx.restore();
    this.drawPillBadge(ctx, x, y, item.text, accent, alpha);
  }

  private drawNumberedSteps(
    ctx: CanvasRenderingContext2D,
    item: Extract<SkydiveAnnotationPrimitive, { kind: 'numbered_steps' }>,
    alpha: number,
  ): void {
    const color = item.color || '#818cf8';
    const sorted = [...item.steps].sort((a, b) => a.n - b.n);

    ctx.save();
    ctx.globalAlpha = alpha;

    // Dashed flow connectors between steps
    if (sorted.length > 1) {
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 5]);
      ctx.beginPath();
      ctx.moveTo(sorted[0].x, sorted[0].y);
      for (let i = 1; i < sorted.length; i++) {
        ctx.lineTo(sorted[i].x, sorted[i].y);
      }
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Glowing numbered circular badges
    for (const step of sorted) {
      ctx.save();
      ctx.shadowColor = color;
      ctx.shadowBlur = 16;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(step.x, step.y, 14, 0, Math.PI * 2);
      ctx.fill();

      ctx.shadowBlur = 0;
      ctx.strokeStyle = 'rgba(255,255,255,0.92)';
      ctx.lineWidth = 1.8;
      ctx.stroke();

      ctx.fillStyle = '#ffffff';
      ctx.font = '700 13px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(step.n), step.x, step.y + 0.5);
      ctx.restore();

      if (step.text) {
        this.drawPillBadge(ctx, step.x + 20, step.y - 13, step.text, color, alpha);
      }
    }
    ctx.restore();
  }

  private drawFreehandCircle(
    ctx: CanvasRenderingContext2D,
    item: Extract<SkydiveAnnotationPrimitive, { kind: 'freehand_circle' }>,
    alpha: number,
    progress: number,
  ): void {
    const color = item.color || '#f472b6';
    const rx = item.rx;
    const ry = item.ry ?? item.rx * 0.72;
    const sweep = Math.PI * 2.18 * progress;
    const segments = 48;
    const maxI = Math.max(2, Math.round(segments * progress));

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = color;
    ctx.lineWidth = 3.2;
    ctx.lineCap = 'round';
    ctx.shadowColor = color;
    ctx.shadowBlur = 14;
    ctx.beginPath();
    for (let i = 0; i <= maxI; i++) {
      const a = -Math.PI * 0.5 + (i / segments) * sweep;
      // Subtle organic wobble so it looks hand-circled
      const wobble = 1 + 0.04 * Math.sin(a * 3) + 0.025 * Math.cos(a * 5);
      const px = item.x + Math.cos(a) * rx * wobble;
      const py = item.y + Math.sin(a) * ry * wobble;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.stroke();
    ctx.restore();

    if (item.label) {
      this.drawPillBadge(ctx, item.x - rx * 0.4, Math.max(10, item.y - ry - 34), item.label, color, alpha);
    }
  }

  private drawGhostTarget(
    ctx: CanvasRenderingContext2D,
    ghost: GhostTarget,
    alpha: number,
    now: number,
  ): void {
    const pulse = 0.85 + 0.25 * Math.sin(now / 150);
    ctx.save();
    ctx.globalAlpha = alpha * 0.92;
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 2;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.arc(ghost.x, ghost.y, 16 * pulse, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);

    // Center dot
    ctx.fillStyle = '#e0f2fe';
    ctx.beginPath();
    ctx.arc(ghost.x, ghost.y, 3.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    if (ghost.label) {
      this.drawPillBadge(ctx, ghost.x + 18, ghost.y - 13, `即将点击 · ${ghost.label}`, '#38bdf8', alpha);
    }
  }
}
