import fs from 'node:fs';
import path from 'node:path';
import { neoxHome } from '@mevrel/kernel/platform/neoxHome.js';
import { getModeHomeDir } from '../modeHome.js';

function inside(child: string, parent: string): boolean {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** 工作目录本身就是「工作」下的一个任务文件夹 (不是「工作」根, 也不是代码项目)。 */
export function isWorkTaskDir(workDir: string, workHome = getModeHomeDir('work')): boolean {
  const d = path.resolve(workDir);
  return inside(d, path.resolve(workHome)) && d !== path.resolve(workHome);
}

/** 这个任务的中间文件目录 (建好再返回)。「工作」任务按任务文件夹名, 其它按项目名 + 会话尾号。 */
export function taskScratchDir(workDir: string, sessionId?: string, workHome = getModeHomeDir('work')): string {
  const base = path.basename(path.resolve(workDir)) || 'task';
  const isWorkTask = isWorkTaskDir(workDir, workHome);
  const name = isWorkTask || !sessionId ? base : `${base}-${String(sessionId).replace(/[^a-zA-Z0-9]/g, '').slice(-6)}`;
  const safe = name.replace(/[\\/:*?"<>|'`$&;()!#\u0000-\u001f]/g, '').replace(/\s+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
  const dir = neoxHome('scratch', safe || 'task');
  try { fs.mkdirSync(dir, { recursive: true }); } catch { /* 建不了就只给路径, 模型自己建 */ }
  return dir;
}

export function getFileLayoutPromptSection(workDir: string | undefined, sessionId: string | undefined, lang: 'zh' | 'en', workHome = getModeHomeDir('work')): string {
  if (!workDir) return '';
  const scratch = taskScratchDir(workDir, sessionId, workHome);
  const isWork = inside(path.resolve(workDir), path.resolve(workHome));
  if (lang === 'en') {
    return [
      '## Where files go',
      isWork
        ? `- Deliverables for the user (documents, sheets, slides, images, exported PDFs) go in the task folder: ${workDir}`
        : `- Project code and files that belong in the project go in the project as usual: ${workDir}`,
      `- Everything you only need while working — throwaway scripts, Python virtualenvs, preview / check screenshots, sorted or converted copies, logs — goes in ${scratch}. Never put it in the ${isWork ? 'task folder' : 'project'}; no need to delete it afterwards.`,
      '- Files the user attached are already saved; their paths are in the message. Use those paths instead of searching the disk.',
    ].join('\n');
  }
  return [
    '## 文件放哪',
    isWork
      ? `- 交给用户的成品（文档、表格、演示稿、图片、导出的 PDF 等）放在任务文件夹：${workDir}`
      : `- 属于项目的代码和文件照常写在项目里：${workDir}`,
    `- 只在干活时用的东西——临时脚本、Python 虚拟环境、预览和核对用的截图、排序或转换出来的副本、日志——一律放 ${scratch}，不要放进${isWork ? '任务文件夹' : '项目'}，交付后也不用删。`,
    '- 用户上传的附件已经存好，路径在消息里，直接用，不要去磁盘上找。',
  ].join('\n');
}
