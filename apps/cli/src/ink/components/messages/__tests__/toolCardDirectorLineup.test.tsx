/**
 * director_lineup 的结果在 CLI 时间线里是几行「角色 · 谁 · 理由」, 不是一坨 JSON (K-04)。
 */
import React from 'react';
import { describe, it, expect } from 'vitest';
import { render } from 'ink-testing-library';
import { ToolCard } from '../ToolCard.js';

const card = JSON.stringify({
  kind: 'director-lineup', task: '给登录页加验证码', at: 1, repo: '/r',
  lineup: {
    size: 'medium', selfHandle: false,
    steps: [
      { role: 'plan', accountId: 'codex', vendor: 'codex', why: ['额度多'], dispatchAs: 'codex' },
      { role: 'implement', accountId: 'claude', vendor: 'claude', why: ['写得稳'], pinned: true, dispatchAs: 'claude_code' },
    ],
    reviewer: { accountId: 'agy', vendor: 'antigravity', why: ['换一家审'], dispatchAs: 'antigravity' },
    missing: [],
  },
  available: [], unavailable: [], pins: { project: {}, once: {} },
});

describe('ToolCard · director_lineup', () => {
  it('阵容卡: 标题是任务, 一步一行, 没有 JSON', () => {
    const { lastFrame } = render(<ToolCard type={'director_lineup' as any} message={card.slice(0, 120)} details={card} isComplete />);
    const frame = lastFrame() ?? '';
    expect(frame).toContain('给登录页加验证码');
    expect(frame).toMatch(/Codex/);
    expect(frame).toMatch(/Claude Code/);
    expect(frame).toMatch(/Antigravity/);
    expect(frame).toContain('额度多');
    expect(frame).not.toContain('"kind"');
  });

  it('pin 的一句话: 标题「改阵容」, 那句话挂在下面', () => {
    const said = '这次 plan / implement 给 codex (只管这一次, 说「以后都这样」才记到仓库)。';
    const { lastFrame } = render(<ToolCard type={'director_lineup' as any} message={said} details={'args:\n{"action":"pin","role":"all","agent":"codex"}'} isComplete />);
    const frame = lastFrame() ?? '';
    expect(frame).toMatch(/改阵容|Change lineup/);
    expect(frame).toContain('给 codex');
  });
});
