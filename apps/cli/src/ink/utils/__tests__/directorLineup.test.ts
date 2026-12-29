import { describe, it, expect } from 'vitest';
import { lineupView, parseLineupCard, type LineupCardLike } from '../directorLineup.js';

const base = (over: Partial<LineupCardLike> = {}): LineupCardLike => ({
  kind: 'director-lineup', task: '给登录页加验证码', lineup: null, available: [], unavailable: [], pins: { project: {}, once: {} }, ...over,
});

describe('director_lineup 在 CLI 里的紧凑渲染 (K-04)', () => {
  it('只认阵容卡: pin 的一句话、半截 JSON 都不是', () => {
    expect(parseLineupCard(JSON.stringify(base()))?.task).toBe('给登录页加验证码');
    expect(parseLineupCard('这次 implement 给 codex (只管这一次)')).toBeNull();
    expect(parseLineupCard('{"kind":"director-lineup","task":"x"')).toBeNull();
    expect(parseLineupCard('{"kind":"director-review"}')).toBeNull();
  });

  it('有大脑: 一步一行 角色 · 谁 · 第一条理由; 审查单独一行; 钉过的标出来; 缺的淡', () => {
    const v = lineupView(base({
      lineup: {
        size: 'medium', selfHandle: false,
        steps: [
          { role: 'plan', accountId: 'codex', vendor: 'codex', why: ['额度多', '擅长拆任务'], dispatchAs: 'codex' },
          { role: 'implement', accountId: 'claude', vendor: 'claude', why: ['写得稳'], pinned: true, dispatchAs: 'claude_code' },
        ],
        reviewer: { accountId: 'agy', vendor: 'antigravity', why: ['换一家审'], dispatchAs: 'antigravity' },
        missing: [{ role: 'frontend', reason: '没有合适的' }],
      },
    }), true);
    expect(v.size).toBe('中等');
    expect(v.rows.map((r) => [r.role, r.agent, r.why, r.mark ?? '', !!r.muted])).toEqual([
      ['计划', 'Codex', '额度多', '', false],
      ['实现', 'Claude Code', '写得稳', 'pinned', false],
      ['审查', 'Antigravity', '换一家审', '', false],
      ['前端', '缺', '没有合适的', '', true],
    ]);
  });

  it('小活: 一行「我自己改」', () => {
    const v = lineupView(base({ lineup: { size: 'small', selfHandle: true, steps: [], reviewer: null } }), true);
    expect(v.rows).toHaveLength(1);
    expect(v.rows[0]!.agent).toBe('我自己改');
  });

  it('改计划 (第 2 版): 换了人的、新加的标出来', () => {
    const v = lineupView(base({
      revision: 2,
      revisedFrom: [{ role: 'plan', dispatchAs: 'codex' }, { role: 'implement', dispatchAs: 'codex' }],
      lineup: {
        size: 'large', selfHandle: false,
        steps: [
          { role: 'plan', accountId: 'codex', vendor: 'codex', dispatchAs: 'codex' },
          { role: 'implement', accountId: 'agy', vendor: 'antigravity', dispatchAs: 'antigravity' },
          { role: 'docs', accountId: 'codex', vendor: 'codex', dispatchAs: 'codex' },
        ],
        reviewer: null,
      },
    }), false);
    expect(v.revision).toBe(2);
    expect(v.rows.map((r) => [r.role, r.mark ?? ''])).toEqual([['Plan', ''], ['Build', 'changed'], ['Docs', 'added']]);
  });

  it('开源版 (没有大脑): 列出能派的 (档位 · 已用) 和用不了的; 「这次全给 Codex」钉的那家标出来', () => {
    const v = lineupView(base({
      available: [
        { accountId: 'codex', vendor: 'codex', dispatchAs: 'codex', plan: 'Plus', usedPercent: 42 },
        { accountId: 'claude', vendor: 'claude', dispatchAs: 'claude_code', plan: 'Max' },
      ],
      unavailable: [{ vendor: 'antigravity', reason: '没登录' }],
      pins: { project: {}, once: { plan: 'codex', implement: 'codex' } },
    }), true);
    expect(v.rows.map((r) => [r.role, r.agent, r.why, r.mark ?? '', !!r.muted])).toEqual([
      ['可派', 'Codex', 'Plus · 已用 42%', 'pinned', false],
      ['可派', 'Claude Code', 'Max', '', false],
      ['用不了', 'Antigravity', '没登录', '', true],
    ]);
  });
});
