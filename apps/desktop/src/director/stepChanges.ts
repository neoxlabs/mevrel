/**
 * 每步改动按文件列出, 可逐个退回 (E-05)。
 *
 *   外部成员在自己的 worktree 分支上干活。交付后卡片上列出它改了哪些文件 (+/- 行数),
 *   用户觉得某个文件不该动, 点「退回」只把那一个文件恢复成起点的样子, 在它的分支上补一个提交 ——
 *   别的文件不动, 之后合并 / 续上都在这个结果上继续。
 *
 *   起点 = 分支和主仓库当前 HEAD 的 merge-base (分叉点)。主仓库往前走了也不影响。
 *   只认 Neox 建的隔离分支 (分支前缀对得上、是挂出来的 worktree), 防止被拿去改用户自己的分支。
 */

import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { worktreeBranchPrefix } from '@mevrel/core/runtime/agent/worktreeIsolation.js';

export type StepFileChange = { file: string; added: number; removed: number; status: 'added' | 'modified' | 'deleted' | 'binary' };
export type StepChanges = { ok: true; worktree: string; branch: string; base: string; files: StepFileChange[] } | { ok: false; error: string };

const git = (cwd: string, args: string[]) =>
  execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', timeout: 15_000, stdio: ['ignore', 'pipe', 'pipe'] });

function identity(repo: string): string[] {
  const has = (k: string) => { try { return !!git(repo, ['config', k]).trim(); } catch { return false; } };
  return [...(has('user.name') ? [] : ['-c', 'user.name=Neox Director']), ...(has('user.email') ? [] : ['-c', 'user.email=director@neox.local'])];
}

/** 确认是 Neox 建的隔离副本, 返回 { 分支, 主仓库, 起点 } */
function locate(worktree: string): { branch: string; main: string; base: string } | { error: string } {
  if (!worktree || !path.isAbsolute(worktree)) return { error: '找不到这一步的工作副本' };
  let gitDir: string, common: string, branch: string;
  try {
    gitDir = path.resolve(worktree, git(worktree, ['rev-parse', '--git-dir']).trim());
    common = path.resolve(worktree, git(worktree, ['rev-parse', '--git-common-dir']).trim());
    branch = git(worktree, ['rev-parse', '--abbrev-ref', 'HEAD']).trim();
  } catch { return { error: '这一步的工作副本已经不在了' }; }
  if (gitDir === common) return { error: '这不是隔离副本, 不能在这里退回' };
  const main = path.dirname(common);
  if (!branch.startsWith(worktreeBranchPrefix(main))) return { error: '这不是 Mevrel 的隔离分支, 不能在这里退回' };
  let base: string;
  try { base = git(worktree, ['merge-base', 'HEAD', git(main, ['rev-parse', 'HEAD']).trim()]).trim(); }
  catch { return { error: '找不到这一步的起点' }; }
  return { branch, main, base };
}

export function listStepChanges(worktree: string): StepChanges {
  const loc = locate(worktree);
  if ('error' in loc) return { ok: false, error: loc.error };
  /* 已提交 + 没提交的一起算: 对着起点比工作区 */
  const out = git(worktree, ['-c', 'core.quotePath=false', 'diff', '--numstat', '-z', '--no-renames', loc.base]);
  const statusOf = new Map<string, StepFileChange['status']>();
  for (const line of git(worktree, ['-c', 'core.quotePath=false', 'diff', '--name-status', '-z', '--no-renames', loc.base]).split('\0').reduce<string[][]>((acc, tok, i, arr) => {
    if (i % 2 === 0 && tok) acc.push([tok, arr[i + 1] ?? '']);
    return acc;
  }, [])) {
    statusOf.set(line[1], line[0] === 'A' ? 'added' : line[0] === 'D' ? 'deleted' : 'modified');
  }
  const files: StepFileChange[] = [];
  for (const rec of out.split('\0').filter(Boolean)) {
    const m = /^(-|\d+)\t(-|\d+)\t(.+)$/s.exec(rec);
    if (!m) continue;
    const binary = m[1] === '-';
    files.push({ file: m[3], added: binary ? 0 : Number(m[1]), removed: binary ? 0 : Number(m[2]), status: binary ? 'binary' : (statusOf.get(m[3]) ?? 'modified') });
  }
  /* 还没被 git 跟踪的新文件 diff 看不到 */
  for (const f of git(worktree, ['-c', 'core.quotePath=false', 'ls-files', '--others', '--exclude-standard', '-z']).split('\0').filter(Boolean)) {
    if (files.some((x) => x.file === f)) continue;
    let added = 0;
    try {
      const buf = fs.readFileSync(path.join(worktree, f));
      if (buf.includes(0)) { files.push({ file: f, added: 0, removed: 0, status: 'binary' }); continue; }
      const text = buf.toString('utf8');
      added = text ? text.split('\n').length - (text.endsWith('\n') ? 1 : 0) : 0;
    } catch { /* 读不到就记 0 行 */ }
    files.push({ file: f, added, removed: 0, status: 'added' });
  }
  files.sort((a, b) => a.file.localeCompare(b.file));
  return { ok: true, worktree, branch: loc.branch, base: loc.base, files };
}

/** 把一个文件恢复成起点的样子, 在隔离分支上补一个提交 */
export function revertStepFile(worktree: string, file: string): StepChanges {
  const cur = listStepChanges(worktree);
  if (!cur.ok) return cur;
  const hit = cur.files.find((f) => f.file === file);
  if (!hit) return { ok: false, error: '这个文件不在这一步的改动里' };
  try {
    const abs = path.resolve(worktree, file);
    if (!abs.startsWith(path.resolve(worktree) + path.sep)) return { ok: false, error: '文件路径不对' };
    const atBase = (() => { try { git(worktree, ['cat-file', '-e', `${cur.base}:${file}`]); return true; } catch { return false; } })();
    if (!atBase) {
      /* 起点没有这个文件 = 它新建的, 退回就是删掉 */
      git(worktree, ['rm', '-f', '--cached', '--ignore-unmatch', '--', file]);
      fs.rmSync(abs, { force: true });
    } else {
      git(worktree, ['checkout', cur.base, '--', file]);
    }
    if (fs.existsSync(abs)) git(worktree, ['add', '-A', '--', file]);
    const staged = git(worktree, ['-c', 'core.quotePath=false', 'diff', '--cached', '--name-only', '-z']).split('\0').includes(file);
    if (staged) git(worktree, [...identity(worktree), 'commit', '--no-verify', '-q', '-m', `neox: 退回 ${file}`, '--', file]);
  } catch (e: any) {
    return { ok: false, error: `退回失败: ${String(e?.stderr || e?.message || e).trim().split('\n')[0].slice(0, 160)}` };
  }
  return listStepChanges(worktree);
}
