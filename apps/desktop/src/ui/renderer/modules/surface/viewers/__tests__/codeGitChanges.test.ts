import { describe, it, expect } from 'vitest';
import { computeHunks } from '../CodeGitChanges';

describe('computeHunks · 编辑器左侧改动标记', () => {
  const head = 'a\nb\nc\nd\ne\n';

  it('没改 → 没有标记', () => {
    expect(computeHunks(head, head)).toEqual([]);
  });

  it('新增行 → add, 行号是当前文件里的', () => {
    expect(computeHunks(head, 'a\nb\nX\nY\nc\nd\ne\n')).toEqual([{ type: 'add', start: 3, end: 4, oldLines: [] }]);
  });

  it('修改行 → mod, 带原内容', () => {
    expect(computeHunks(head, 'a\nB\nc\nd\ne\n')).toEqual([{ type: 'mod', start: 2, end: 2, oldLines: ['b'] }]);
  });

  it('删除行 → del, 标在删除点之后那一行', () => {
    expect(computeHunks(head, 'a\nd\ne\n')).toEqual([{ type: 'del', start: 2, end: 2, oldLines: ['b', 'c'] }]);
  });

  it('删在文件尾 → start 超出当前行数 (画在最后一行)', () => {
    const h = computeHunks(head, 'a\nb\nc\n');
    expect(h).toEqual([{ type: 'del', start: 4, end: 4, oldLines: ['d', 'e'] }]);
  });

  it('CRLF 当成同一份', () => {
    expect(computeHunks(head, head.replace(/\n/g, '\r\n'))).toEqual([]);
  });
});
