/**
 * 11-28 晚 ⌘⇧T 重新打开刚关的页签 (对照 T3 Code 的 ReopenClosedViewShortcut)。
 */
import { describe, it, expect } from 'vitest';
import { closeSurface, getSurfaces, ingestSurfaceEvent, reopenClosedSurface } from '../surfaceStore';

describe('reopenClosedSurface', () => {
  it('关掉再 ⌘⇧T: 同一个页签回来 (按关的倒序), 没有可重开的返回 false', () => {
    const sid = 'sess-reopen-' + Math.random().toString(36).slice(2);
    ingestSurfaceEvent(sid, { action: 'open', byUser: true, surface: { id: 'a', kind: 'markdown', title: 'A', source: { type: 'inline', content: '# A' } } } as never, { reveal: true });
    ingestSurfaceEvent(sid, { action: 'open', byUser: true, surface: { id: 'b', kind: 'markdown', title: 'B', source: { type: 'inline', content: '# B' } } } as never, { reveal: true });
    expect(getSurfaces(sid).map((s) => s.title).sort()).toEqual(['A', 'B']);
    closeSurface(sid, 'a');
    closeSurface(sid, 'b');
    expect(getSurfaces(sid)).toHaveLength(0);
    expect(reopenClosedSurface(sid)).toBe(true);
    expect(getSurfaces(sid).map((s) => s.title)).toEqual(['B']);
    expect(reopenClosedSurface(sid)).toBe(true);
    expect(getSurfaces(sid).map((s) => s.title).sort()).toEqual(['A', 'B']);
    expect(reopenClosedSurface(sid)).toBe(false);
  });
});
