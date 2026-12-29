/**
 * 合并引擎 (E-06 · I-07) —— 各家在自己的 worktree 分支上干完, 按依赖顺序合回用户的仓库。
 *
 *   predict: 不动工作区, 用 `git merge-tree --write-tree` 逐个模拟 (后一个在前一个合完的结果上模拟), 报出会冲突的文件。
 *   merge:   仓库必须干净; 按顺序 `git merge --no-ff`, 遇到冲突立刻 `merge --abort` 停下, 已合的不回滚, 原样报告。
 *            失败就是失败: 不自动挑一边、不偷偷 rebase。
 */

import { execFileSync } from 'node:child_process';
import type { Tool } from '@mevrel/kernel/types/index.js';
import { ToolCategory, ToolPermission } from '@mevrel/kernel/types/permissions.js';

export const MERGE_TOOL_NAME = 'director_merge';

export type MergeItem = { branch: string; label?: string };
export type MergeStep = {
  branch: string;
  label?: string;
  state: 'clean' | 'conflict' | 'merged' | 'skipped' | 'missing' | 'empty';
  files: string[];
  conflicts: string[];
  commit?: string;
  /** 每个文件加 / 删了几行 (二进制记 -1), 和 files 同序 —— 卡片用它画改动量, 不再只罗列文件名 */
  stats?: Array<[file: string, add: number, del: number]>;
  /** 分支最新一次提交的标题 (这一枝干了什么) 与相对基线的提交数 */
  subject?: string;
  commits?: number;
};
export type MergeCard = {
  kind: 'director-merge';
  mode: 'predict' | 'merge';
  repo: string;
  base: string;
  steps: MergeStep[];
  ok: boolean;
  /** 给统筹 / 用户的一句话 */
  summary: string;
  error?: string;
};

const git = (cwd: string, args: string[], timeout = 30_000) =>
  execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', timeout, stdio: ['ignore', 'pipe', 'pipe'] });
/** 用户自己的身份优先; 仓库和全局都没配时才补一个, 不然合并 / 临时提交直接失败 */
function identity(repo: string): string[] {
  const has = (k: string) => { try { return !!git(repo, ['config', k]).trim(); } catch { return false; } };
  return [...(has('user.name') ? [] : ['-c', 'user.name=Neox Director']), ...(has('user.email') ? [] : ['-c', 'user.email=director@neox.local'])];
}
const tryGit = (cwd: string, args: string[]) => { try { return { ok: true as const, out: git(cwd, args) }; } catch (e: any) { return { ok: false as const, out: String(e?.stdout ?? ''), err: String(e?.stderr ?? e?.message ?? e) }; } };

/** from...to 的改动: 文件 + 每个文件的增删行 + 分支提交数 + 最新提交标题 */
export function branchChanges(repo: string, from: string, to: string): Pick<MergeStep, 'files' | 'stats' | 'subject' | 'commits'> {
  const r = tryGit(repo, ['-c', 'core.quotePath=false', 'diff', '--numstat', '--no-renames', `${from}...${to}`]);
  const stats: NonNullable<MergeStep['stats']> = [];
  if (r.ok) {
    for (const line of r.out.split('\n')) {
      const m = /^(\d+|-)\t(\d+|-)\t(.+)$/.exec(line);
      if (m) stats.push([m[3], m[1] === '-' ? -1 : Number(m[1]), m[2] === '-' ? -1 : Number(m[2])]);
    }
  }
  if (!stats.length) return { files: [] };
  const n = Number(tryGit(repo, ['rev-list', '--count', `${from}..${to}`]).out.trim());
  const subject = tryGit(repo, ['log', '-1', '--format=%s', to]).out.trim();
  return { files: stats.map((s) => s[0]), stats, ...(subject ? { subject: subject.slice(0, 160) } : {}), ...(n > 0 ? { commits: n } : {}) };
}

/** git merge-tree --write-tree: 退出 0 = 干净, 1 = 有冲突 (输出里列冲突文件); 第一行是结果 tree */
function simulate(repo: string, ours: string, theirs: string): { clean: boolean; tree?: string; conflicts: string[] } {
  const r = tryGit(repo, ['merge-tree', '--write-tree', '--name-only', '--no-messages', ours, theirs]);
  const lines = r.out.split('\n').filter(Boolean);
  if (r.ok) return { clean: true, tree: lines[0], conflicts: [] };
  if (!lines.length) throw new Error(`git merge-tree 不可用 (要 git 2.38+): ${'err' in r ? r.err.trim().slice(0, 200) : ''}`);
  return { clean: false, tree: lines[0], conflicts: [...new Set(lines.slice(1))] };
}

