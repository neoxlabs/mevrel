import { existsSync, mkdirSync, readdirSync, rmdirSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { getDatabase } from '@mevrel/platform/platform/database.js';
import { getModeHomeDir } from '@mevrel/core/runtime/modeHome.js';
import { sameWorkspace } from '../../shared/workspacePath.node.js';

/** 文件夹名里的任务名: 首条消息第一行, 去掉文件名不认的字符, 最多 20 个字。 */
export function taskFolderTitle(prompt: string): string {
  const firstLine = prompt.split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? '';
  const clean = firstLine
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ')
    .replace(/^[.\s]+/, '')
    .replace(/\s+/g, ' ')
    .trim();
  /* 第一个分句够长就只要它 (「写一个 hello.md，内容是…」→「写一个 hello.md」), 文件夹名短而好认 */
  const clause = clean.split(/[，,。；;！!？?]/)[0]!.trim();
  const picked = Array.from(clause).length >= 4 ? clause : clean;
  /* 12-12 体验: 「根据这份产品简介做一份 8 页左右的产品」—— 文件夹名要的是「做的是什么」, 不是请求的客套和来由。
   * 剥掉「请 / 帮我」「根据这份 xx」「做一份」「左右」, 剩下的名词短语够长才用, 否则保留原句 */
  const noun = picked
    .replace(/^(请你?|麻烦你?|帮我|帮忙|给我|我想|我要|你)+\s*/, '')
    /* 「查一下 / 搜搜 / 了解一下」是动作不是题目 (12-12: 文件夹叫「查一下 2026 年国内新能源车」) */
    .replace(/^(查一下|查查|查询|搜一下|搜搜|搜索|看一下|看看|了解一下|调研一下|调研|统计一下|统计|分析一下|总结一下)\s*/, '')
    /* 「把 X 写成 / 做成 / 整理成 Y」→ 题目是 X */
    .replace(/^把\s*(.+?)\s*(写成|做成|整理成|改成|转成|翻译成|画成)[\s\S]*$/, '$1')
    .replace(/^(根据|按照|参考|基于|照着)[^，,。]{1,16}?(?=(做|写|整理|生成|制作|出|画|弄|翻译|总结|改))/, '')
    .replace(/^(做|写|整理|生成|制作|出|画|弄)\s*(一份|一个|一篇|一张|一套|个|份|篇|张|套)\s*/, '')
    .replace(/(左右|大概|大约)/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const chars = Array.from(Array.from(noun).length >= 4 ? noun : picked);
  /* 超长要截时, 前 16 字里有「的」或空格落在后半段就截在那儿, 不切在词中间 */
  let head = chars.slice(0, 16);
  if (chars.length > 16) {
    const at = Math.max(head.lastIndexOf('的'), head.lastIndexOf(' '));
    if (at >= 8) head = head.slice(0, at);
  }
  const cut = head.join('').replace(/[\s，,。.、；;：！!？~～—\-的]+$/, '');
  return cut || '任务';
}

function localDate(now: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

/** 同名已存在就加 (2) (3)…, 不和别的任务混在一个文件夹里。 */
export function pickFreeDir(parent: string, base: string, exists: (p: string) => boolean = existsSync): string {
  let dir = path.join(parent, base);
  for (let i = 2; exists(dir); i++) dir = path.join(parent, `${base} (${i})`);
  return dir;
}

export function isInsideDir(child: string, parent: string): boolean {
  const rel = path.relative(parent, child);
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/** 文件夹里除了系统杂项 (.DS_Store / Thumbs.db) 什么都没有 */
export function isEffectivelyEmptyDir(dir: string): boolean {
  try {
    return readdirSync(dir).every((n) => n === '.DS_Store' || n === 'Thumbs.db' || n === 'desktop.ini');
  } catch {
    return false;
  }
}

/**
 * 一轮跑完任务文件夹还是空的 → 删掉, 会话回到「还没建文件夹」(12-12 体验 16e)。
 *
 * 文件夹在首条消息时就建 (它是这一轮的工作目录, 必须先在), 可问个价格、查个资料这种不出文件的任务
 * 也留下一个空文件夹, `工作/` 里越堆越多。下一条消息真要落文件时 ensureWorkTaskDir 会按那句话再建。
 * 只删「空的、在工作目录里的、本会话自己的」那一个; 删不掉 (被占用 / 权限) 就留着, 不报错。
 */
export function releaseEmptyWorkTaskDir(sessionId: string): boolean {
  try {
    const db = getDatabase();
    const s = db.getSession(sessionId) as { workspacePath?: string; taskDir?: string | null } | null;
    const dir = s?.taskDir ?? '';
    if (!dir || /[\\/]$/.test(dir)) return false;
    const home = getModeHomeDir('work');
    if (!sameWorkspace(s?.workspacePath ?? '', home) || !isInsideDir(dir, home)) return false;
    if (!existsSync(dir) || !isEffectivelyEmptyDir(dir)) return false;
    for (const n of readdirSync(dir)) {
      try { unlinkSync(path.join(dir, n)); } catch { /* 系统杂项删不掉, 下面 rmdir 会失败, 留着就是 */ }
    }
    rmdirSync(dir);
    /* 在项目里的任务回到「项目/」(以分隔符结尾 = 未开始), 根目录的任务清空 */
    const parent = path.dirname(dir);
    db.setSessionTaskDir(sessionId, sameWorkspace(parent, home) ? null : parent + path.sep);
    void import('../mobile-bridge/index.js')
      .then((m) => m.notifyDesktopSessionsChanged())
      .catch(() => { /* 下次刷新也会到 */ });
    return true;
  } catch (err) {
    console.warn('[workTaskDir] 清理空任务文件夹失败:', err);
    return false;
  }
}

/**
 * 这条消息该用的工作目录。不是 Work 本机会话 → null (调用方照旧用 payload.workspacePath)。
 * 建文件夹失败也返回 null: 落回工作根目录, 不挡发送。
 */
export function ensureWorkTaskDir(sessionId: string, prompt: string): string | null {
  try {
    const db = getDatabase();
    const s = db.getSession(sessionId) as { agentMode?: string | null; workspacePath?: string; parentSessionId?: string | null; taskDir?: string | null } | null;
    if (!s || s.parentSessionId) return null;
    const home = getModeHomeDir('work');
    if (!sameWorkspace(s.workspacePath ?? '', home)) return null;

    const saved = s.taskDir ?? '';
    /* 已建好: 文件夹被用户删了就原地重建 (成品照旧落这里, 历史里的路径不失效) */
    if (saved && !/[\\/]$/.test(saved)) {
      if (!existsSync(saved)) mkdirSync(saved, { recursive: true });
      return saved;
    }
    /* 以分隔符结尾 = 在项目里新建的, 还没建任务文件夹; 项目必须在工作目录下 */
    const projectDir = saved ? saved.replace(/[\\/]+$/, '') : '';
    const parent = projectDir && isInsideDir(projectDir, home) ? projectDir : home;
    const dir = pickFreeDir(parent, `${localDate(new Date())} ${taskFolderTitle(prompt)}`);
    mkdirSync(dir, { recursive: true });
    db.setSessionTaskDir(sessionId, dir);
    void import('../mobile-bridge/index.js')
      .then((m) => m.notifyDesktopSessionsChanged())
      .catch(() => { /* 只是让侧栏 / 文件夹胶囊早点拿到, 下次刷新也会到 */ });
    return dir;
  } catch (err) {
    console.warn('[workTaskDir] 建任务文件夹失败, 本轮落工作根目录:', err);
    return null;
  }
}
