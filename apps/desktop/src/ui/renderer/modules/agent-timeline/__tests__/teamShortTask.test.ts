import { describe, expect, it } from 'vitest';
import { shortTask } from '../TeamBoardPill';

describe('shortTask (团队成员一行只放它在干什么)', () => {
  it('skips the repo-path preamble the lead puts first', () => {
    expect(shortTask('仓库路径：/tmp/hub-e2e（这是一个 git 仓库）\n修复 calc.py 里 add 的 bug，返回 a + b')).toMatch(/^修复 calc\.py 里 add 的 bug/);
  });
  it('preamble in the same sentence as the task (11-15 run 2)', () => {
    expect(shortTask('仓库路径：/tmp/hub-e2e2（git 仓库，worktree 隔离），修复 calc.py 里 add 的 bug')).toMatch(/^修复 calc\.py 里 add/);
  });
  it('paths shrink to file names', () => {
    expect(shortTask('改动 /tmp/hub-e2e/calc.py 中 add 的返回')).toBe('改动 calc.py 中 add 的返回');
  });
  it('drops a leading 「任务：」 label', () => {
    expect(shortTask('任务：修复 add 的 bug')).toBe('修复 add 的 bug');
  });
  it('long tasks are cut', () => {
    expect(shortTask('给 calc.py 写 pytest 测试 test_calc.py，覆盖整数、浮点、负数和零的情况').length).toBeLessThanOrEqual(27);
  });
});
