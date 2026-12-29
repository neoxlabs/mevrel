import { describe, it, expect } from 'vitest';
import { applyTextareaAutoHeight, measureTextareaScrollHeight } from '../composerAutoResize';

/**
 * Simulates Chromium's CSS `transition: height 180ms` behavior where `scrollHeight`
 * stays stuck at the pre-transition height unless `transition` is suspended to `'none'`
 * while probing with `height: 0px`.
 */
function createMockTextarea(initialValue: string, initialHeightPx: number, contentHeightFor: (v: string) => number) {
  let height = `${initialHeightPx}px`;
  let transition = '';
  let minHeight = '';
  let overflowY = 'hidden';
  let value = initialValue;

  const el = {
    get value() { return value; },
    set value(v: string) { value = v; },
    style: {
      get height() { return height; },
      set height(v: string) { height = v; },
      get transition() { return transition; },
      set transition(v: string) { transition = v; },
      get minHeight() { return minHeight; },
      set minHeight(v: string) { minHeight = v; },
      get overflowY() { return overflowY; },
      set overflowY(v: string) { overflowY = v; },
    },
    get offsetHeight() { return Number.parseInt(height, 10) || 40; },
    get scrollHeight() {
      // If CSS height transition wasn't suspended, Chromium still reports the pre-transition box height!
      if (transition !== 'none') {
        return Math.max(initialHeightPx, contentHeightFor(value));
      }
      const curH = Number.parseInt(height, 10) || 0;
      return Math.max(curH, contentHeightFor(value));
    },
  } as unknown as HTMLTextAreaElement;

  return el;
}

describe('composerAutoResize (transition-safe textarea height)', () => {
  it('measures true shrunk content height even when CSS height transition is active', () => {
    const el = createMockTextarea('one line left', 114, (v) => (v.includes('\n') ? 114 : 26));
    const measured = measureTextareaScrollHeight(el);
    expect(measured).toBe(26);
    // Restores inline transition property cleanly after probing
    expect(el.style.transition).toBe('');
  });

  it('shrinks cleanly from 114px back to 26px when deleting lines and resets inline height when cleared', () => {
    const el = createMockTextarea('line 1', 114, (v) => (v ? 26 : 26));
    applyTextareaAutoHeight(el, { maxH: 240 });
    expect(el.style.height).toBe('26px');
    expect(el.style.overflowY).toBe('hidden');

    el.value = '';
    applyTextareaAutoHeight(el, { maxH: 240 });
    expect(el.style.height).toBe('');
    expect(el.style.overflowY).toBe('hidden');
  });

  it('clamps to maxH and enables vertical scrolling for very long multi-line input', () => {
    const el = createMockTextarea('a\nb\nc\nd\ne\nf\ng\nh\ni\nj\nk\nl', 40, () => 360);
    applyTextareaAutoHeight(el, { maxH: 240 });
    expect(el.style.height).toBe('240px');
    expect(el.style.overflowY).toBe('auto');
  });
});
