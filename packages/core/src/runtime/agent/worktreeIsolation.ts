
import { execFileSync, execSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { randomUUID } from 'crypto';
import { cliLogger } from '@mevrel/kernel/platform/cliLogger.js';

// ─── 类型 ───

export interface WorktreeInfo {
  /** worktree 路径 */
  path: string;
  /** 分支名 */
  branch: string;
  /** 基于哪个 commit 创建 */
  baseCommit: string;
  /** 创建时间 */
  createdAt: number;
  /** 关联的 agent ID */
  agentId?: string;
}

export interface WorktreeResult {
  /** worktree 路径（如果有修改保留了） */
  worktreePath?: string;
  /** 分支名（如果有修改保留了） */
  branch?: string;
  /** 是否有修改 */
  hasChanges: boolean;
  /** 修改的文件列表 */
  changedFiles: string[];
  /** 未提交的改动没能自动提交 (钩子 / 超时…): 改动只在 worktree 目录里, 分支上没有 */
  commitError?: string;
}

// ─── 常量 ───

const WORKTREE_PREFIX = '.neox-tree-';
const WORKTREE_BRANCH_PREFIX = 'neox/agent/';

/**
 * 分支前缀照仓库的规矩来 (V-32: 竞品写死前缀, 团队仓库的分支命名规范对不上):
 *   git config neox.branchPrefix (仓库级优先, 其次全局) → 环境变量 NEOX_WORKTREE_BRANCH_PREFIX → 默认 neox/agent/。
 *   只收合法的 ref 片段, 末尾补 / 或 -; 不合法就用默认。
 */
export function worktreeBranchPrefix(workDir: string, env: NodeJS.ProcessEnv = process.env): string {
  let raw = '';
  try {
    raw = execSync('git config --get neox.branchPrefix', { cwd: workDir, encoding: 'utf-8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch { /* 没配 */ }
  if (!raw) raw = (env.NEOX_WORKTREE_BRANCH_PREFIX ?? '').trim();
  if (!raw) return WORKTREE_BRANCH_PREFIX;
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]{0,40}$/.test(raw) || raw.includes('..') || raw.includes('//') || /\.lock(\/|$)/.test(raw)) return WORKTREE_BRANCH_PREFIX;
  return /[/-]$/.test(raw) ? raw : `${raw}/`;
}

// ─── 核心函数 ───

/**
 * 创建 worktree — 为 agent 提供隔离的文件空间
 *
 * @param workDir 主工作目录（必须是 git repo）
 * @param agentId agent 标识（用于命名分支）
 * @returns WorktreeInfo 或 null（如果不在 git repo 中）
 */
export function createWorktree(workDir: string, agentId: string): WorktreeInfo | null {
  // 检查是否是 git repo
  if (!isGitRepo(workDir)) {
    cliLogger.warn('WORKTREE', `${workDir} is not a git repository, skipping worktree`);
    return null;
  }

  const shortId = randomUUID().slice(0, 8);
  const branch = `${worktreeBranchPrefix(workDir)}${agentId}-${shortId}`;
  const worktreePath = path.join(
    path.dirname(workDir),
    `${WORKTREE_PREFIX}${agentId}-${shortId}`,
  );

  try {
    // 获取当前 HEAD commit
    const baseCommit = execSync('git rev-parse HEAD', {
      cwd: workDir,
      encoding: 'utf-8',
      timeout: 5000,
    }).trim();

    // 创建 worktree + 新分支
    execSync(`git worktree add -b "${branch}" "${worktreePath}"`, {
      cwd: workDir,
      encoding: 'utf-8',
      timeout: 10000,
      stdio: 'pipe',
    });

    cliLogger.info('WORKTREE', `Created: ${worktreePath} (branch: ${branch})`);

    return {
      path: worktreePath,
      branch,
      baseCommit,
      createdAt: Date.now(),
      agentId,
    };
  } catch (err: any) {
    cliLogger.error('WORKTREE', `Failed to create worktree: ${err.message}`);
    return null;
  }
}

/**
 * 清理 worktree — 无修改自动删除，有修改保留
 *
 * @returns WorktreeResult 包含修改信息
 */
export function cleanupWorktree(info: WorktreeInfo, workDir: string): WorktreeResult {
  try {
    /* 未提交的改动。-z + quotePath=false: 中文 / 空格文件名原样出来 (不然是带引号的八进制转义),
     * 改名条目是「新名\0旧名」两段, 只取新名。 */
    const uncommitted = parsePorcelainZ(git(info.path, ['-c', 'core.quotePath=false', 'status', '--porcelain', '-z'], 5000));

    let committed: string[] = [];
    if (info.baseCommit) {
      try {
        const ahead = Number(git(info.path, ['rev-list', '--count', `${info.baseCommit}..HEAD`], 5000).trim()) || 0;
        if (ahead > 0) {
          committed = git(info.path, ['-c', 'core.quotePath=false', 'diff', '--name-only', '-z', info.baseCommit, 'HEAD'], 5000)
            .split('\0').filter(Boolean);
          /* 提交了但最终跟起点没差别 (改了又改回去): 仍然算有提交, 留着让人看 */
          if (committed.length === 0) committed = [`(${ahead} commit${ahead > 1 ? 's' : ''})`];
        }
      } catch { /* 起点 commit 找不到: 只按未提交的算 */ }
    }

    const changedFiles = [...new Set([...committed, ...uncommitted])];
    const hasChanges = changedFiles.length > 0;

    if (!hasChanges) {
      // 无修改 — 删除 worktree 和分支
      removeWorktree(info, workDir);
      cliLogger.info('WORKTREE', `Cleaned up (no changes): ${info.path}`);
      return { hasChanges: false, changedFiles: [] };
    }

    // 有未提交的修改 — 自动提交并保留 (钩子不跑、没配身份也能提; 提不上要说出来, 不能让人以为分支上有东西)
    let commitError: string | undefined;
    if (uncommitted.length > 0) {
      try {
        git(info.path, ['add', '-A'], 10000);
        git(info.path, [
          '-c', `user.name=${gitConfig(info.path, 'user.name') || 'Mevrel Agent'}`,
          '-c', `user.email=${gitConfig(info.path, 'user.email') || 'agent@neox.local'}`,
          'commit', '--no-verify', '-m', `Agent ${info.agentId || 'unknown'} work result`,
        ], 30000);
      } catch (err: any) {
        commitError = String(err?.stderr || err?.message || err).trim().split('\n').slice(-3).join(' ').slice(0, 300);
        cliLogger.warn('WORKTREE', `Auto-commit failed in ${info.path}: ${commitError}`);
      }
    }

    cliLogger.info('WORKTREE',
      `Preserved (${changedFiles.length} changes): ${info.path} on branch ${info.branch}`);

    return {
      worktreePath: info.path,
      branch: info.branch,
      hasChanges: true,
      changedFiles,
      ...(commitError ? { commitError } : {}),
    };
  } catch (err: any) {
    cliLogger.error('WORKTREE', `Cleanup failed: ${err.message}`);
    return { hasChanges: false, changedFiles: [] };
  }
}

/**
 * 强制删除 worktree（失败回滚场景）
 */
export function removeWorktree(info: WorktreeInfo, workDir: string): void {
  try {
    execSync(`git worktree remove "${info.path}" --force`, {
      cwd: workDir,
      timeout: 10000,
      stdio: 'pipe',
    });
  } catch {
    // 如果 git worktree remove 失败，直接删目录
    try {
      fs.rmSync(info.path, { recursive: true, force: true });
      execSync('git worktree prune', { cwd: workDir, timeout: 5000, stdio: 'pipe' });
    } catch { /* ignore */ }
  }

  // 删除分支
  try {
    execSync(`git branch -D "${info.branch}"`, {
      cwd: workDir,
      timeout: 5000,
      stdio: 'pipe',
    });
  } catch { /* branch may already be gone */ }
}

/**
 * 列出当前活跃的 neox worktree
 */
export function listWorktrees(workDir: string): WorktreeInfo[] {
  try {
    const output = execSync('git worktree list --porcelain', {
      cwd: workDir,
      encoding: 'utf-8',
      timeout: 5000,
    });

    const worktrees: WorktreeInfo[] = [];
    const blocks = output.split('\n\n').filter(Boolean);

    for (const block of blocks) {
      const lines = block.split('\n');
      const wtPath = lines.find(l => l.startsWith('worktree '))?.slice(9);
      const branch = lines.find(l => l.startsWith('branch '))?.slice(7);

      if (wtPath && branch?.includes(WORKTREE_BRANCH_PREFIX)) {
        worktrees.push({
          path: wtPath,
          branch: branch.replace('refs/heads/', ''),
          baseCommit: '',
          createdAt: 0,
        });
      }
    }

    return worktrees;
  } catch {
    return [];
  }
}

/**
 * 清理所有 stale neox worktree（启动时调用）
 */
export function pruneStaleWorktrees(workDir: string): number {
  const worktrees = listWorktrees(workDir);
  let pruned = 0;
  for (const wt of worktrees) {
    // 检查 worktree 目录是否还存在
    if (!fs.existsSync(wt.path)) {
      try {
        execSync('git worktree prune', { cwd: workDir, timeout: 5000, stdio: 'pipe' });
        pruned++;
      } catch { /* ignore */ }
    }
  }
  return pruned;
}

/**
 * 构建 worktree 通知文本（给 agent 的上下文）
 */
export function buildWorktreeNotice(info: WorktreeInfo, parentWorkDir: string): string {
  return [
    '## Worktree Isolation Notice',
    '',
    `You are operating in an isolated git worktree at: ${info.path}`,
    `Your branch: ${info.branch}`,
    `Parent workspace: ${parentWorkDir}`,
    '',
    'Important:',
    '- File paths in your instructions refer to the parent workspace.',
    '- Translate them to your worktree root when reading/writing.',
    '- Your changes are on a separate branch and will NOT affect the main branch.',
    '- If your task fails, your changes will be discarded.',
    '- If your task succeeds, your changes can be reviewed and merged.',
  ].join('\n');
}

// ─── 工具 ───

/** 不过 shell 跑 git (路径里有空格 / 引号也不怕) */
function git(cwd: string, args: string[], timeout: number): string {
  return execFileSync('git', args, { cwd, encoding: 'utf-8', timeout, stdio: 'pipe' });
}

function gitConfig(cwd: string, key: string): string {
  try { return git(cwd, ['config', '--get', key], 3000).trim(); } catch { return ''; }
}

/** `git status --porcelain -z`: 「XY 路径\0」, 改名 / 复制后面多一段「旧路径\0」 */
export function parsePorcelainZ(out: string): string[] {
  const parts = out.split('\0');
  const files: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i];
    if (entry.length < 4) continue;
    files.push(entry.slice(3));
    if (entry[0] === 'R' || entry[0] === 'C') i++;
  }
  return files;
}

function isGitRepo(dir: string): boolean {
  try {
    execSync('git rev-parse --git-dir', {
      cwd: dir,
      timeout: 3000,
      stdio: 'pipe',
    });
    return true;
  } catch {
    return false;
  }
}
