import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getFileLayoutPromptSection, isWorkTaskDir, taskScratchDir } from '../fileLayoutSection.js';
import { neoxHome } from '@mevrel/kernel/platform/neoxHome.js';

const made: string[] = [];
afterEach(() => { for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });

describe('文件放哪', () => {
  it('「工作」任务: 成品给任务文件夹, 中间文件给 ~/.neox/scratch/<任务文件夹名>', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'neox-work-'));
    made.push(home);
    const task = path.join(home, '2026-12-12 试卷整理');
    const scratch = taskScratchDir(task, 'session-abc123', home);
    made.push(scratch);
    expect(scratch).toBe(neoxHome('scratch', '2026-12-12-试卷整理'));
    expect(fs.existsSync(scratch)).toBe(true);
    const zh = getFileLayoutPromptSection(task, 'session-abc123', 'zh', home);
    expect(zh).toContain(`任务文件夹：${task}`);
    expect(zh).toContain(scratch);
    expect(zh).toContain('虚拟环境');
  });

  it('代码项目: 项目代码照常写在项目里, 中间文件目录带会话尾号, 不同会话不撞', () => {
    const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'proj-'));
    made.push(proj);
    const a = taskScratchDir(proj, 'session-111111aaaaaa', '/nonexistent-work-home');
    const b = taskScratchDir(proj, 'session-222222bbbbbb', '/nonexistent-work-home');
    made.push(a, b);
    expect(a).not.toBe(b);
    expect(getFileLayoutPromptSection(proj, 'session-111111aaaaaa', 'en', '/nonexistent-work-home')).toContain('belong in the project');
    expect(getFileLayoutPromptSection(undefined, 's', 'zh')).toBe('');
  });

  it('isWorkTaskDir: 只有「工作」下的任务文件夹算, 「工作」根和代码项目不算', () => {
    expect(isWorkTaskDir('/w/2026-12-12 产品介绍', '/w')).toBe(true);
    expect(isWorkTaskDir('/w', '/w')).toBe(false);
    expect(isWorkTaskDir('/code/proj', '/w')).toBe(false);
  });
});
