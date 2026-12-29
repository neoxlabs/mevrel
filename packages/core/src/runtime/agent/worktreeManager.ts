
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { neoxHome } from '@mevrel/kernel/platform/neoxHome.js';

export interface ManagedWorktree {
  path: string;
  branch: string;
  head?: string;
  isMain: boolean;
}

export interface CreateWorktreeOptions {
  /** 主仓库任意子路径 */
  repoPath: string;
  /** 分支后缀名 (缺省自动生成) */
  name?: string;
  /** 基于哪个 ref 创建 (默认 HEAD) */
  baseRef?: string;
  /** 是否执行 .mevrel/worktree-setup.sh (默认 true) */
  runSetupScript?: boolean;
}

export interface CreateWorktreeResult {
  gitRoot: string;
  worktreePath: string;
  branch: string;
  copiedIncludes: string[];
  setupRan?: string;
}

/** 读取仓库根目录的 `.worktreeinclude` (去除空行和 # 注释) */
export function readWorktreeIncludePatterns(gitRoot: string): string[] {
  const file = path.join(gitRoot, '.worktreeinclude');
  if (!fs.existsSync(file)) return [];
  try {
    return fs.readFileSync(file, 'utf8')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !l.startsWith('#'));
  } catch {
    return [];
  }
}

/** 将 `.worktreeinclude` 列出的文件/目录安全复制到新 worktree (跳过越界路径) */
export function copyWorktreeIncludes(gitRoot: string, worktreePath: string): string[] {
  const patterns = readWorktreeIncludePatterns(gitRoot);
  const copied: string[] = [];
  const rootResolved = path.resolve(gitRoot);

  for (const rel of patterns) {
    const cleanRel = rel.replace(/^\/+/, '');
    if (!cleanRel || cleanRel.includes('..')) continue;
    const src = path.resolve(rootResolved, cleanRel);
    if (!src.startsWith(rootResolved + path.sep) && src !== rootResolved) continue;
    if (!fs.existsSync(src)) continue;
    const dst = path.resolve(worktreePath, cleanRel);
    try {
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.cpSync(src, dst, { recursive: true, force: true });
      copied.push(cleanRel);
    } catch { /* skip unreadable include */ }
  }
  return copied;
}

/** 解析 git 仓库根路径 */
export function resolveGitRoot(dir: string): string | null {
  try {
    return execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd: dir,
      encoding: 'utf8',
      timeout: 8_000,
    }).trim() || null;
  } catch {
    return null;
  }
}

