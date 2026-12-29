/** V-12 大 diff 拍平成行 (虚拟列表用): 文件头 / hunk 头 / 行号接得上 */
import { describe, it, expect } from 'vitest';
import { flattenPatches } from '../DiffSurfaceViewer';

describe('flattenPatches', () => {
  it('文件头 + hunk 头 + 每行带新旧行号', () => {
    const rows = flattenPatches([{ oldFileName: 'a.js', newFileName: 'a.js', hunks: [{ oldStart: 3, oldLines: 2, newStart: 3, newLines: 2, lines: [' keep', '-old', '+new'] }] }] as never);
    expect(rows.map((r) => r.t)).toEqual(['file', 'hunk', 'line', 'line', 'line']);
    expect(rows[2]).toMatchObject({ l: { kind: 'ctx', oldNo: 3, newNo: 3 } });
    expect(rows[3]).toMatchObject({ l: { kind: 'del', oldNo: 4 } });
    expect(rows[4]).toMatchObject({ l: { kind: 'add', newNo: 4 } });
  });
});
