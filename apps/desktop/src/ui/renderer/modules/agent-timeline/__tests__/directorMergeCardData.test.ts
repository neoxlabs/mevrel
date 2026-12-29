/** 合并卡的数据读法: 改动量、撞文件、旧卡 (没有 stats) 兼容 */
import { describe, it, expect } from 'vitest';
import { overlapMap, stepFiles, stepTotals, branchOwner } from '../cells/DirectorMergeCard';

const step = (branch: string, files: string[], stats?: Array<[string, number, number]>) =>
  ({ branch, state: 'clean' as const, files, conflicts: [], ...(stats ? { stats } : {}) });

describe('合并卡数据', () => {
  it('加删行合计; 二进制 (-1) 不算进行数', () => {
    expect(stepTotals(step('b', ['a', 'img.png'], [['a', 12, 3], ['img.png', -1, -1]]))).toEqual({ add: 12, del: 3, known: true });
    expect(stepTotals(step('b', ['a']))).toEqual({ add: 0, del: 0, known: false });
  });

  it('只有被两个以上分支改到的文件才算撞', () => {
    const m = overlapMap([step('x', ['src/a.ts', 'src/b.ts']), step('y', ['src/b.ts', 'test/c.ts']), step('z', ['src/b.ts'])]);
    expect([...m.entries()]).toEqual([['src/b.ts', [0, 1, 2]]]);
  });

  it('旧卡没有 stats: 文件照列, 行数标未知', () => {
    expect(stepFiles({ ...step('b', ['a.ts']), conflicts: ['c.ts'] })).toEqual([{ file: 'a.ts', add: -1, del: -1 }, { file: 'c.ts', add: -1, del: -1 }]);
  });

  it('从分支名认出是谁干的', () => {
    expect(branchOwner('neox/agent/ext-antigravity-a4ab2f7c')).toEqual({ agent: 'antigravity', tag: 'a4ab2f7c' });
    expect(branchOwner('feature/x')).toEqual({ tag: 'x' });
  });
});