export function predictMerge(repo: string, items: MergeItem[]): MergeCard {
  const base = git(repo, ['rev-parse', 'HEAD']).trim();
  let ours = base;
  const steps: MergeStep[] = [];
  let blocked = false;
  for (const it of items) {
    if (!tryGit(repo, ['rev-parse', '--verify', `${it.branch}^{commit}`]).ok) { steps.push({ ...it, state: 'missing', files: [], conflicts: [] }); continue; }
    const ch = branchChanges(repo, base, it.branch);
    if (!ch.files.length) { steps.push({ ...it, state: 'empty', ...ch, conflicts: [] }); continue; }
    if (blocked) { steps.push({ ...it, state: 'skipped', ...ch, conflicts: [] }); continue; }
    const s = simulate(repo, ours, it.branch);
    if (s.clean && s.tree) {
      /* 在模拟结果上接着模拟下一个: 造一个只存在于对象库的临时提交, 不动任何引用 */
      ours = git(repo, [...identity(repo), 'commit-tree', s.tree, '-p', ours, '-p', it.branch, '-m', `predict ${it.branch}`]).trim();
      steps.push({ ...it, state: 'clean', ...ch, conflicts: [] });
    } else {
      steps.push({ ...it, state: 'conflict', ...ch, conflicts: s.conflicts });
      blocked = true;
    }
  }
  const conflict = steps.find((s) => s.state === 'conflict');
  return {
    kind: 'director-merge', mode: 'predict', repo, base: base.slice(0, 10), steps, ok: !conflict && !steps.some((s) => s.state === 'missing'),
    summary: conflict
      ? `合到 ${conflict.label ?? conflict.branch} 会冲突 (${conflict.conflicts.slice(0, 5).join(', ')}), 先让作者在自己的分支上解决, 或调整合并顺序。`
      : `${steps.filter((s) => s.state === 'clean').length} 个分支按顺序都能干净合进去。`,
  };
}

export function runMerge(repo: string, items: MergeItem[]): MergeCard {
  const dirty = git(repo, ['status', '--porcelain', '--untracked-files=no']).trim();
  const base = git(repo, ['rev-parse', 'HEAD']).trim();
  if (dirty) {
    return { kind: 'director-merge', mode: 'merge', repo, base: base.slice(0, 10), steps: [], ok: false, summary: '仓库里有没提交的改动, 没有合并。先提交或收起来再合。', error: 'dirty' };
  }
  const steps: MergeStep[] = [];
  let stopped = false;
  for (const it of items) {
    if (!tryGit(repo, ['rev-parse', '--verify', `${it.branch}^{commit}`]).ok) { steps.push({ ...it, state: 'missing', files: [], conflicts: [] }); continue; }
    const ch = branchChanges(repo, 'HEAD', it.branch);
    if (!ch.files.length) { steps.push({ ...it, state: 'empty', ...ch, conflicts: [] }); continue; }
    if (stopped) { steps.push({ ...it, state: 'skipped', ...ch, conflicts: [] }); continue; }
    const r = tryGit(repo, [...identity(repo), '-c', 'core.quotePath=false', 'merge', '--no-ff', '--no-edit', '-m', `Merge ${it.label ?? it.branch}`, it.branch]);
    if (r.ok) {
      steps.push({ ...it, state: 'merged', ...ch, conflicts: [], commit: git(repo, ['rev-parse', '--short', 'HEAD']).trim() });
    } else {
      const conflicts = tryGit(repo, ['-c', 'core.quotePath=false', 'diff', '--name-only', '--diff-filter=U']).out.split('\n').filter(Boolean);
      tryGit(repo, ['merge', '--abort']);
      steps.push({ ...it, state: 'conflict', ...ch, conflicts });
      stopped = true;
    }
  }
  const merged = steps.filter((s) => s.state === 'merged').length;
  const conflict = steps.find((s) => s.state === 'conflict');
  return {
    kind: 'director-merge', mode: 'merge', repo, base: base.slice(0, 10), steps, ok: !conflict && !steps.some((s) => s.state === 'missing'),
    summary: conflict
      ? `合了 ${merged} 个; ${conflict.label ?? conflict.branch} 冲突 (${conflict.conflicts.slice(0, 5).join(', ')}), 已撤回这一次合并, 后面的没合。`
      : `合了 ${merged} 个分支。`,
  };
}

type Args = { action?: 'predict' | 'merge'; branches?: Array<string | MergeItem> };

export function createMergeTool(getCwd: () => string): Tool {
  return {
    name: MERGE_TOOL_NAME,
    description:
      'Director: merge the agents\' worktree branches back into the user\'s repo in dependency order. '
      + 'action="predict" simulates the merges (git merge-tree, the working tree is untouched) and lists conflicting files; '
      + 'action="merge" merges them one by one with --no-ff and stops at the first conflict (that merge is aborted, earlier ones stay). '
      + 'Branches are the ones reported when each agent finished (worktree branch). Predict first; on conflict send it back to the author instead of resolving it yourself.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['predict', 'merge'] },
        branches: {
          type: 'array', description: 'In merge order (dependencies first).',
          items: { anyOf: [{ type: 'string' }, { type: 'object', properties: { branch: { type: 'string' }, label: { type: 'string' } }, required: ['branch'] }] },
        },
      },
      required: ['branches'],
      additionalProperties: false,
    },
    group: 'agent',
    isReadOnly: false,
    parallelSafety: 'unsafe',
    resultType: 'contextual',
    timeoutMs: 120_000,
    permission: {
      category: ToolCategory.SYSTEM,
      defaultPermission: ToolPermission.ASK,
      permissionReason: '把各 Agent 的分支合进你的仓库 (predict 只模拟, 不改文件)',
      allowInAskMode: false,
    },
    function: (args: Args) => {
      const items = (Array.isArray(args?.branches) ? args.branches : [])
        .map((b) => (typeof b === 'string' ? { branch: b } : b))
        .filter((b): b is MergeItem => !!b && typeof b.branch === 'string' && /^[\w./-]+$/.test(b.branch));
      if (!items.length) return 'branches 不能为空 (分支名只能是字母数字和 ./_-)。';
      try {
        const repo = git(getCwd(), ['rev-parse', '--show-toplevel']).trim();
        return JSON.stringify(args.action === 'merge' ? runMerge(repo, items) : predictMerge(repo, items));
      } catch (err: any) {
        return `没合成: ${String(err?.message ?? err).split('\n')[0]}`;
      }
    },
  };
}