/** 列出当前仓库全部 worktree */
export function listRepoWorktrees(repoPath: string): ManagedWorktree[] {
  const gitRoot = resolveGitRoot(repoPath);
  if (!gitRoot) return [];
  try {
    const raw = execFileSync('git', ['worktree', 'list', '--porcelain'], {
      cwd: gitRoot,
      encoding: 'utf8',
      timeout: 8_000,
    });
    const out: ManagedWorktree[] = [];
    const blocks = raw.trim().split(/\n\s*\n/);
    for (const block of blocks) {
      let wtPath = '';
      let branch = '';
      let head = '';
      for (const line of block.split('\n')) {
        if (line.startsWith('worktree ')) wtPath = line.slice(9).trim();
        else if (line.startsWith('HEAD ')) head = line.slice(5).trim();
        else if (line.startsWith('branch ')) branch = line.slice(7).trim().replace(/^refs\/heads\//, '');
      }
      if (wtPath) {
        out.push({
          path: wtPath,
          branch: branch || '(detached)',
          head: head || undefined,
          isMain: path.resolve(wtPath) === path.resolve(gitRoot),
        });
      }
    }
    return out;
  } catch {
    return [];
  }
}

/** 创建独立 Worktree + 应用 `.worktreeinclude` + 可选 setup 脚本 */
export function createManagedWorktree(opts: CreateWorktreeOptions): CreateWorktreeResult {
  const gitRoot = resolveGitRoot(opts.repoPath);
  if (!gitRoot) throw new Error(`Not inside a git repository: ${opts.repoPath}`);

  const repoName = path.basename(gitRoot).replace(/[^a-zA-Z0-9._-]/g, '-');
  const slug = (opts.name || `wt-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`)
    .replace(/[^a-zA-Z0-9._/-]/g, '-');
  const branch = slug.startsWith('mevrel/') ? slug : `mevrel/${slug}`;
  const baseDir = neoxHome('worktrees', repoName);
  fs.mkdirSync(baseDir, { recursive: true });
  const worktreePath = path.join(baseDir, slug.replace(/\//g, '-'));

  execFileSync(
    'git',
    ['worktree', 'add', '-b', branch, worktreePath, opts.baseRef || 'HEAD'],
    { cwd: gitRoot, encoding: 'utf8', timeout: 30_000 },
  );

  const copiedIncludes = copyWorktreeIncludes(gitRoot, worktreePath);

  let setupRan: string | undefined;
  if (opts.runSetupScript !== false) {
    for (const relScript of ['.mevrel/worktree-setup.sh', '.mentonte/worktree-setup.sh', '.neox/worktree-setup.sh']) {
      const scriptAbs = path.join(worktreePath, relScript);
      if (fs.existsSync(scriptAbs)) {
        execFileSync('bash', [scriptAbs], {
          cwd: worktreePath,
          timeout: 120_000,
          stdio: 'pipe',
        });
        setupRan = relScript;
        break;
      }
    }
  }

  return { gitRoot, worktreePath, branch, copiedIncludes, setupRan };
}

/** 将 worktree 的未提交/提交改动生成补丁并应用到主工作区 (Codex Apply to Local 等价) */
export function applyWorktreeChangesToMain(
  gitRoot: string,
  worktreePath: string,
  baseRef = 'HEAD',
): { applied: boolean; patchBytes: number; message: string } {
  const patch = execFileSync('git', ['diff', baseRef], {
    cwd: worktreePath,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
    timeout: 20_000,
  });
  if (!patch.trim()) {
    return { applied: false, patchBytes: 0, message: 'No changes to apply from worktree.' };
  }
  execFileSync('git', ['apply', '--3way', '--whitespace=nowarn'], {
    cwd: gitRoot,
    input: patch,
    encoding: 'utf8',
    timeout: 20_000,
  });
  return {
    applied: true,
    patchBytes: Buffer.byteLength(patch, 'utf8'),
    message: `Applied ${Buffer.byteLength(patch, 'utf8')} bytes of changes into ${gitRoot}.`,
  };
}

/** 移除并归档 worktree (可选择是否同时删分支) */
export function removeManagedWorktree(
  gitRoot: string,
  worktreePath: string,
  opts: { force?: boolean; deleteBranch?: string } = {},
): void {
  const args = ['worktree', 'remove', ...(opts.force ? ['--force'] : []), worktreePath];
  execFileSync('git', args, { cwd: gitRoot, encoding: 'utf8', timeout: 20_000 });
  if (opts.deleteBranch) {
    try {
      execFileSync('git', ['branch', opts.force ? '-D' : '-d', opts.deleteBranch], {
        cwd: gitRoot,
        encoding: 'utf8',
        timeout: 10_000,
      });
    } catch { /* branch already merged or gone */ }
  }
}

/** CX-007: 将主干最新变更同步（merge）进当前 Worktree，冲突时自动回退并返回冲突文件清单 */
export function syncWorktreeFromBase(
  worktreePath: string,
  baseRef = 'main',
): { ok: boolean; syncedRef: string; conflicts?: string[]; message: string } {
  let targetRef = baseRef;
  try {
    execFileSync('git', ['rev-parse', '--verify', targetRef], { cwd: worktreePath, encoding: 'utf8', timeout: 5_000 });
  } catch {
    targetRef = 'HEAD';
  }
  try {
    const out = execFileSync('git', ['merge', '--no-edit', targetRef], {
      cwd: worktreePath,
      encoding: 'utf8',
      timeout: 30_000,
    }).trim();
    return { ok: true, syncedRef: targetRef, message: out || `Synced from ${targetRef}` };
  } catch (err: any) {
    let conflicts: string[] = [];
    try {
      const cf = execFileSync('git', ['diff', '--name-only', '--diff-filter=U'], { cwd: worktreePath, encoding: 'utf8', timeout: 5_000 }).trim();
      conflicts = cf ? cf.split('\n').filter(Boolean) : [];
      execFileSync('git', ['merge', '--abort'], { cwd: worktreePath, encoding: 'utf8', timeout: 5_000 });
    } catch { /* ignore */ }
    return {
      ok: false,
      syncedRef: targetRef,
      conflicts,
      message: conflicts.length
        ? `Merge conflicts with ${targetRef}: ${conflicts.join(', ')} (merge aborted cleanly)`
        : `Sync from ${targetRef} failed: ${err?.message || String(err)}`,
    };
  }
}

/** CX-003 / CX-052: 返回 Worktree 相对基线分支的完整改动文件列表（含已提交 + 未提交） */
export function diffWorktreeAgainstBase(
  worktreePath: string,
  baseRef = 'main',
): { baseRef: string; files: Array<{ status: string; path: string }> } {
  let ref = baseRef;
  for (const cand of [baseRef, 'origin/main', 'main', 'origin/master', 'master', 'HEAD']) {
    try {
      execFileSync('git', ['rev-parse', '--verify', cand], { cwd: worktreePath, encoding: 'utf8', timeout: 4_000 });
      ref = cand;
      break;
    } catch { /* try next */ }
  }
  const files = new Map<string, string>();
  try {
    const committed = execFileSync('git', ['diff', '--name-status', `${ref}...HEAD`], {
      cwd: worktreePath, encoding: 'utf8', timeout: 8_000,
    }).trim();
    for (const line of committed.split('\n')) {
      const m = /^([A-Z])\d*\t(.+)$/.exec(line.trim());
      if (m) files.set(m[2]!.split('\t').pop()!, m[1]!);
    }
  } catch { /* ignore */ }
  try {
    const dirty = execFileSync('git', ['status', '--porcelain'], {
      cwd: worktreePath, encoding: 'utf8', timeout: 8_000,
    }).trim();
    for (const line of dirty.split('\n')) {
      if (line.length < 4) continue;
      const st = line.slice(0, 2).trim() || 'M';
      const p = line.slice(3).trim();
      if (p) files.set(p, st === '??' ? 'A' : st[0]!);
    }
  } catch { /* ignore */ }
  return {
    baseRef: ref,
    files: Array.from(files.entries()).map(([p, status]) => ({ status, path: p })),
  };
}
