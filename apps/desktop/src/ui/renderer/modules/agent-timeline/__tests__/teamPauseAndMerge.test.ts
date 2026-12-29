import { describe, expect, it } from 'vitest';
import { dotOf, pauseLabel, statusMeta, supersedingCheck } from '../TeamBoardPill';
import type { TeamBoardMember } from '../../../state/teamBoardStore';

const base: TeamBoardMember = { id: 'Codex-2#3', status: 'completed', startedAt: 0, endedAt: 100, lastActivityAt: 100, files: [], fileCount: 0 };
const bad = { command: 'pytest test_calc.py', ok: false, tail: '21 failed, 2 passed', at: 90 };
const merged = { command: 'pytest', ok: true, tail: '23 passed in 0.1s', at: 200 };

describe('团队看板: 外因暂停 / 合并后的检查 (11-15 真机「2 个没做成」)', () => {
  it('网络断了是暂停 (黄), 不是没做成 (红)', () => {
    const m = { ...base, status: 'paused', pauseReason: 'network' };
    expect(dotOf('paused')).toBe('stall');
    expect(statusMeta(m, 0, true)).toBe('网络断了 · 暂停');
    expect(pauseLabel('rate_limit', true)).toBe('被限流 · 暂停');
  });

  it('成员在自己副本里没过、统筹合并后在仓库里跑过了: 以合并后的为准', () => {
    expect(supersedingCheck({ ...base, lastCheck: bad }, merged)).toBe(merged);
  });

  it('交付了但自己没跑检查: 统筹合并后跑过的为准', () => {
    expect(supersedingCheck(base, merged)).toBe(merged);
  });

  it('网络断了但改过文件、之后统筹合并检查过了: 算做成; 没改过文件的不算', () => {
    const p = { ...base, status: 'paused', pauseReason: 'network' };
    expect(supersedingCheck({ ...p, fileCount: 1, files: ['calc.py'] }, merged)).toBe(merged);
    expect(supersedingCheck(p, merged)).toBeUndefined();
  });

  it('统筹的检查比成员收尾早、或者也没过: 成员的失败照实算', () => {
    expect(supersedingCheck({ ...base, lastCheck: bad }, { ...merged, at: 50 })).toBeUndefined();
    expect(supersedingCheck({ ...base, lastCheck: bad }, { ...merged, ok: false, tail: '1 failed' })).toBeUndefined();
    expect(supersedingCheck({ ...base, status: 'failed', lastCheck: bad }, merged)).toBeUndefined();
  });
});
