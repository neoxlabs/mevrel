import { describe, it, expect } from 'vitest';
import { mapTimelineEntries } from '../mapTimeline';
import { buildTimelineRows } from '../timelineRows';
import { mapTimelineEntriesToRows } from '../mapTimelineToRows';
import { isFlatToolRow } from '../components/ActivityRow';
import type { TimelineEntry } from '../../../utils/workspaceUtils';

const lineup = { kind: 'director-lineup', task: 't', lineup: { size: 'medium', selfHandle: false, steps: [{ role: 'implement', accountId: 'c', vendor: 'codex', why: [], dispatchAs: 'codex' }], reviewer: null, missing: [] }, available: [], unavailable: [], pins: { project: {}, once: {} } };
const review = { kind: 'director-review', task: 't', reviewer: 'antigravity', round: 1, findings: [], verdict: 'pass', next: '合并' };
const merge = { kind: 'director-merge', mode: 'predict', repo: '/r', base: 'a', steps: [], ok: true, summary: '能合' };

const entries = [
  { id: 'u1', type: 'user_message', detail: '改一下', timestamp: 1000 },
  { id: 'l1', type: 'tool_result', toolName: 'director_lineup', toolArgs: { task: 't' }, output: JSON.stringify(lineup), success: true, timestamp: 2000 },
  { id: 'r1', type: 'tool_result', toolName: 'director_review', toolArgs: { reviewer: 'antigravity' }, output: JSON.stringify(review), success: true, timestamp: 3000 },
  { id: 'm1', type: 'tool_result', toolName: 'director_merge', toolArgs: { action: 'predict' }, output: JSON.stringify(merge), success: true, timestamp: 4000 },
] as unknown as TimelineEntry[];

describe('Director 卡不被折', () => {
  it('一轮封口后三张卡都是顶层单行, 不进活动组 / 折叠', () => {
    const items = mapTimelineEntriesToRows(entries as never, '/r', { density: 'standard', sessionId: 'sx', agentMode: 'code' } as never) as never;
    void mapTimelineEntries;
    const rows = buildTimelineRows(items, false, new Set(), true, false, 'sx') as Array<{ kind: string; step?: { content?: { type?: string } }; items?: unknown[] }>;
    const typeOf = (s: any) => s?.content?.type ?? s?.step?.content?.type ?? s?.cell?.kind ?? (s ? Object.keys(s).join('/') : null);
    const dump = JSON.stringify(rows.map((r: any) => [r.kind, typeOf(r.step), (r.steps ?? r.items)?.map?.(typeOf)]));
    for (const t of ['director_lineup', 'director_review', 'director_merge']) expect(dump, dump).toContain(`"single","${t}"`);
  });
  it('两轮 (中间夹用户插话) 也不进活动组', () => {
    const two = [
      ...entries.slice(0, 2),
      { id: 'u2', type: 'user_message', detail: '测试别做了', timestamp: 2500 },
      { id: 'l2', type: 'tool_result', toolName: 'director_lineup', toolArgs: { task: 't', revise: true }, output: JSON.stringify(lineup), success: true, timestamp: 2600 },
      ...entries.slice(2),
    ] as unknown as TimelineEntry[];
    const items = mapTimelineEntriesToRows(two as never, '/r', { density: 'standard', sessionId: 'sy', agentMode: 'code' } as never) as never;
    const rows = buildTimelineRows(items, false, new Set(), true, false, 'sy') as any[];
    const typeOf = (s: any) => s?.content?.type ?? s?.step?.content?.type ?? s?.cell?.kind ?? null;
    const dump = JSON.stringify(rows.map((r) => [r.kind, typeOf(r.step), (r.steps ?? r.items)?.map?.(typeOf)]));
    expect(dump, dump).not.toContain('"activity"');
    expect(dump, dump).not.toContain('"cluster"');
    const director = rows.filter((r) => r.kind === 'single' && /^director_/.test(typeOf(r.step) ?? ''));
    expect(director.length).toBe(4);
    for (const r of director) expect(isFlatToolRow(r)).toBe(false);
  });
});
