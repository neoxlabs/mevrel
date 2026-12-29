import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createRuntimeFileTools } from '../runtimeFileTools.js';

const dir = mkdtempSync(join(tmpdir(), 'nx-req-'));
const tools = createRuntimeFileTools({ resolveWorkspacePath: (p: string) => (p.startsWith('/') ? p : join(dir, p)), formatDisplayPath: (p: string) => p } as any);

describe('写 / 改文件: 正文参数必填', () => {
  it('schema: write_file 要 content, edit 要 new_string, hunks 每项要 new_string; 不用顶层 anyOf', () => {
    expect((tools.writeFile.parameters as any).required).toEqual(['file_path', 'content']);
    expect((tools.edit.parameters as any).required).toEqual(['file_path', 'new_string']);
    expect((tools.edit.parameters as any).properties.hunks.items.required).toEqual(['new_string']);
    expect((tools.writeFile.parameters as any).anyOf).toBeUndefined();
  });

  it('write_file: 顶层一个 + files 里的其余, 都写', async () => {
    await tools.writeFile.function({ file_path: join(dir, 'a.txt'), content: 'A', files: [{ file_path: join(dir, 'b.txt'), content: 'B' }] });
    expect(readFileSync(join(dir, 'a.txt'), 'utf8')).toBe('A');
    expect(readFileSync(join(dir, 'b.txt'), 'utf8')).toBe('B');
  });

  it('write_file: 老写法只给 files 照样认', async () => {
    await tools.writeFile.function({ files: [{ file_path: join(dir, 'c.txt'), content: 'C' }] });
    expect(readFileSync(join(dir, 'c.txt'), 'utf8')).toBe('C');
  });

  it('edit: 顶层一处 + hunks 里更多处, 都改', async () => {
    const f = join(dir, 'e.txt');
    writeFileSync(f, 'one\ntwo\nthree\n');
    await tools.edit.function({ file_path: f, old_string: 'one', new_string: '1', hunks: [{ old_string: 'three', new_string: '3' }] });
    expect(readFileSync(f, 'utf8')).toBe('1\ntwo\n3\n');
  });

  it('edit: 顶层只为凑必填 (没有定位) 时只按 hunks 改', async () => {
    const f = join(dir, 'g.txt');
    writeFileSync(f, 'x\ny\n');
    await tools.edit.function({ file_path: f, new_string: '', hunks: [{ old_string: 'y', new_string: 'Y' }] });
    expect(readFileSync(f, 'utf8')).toBe('x\nY\n');
  });
});
