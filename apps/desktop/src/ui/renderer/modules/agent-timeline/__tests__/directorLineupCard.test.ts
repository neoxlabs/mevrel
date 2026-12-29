/** Director 建议阵容卡: director_lineup 的 propose 结果画成卡, 不露 JSON; pin 走一句话 */
import { describe, it, expect } from 'vitest';
import { entryStepTitle, mapTimelineEntries } from '../mapTimeline';
import { liveFor, planDiff } from '../cells/DirectorLineupCard';
import { isAnswerToolCard } from '../toolCards/toolCardTypes';
import type { TimelineEntry } from '../../../utils/workspaceUtils';

const card = {
  kind: 'director-lineup', task: '登录后崩溃, 修一下',
  lineup: { size: 'medium', selfHandle: false, steps: [{ role: 'fix', accountId: 'codex:~/.codex', vendor: 'codex', why: ['修 bug 最稳'], dispatchAs: 'codex' }], reviewer: { accountId: 'agy', vendor: 'antigravity', why: ['换一家'], dispatchAs: 'antigravity' }, missing: [] },
  available: [], unavailable: [], pins: { project: {}, once: {} },
};

const entry = (over: Partial<TimelineEntry>): TimelineEntry => ({
  id: 'd1', type: 'tool_result', toolName: 'director_lineup', toolArgs: { task: '登录后崩溃, 修一下' }, success: true, timestamp: 1, ...over,
} as unknown as TimelineEntry);

const steps = (e: TimelineEntry) => mapTimelineEntries([e] as never) as unknown as Array<{ content?: { type: string; card?: unknown } }>;

describe('director_lineup → 建议阵容卡', () => {
  it('propose 的 JSON 画成 director_lineup 卡', () => {
    const s = steps(entry({ output: JSON.stringify(card) } as never)).find((x) => x.content?.type === 'director_lineup');
    expect(s?.content?.card).toMatchObject({ task: '登录后崩溃, 修一下' });
  });
  it('标题: 建议阵容 / 改阵容', () => {
    expect(entryStepTitle(entry({}))).toMatch(/建议阵容|Suggested lineup/);
    expect(entryStepTitle(entry({ toolArgs: { action: 'pin', role: 'all', agent: 'codex' } } as never))).toMatch(/改阵容|Change lineup/);
  });
  it('计划卡 (I-04): 按 dispatchAs 依次对上卡片之后派出的成员', () => {
    const rows = [{ key: 's0', dispatchAs: 'codex' }, { key: 's1', dispatchAs: 'codex' }, { key: 'rv', dispatchAs: 'antigravity' }];
    const members = [
      { model: 'codex', status: 'completed', startedAt: 50 },
      { model: 'codex', status: 'completed', startedAt: 110, endedAt: 200, files: ['a.ts'] },
      { model: 'codex', status: 'running', startedAt: 120 },
    ];
    const live = liveFor(rows, members, 100);
    expect(live.get('s0')).toMatchObject({ status: 'completed', files: 1 });
    expect(live.get('s1')?.status).toBe('running');
    expect(live.has('rv')).toBe(false);
  });
  it('重跑 / 换人 (E-09): 那一行改看点了之后派出的成员, 原来那位不会被后面同一家的步骤错领', () => {
    const rows = [{ key: 's0', dispatchAs: 'codex' }, { key: 's1', dispatchAs: 'codex' }];
    const members = [
      { model: 'codex', status: 'failed', startedAt: 110, endedAt: 150 },
      { model: 'codex', status: 'completed', startedAt: 120, endedAt: 180 },
      { model: 'antigravity', status: 'running', startedAt: 300 },
    ];
    const swapped = liveFor(rows, members, 100, { s0: { dispatchAs: 'antigravity', at: 250 } });
    expect(swapped.get('s0')?.status).toBe('running');
    expect(swapped.get('s1')?.status).toBe('completed');
    /* 点了但还没派出去: 排队 */
    const pending = liveFor(rows, members, 100, { s0: { dispatchAs: 'codex', at: 400 } });
    expect(pending.get('s0')?.status).toBe('queued');
    expect(pending.get('s1')?.status).toBe('completed');
    /* 同一家重跑: 只认点之后开始的那位 */
    const again = liveFor(rows, [...members, { model: 'codex', status: 'running', startedAt: 500 }], 100, { s0: { dispatchAs: 'codex', at: 400 } });
    expect(again.get('s0')).toMatchObject({ status: 'running', startedAt: 500 });
  });
  it('改计划 (E-08): 按角色 + 第几次出现对行, 标出新加 / 换人 / 去掉', () => {
    const rows = [
      { key: 's0', role: 'implement', dispatchAs: 'antigravity' },
      { key: 's1', role: 'docs', dispatchAs: 'codex' },
      { key: 'rv', role: 'review', dispatchAs: 'codex' },
    ];
    const prev = [{ role: 'implement', dispatchAs: 'codex' }, { role: 'test', dispatchAs: 'codex' }, { role: 'review', dispatchAs: 'codex' }];
    const d = planDiff(rows, prev);
    expect([...d.changed]).toEqual(['s0']);
    expect([...d.added]).toEqual(['s1']);
    expect(d.removed).toEqual(['test']);
    expect(planDiff(rows, undefined).added.size).toBe(0);
  });
  it('阵容 / 审查 / 合并卡算答案卡: 一轮做完不折进「做好了 · N 步」', () => {
    for (const type of ['director_lineup', 'director_review', 'director_merge']) expect(isAnswerToolCard({ type })).toBe(true);
    expect(isAnswerToolCard({ type: 'terminal' })).toBe(false);
  });
  it('director_review → 审查卡, 标题带审查人', () => {
    const review = { kind: 'director-review', task: 'x', reviewer: 'antigravity', round: 1, findings: [{ level: 'high', text: '空指针' }], verdict: 'rework', next: '退回' };
    const e = entry({ toolName: 'director_review', toolArgs: { reviewer: 'antigravity' }, output: JSON.stringify(review) } as never);
    expect(steps(e).some((x) => x.content?.type === 'director_review')).toBe(true);
    expect(entryStepTitle(e)).toMatch(/审查结果 · antigravity|Review · antigravity/);
  });
  it('director_merge → 合并卡; 标题分预演 / 合并', () => {
    const merge = { kind: 'director-merge', mode: 'predict', repo: '/r', base: 'abc', steps: [{ branch: 'ext-codex', state: 'clean', files: ['a'], conflicts: [] }], ok: true, summary: '能合' };
    const e = entry({ toolName: 'director_merge', toolArgs: { action: 'predict' }, output: JSON.stringify(merge) } as never);
    expect(steps(e).some((x) => x.content?.type === 'director_merge')).toBe(true);
    expect(entryStepTitle(e)).toMatch(/合并预演|Merge preview/);
  });
  it('pin 的一句话不当成卡', () => {
    const s = steps(entry({ toolArgs: { action: 'pin' }, output: '这次 implement 给 codex' } as never));
    expect(s.some((x) => x.content?.type === 'director_lineup')).toBe(false);
  });
});
