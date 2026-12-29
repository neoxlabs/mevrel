import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { attachmentDirFor, materializeAttachments } from '../attachmentStore.js';
import { prepareTaskInputText } from '../agentRuntimeHostHelpers.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'neox-att-')); dirs.push(d); return d; };
const PNG_1PX = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

describe('附件落盘', () => {
  it('「工作」任务落进任务文件夹的 附件/, 提示里带上原件路径', () => {
    const home = tmp();
    const task = path.join(home, '2026-12-12 试卷整理');
    fs.mkdirSync(task);
    const atts = [
      { type: 'image' as const, data: PNG_1PX, name: 'mmexport1.jpg', mediaType: 'image/png' },
      { type: 'image' as const, data: PNG_1PX, mediaType: 'image/png' },
      { type: 'file' as const, data: '日期,销售额\n2026-01-01,100\n', name: '销售明细.csv' },
    ];
    const written = materializeAttachments(atts, task, home);
    expect(written).toHaveLength(3);
    expect(atts.map((a) => path.relative(task, a.path!))).toEqual([
      path.join('附件', 'mmexport1.jpg'), path.join('附件', '图片-2.png'), path.join('附件', '销售明细.csv'),
    ]);
    expect(fs.readFileSync(atts[2]!.path!, 'utf8')).toContain('2026-01-01,100');
    const prompt = prepareTaskInputText('按页码排好', { attachments: atts } as any);
    expect(prompt).toContain(`path=${atts[0]!.path}`);
    expect(prompt).toContain(`path=${atts[2]!.path}`);
  });

  it('代码项目落进 .mevrel/attachments/ 且不进 git; 同一张图重复附只存一份', () => {
    const home = tmp();
    const proj = tmp();
    expect(attachmentDirFor(proj, home)).toEqual({ dir: path.join(proj, '.mevrel', 'attachments'), inProject: true });
    const a = [{ type: 'image' as const, data: PNG_1PX, name: 'shot.png' }];
    const b = [{ type: 'image' as const, data: PNG_1PX, name: 'shot.png' }];
    materializeAttachments(a, proj, home);
    materializeAttachments(b, proj, home);
    expect(a[0]!.path).toBe(b[0]!.path);
    expect(fs.readFileSync(path.join(proj, '.mevrel', 'attachments', '.gitignore'), 'utf8')).toBe('*\n');
  });

  it('拖进来的本机文件复制进任务文件夹; 已在附件目录里的不动; 网址不落盘', () => {
    const home = tmp();
    const task = path.join(home, 't');
    fs.mkdirSync(task);
    const src = path.join(tmp(), 'brief.md');
    fs.writeFileSync(src, '# 产品简介');
    const atts = [{ type: 'file' as const, data: '', name: 'brief.md', path: src }, { type: 'url' as const, data: 'https://x.com' }];
    materializeAttachments(atts, task, home);
    expect(atts[0]!.path).toBe(path.join(task, '附件', 'brief.md'));
    expect((atts[1] as any).path).toBeUndefined();
    expect(materializeAttachments(atts, task, home)).toEqual([]);
  });

  it('粘贴 / 网页拖入的文档 (没路径): 用渲染端带来的原始字节落盘, 落完把字节清掉 (12-12)', () => {
    const home = tmp();
    const task = path.join(home, 't');
    fs.mkdirSync(task);
    const docx = Buffer.from('PK\u0003\u0004fake-docx-bytes');
    const atts: any[] = [{
      type: 'file', data: '', name: '合同.docx', fileId: 'f1',
      original: `data:application/vnd.openxmlformats-officedocument.wordprocessingml.document;base64,${docx.toString('base64')}`,
    }];
    materializeAttachments(atts, task, home);
    expect(atts[0].path).toBe(path.join(task, '附件', '合同.docx'));
    expect(fs.readFileSync(atts[0].path).equals(docx)).toBe(true);
    expect(atts[0].original).toBeUndefined();
  });
});
