import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createWorktree, removeWorktree, worktreeBranchPrefix } from '../worktreeIsolation.js';

function repo(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'nx-wtp-'));
  const g = (...a: string[]) => execFileSync('git', ['-C', d, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { stdio: 'ignore' });
  g('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(d, 'a'), 'a');
  g('add', '-A'); g('commit', '-q', '-m', 'i');
  return d;
}

describe('worktree 分支前缀 (V-32)', () => {
  it('默认 neox/agent/; 仓库 git config 优先于环境变量; 不合法退回默认', () => {
    const d = repo();
    expect(worktreeBranchPrefix(d, {})).toBe('neox/agent/');
    expect(worktreeBranchPrefix(d, { NEOX_WORKTREE_BRANCH_PREFIX: 'ai' })).toBe('ai/');
    execFileSync('git', ['-C', d, 'config', 'neox.branchPrefix', 'feat/bot-'], { stdio: 'ignore' });
    expect(worktreeBranchPrefix(d, { NEOX_WORKTREE_BRANCH_PREFIX: 'ai' })).toBe('feat/bot-');
    execFileSync('git', ['-C', d, 'config', 'neox.branchPrefix', 'bad..name'], { stdio: 'ignore' });
    expect(worktreeBranchPrefix(d, {})).toBe('neox/agent/');
  });
  it('建出来的分支用这个前缀', () => {
    const d = repo();
    execFileSync('git', ['-C', d, 'config', 'neox.branchPrefix', 'team/agents'], { stdio: 'ignore' });
    const wt = createWorktree(d, 'ext-codex');
    expect(wt?.branch).toMatch(/^team\/agents\/ext-codex-[0-9a-f]{8}$/);
    if (wt) removeWorktree(wt, d);
  });
});
