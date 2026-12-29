import { describe, it, expect, beforeEach } from 'vitest';
import { __resetReviewRounds, recordReview } from '../reviewTool.js';

beforeEach(() => __resetReviewRounds());

describe('director_review (C-09)', () => {
  const t = { task: '修登录崩溃', reviewer: 'antigravity', author: 'codex' };
  it('没有高 / 中 → 通过', () => {
    expect(recordReview({ ...t, findings: [{ level: 'low', text: '变量名可以更清楚' }] }).verdict).toBe('pass');
  });
  it('有高 / 中 → 退回作者, 第三轮还不过 → 交给用户', () => {
    const f = [{ level: 'high' as const, file: 'a.ts', text: '空指针没处理' }];
    expect(recordReview({ ...t, findings: f })).toMatchObject({ verdict: 'rework', round: 1 });
    expect(recordReview({ ...t, findings: f })).toMatchObject({ verdict: 'rework', round: 2 });
    const r3 = recordReview({ ...t, findings: f });
    expect(r3).toMatchObject({ verdict: 'escalate', round: 3 });
    expect(r3.next).toContain('用户');
  });
  it('通过后轮数清零; 空意见 / 错级别被收拾干净', () => {
    recordReview({ ...t, findings: [{ level: 'medium', text: 'x' }] });
    recordReview({ ...t, findings: [] });
    expect(recordReview({ ...t, findings: [{ level: 'high', text: 'y' }] }).round).toBe(1);
    const r = recordReview({ task: '别的', reviewer: 'codex', findings: [{ level: 'weird' as never, text: 'z' }, { level: 'high', text: ' ' }] });
    expect(r.findings).toEqual([{ level: 'low', text: 'z' }]);
  });

  it('模型自己起的字段名也认 (11-25 真机: {title, note, level, file} 被整条丢掉, 卡片 0 条)', () => {
    const r = recordReview({ task: '字段名', reviewer: 'codex', findings: [
      { title: '缺少空列表用例', note: '建议加 clearDone() === 0', level: 'low', file: 'test/a.test.js' },
      { message: '空指针', severity: 'critical', path: 'src/a.js', line: '12' },
      { description: '命名不一致', level: '中' },
    ] as never });
    expect(r.findings).toEqual([
      { level: 'low', text: '缺少空列表用例 —— 建议加 clearDone() === 0', file: 'test/a.test.js' },
      { level: 'high', text: '空指针', file: 'src/a.js', line: 12 },
      { level: 'medium', text: '命名不一致' },
    ]);
    expect(r.verdict).toBe('rework');
  });
});
