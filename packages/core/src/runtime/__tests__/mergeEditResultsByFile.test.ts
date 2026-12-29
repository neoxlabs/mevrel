import { describe, expect, it } from 'vitest';
import { mergeEditResultsByFile } from '../agentRuntimeHostHelpers.js';

const ok = (file: string, line: number) => ({
  file_path: file, status: 'success', summary: '', metadata: { hunks: [{ start_line: line, old_preview: 'a', new_preview: 'b' }] },
});

describe('mergeEditResultsByFile', () => {
  it('同一文件的多处改动并成一条, hunks 全留 (12-12: app.js 三处只记了最后一处)', () => {
    const merged = mergeEditResultsByFile([ok('app.js', 1), ok('todo.js', 4), ok('app.js', 9), ok('app.js', 11)]);
    expect(merged.map((m) => m.file_path)).toEqual(['app.js', 'todo.js']);
    expect(merged[0].metadata.hunks.map((h: any) => h.start_line)).toEqual([1, 9, 11]);
  });
  it('失败的不进', () => {
    expect(mergeEditResultsByFile([{ file_path: 'a', status: 'error' }, ok('b', 1)]).map((m) => m.file_path)).toEqual(['b']);
  });
  it('不改原对象', () => {
    const a = ok('app.js', 1);
    mergeEditResultsByFile([a, ok('app.js', 2)]);
    expect(a.metadata.hunks).toHaveLength(1);
  });
});
