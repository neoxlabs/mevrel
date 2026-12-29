import { describe, it, expect, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  readWorktreeIncludePatterns,
  createManagedWorktree,
  listRepoWorktrees,
  applyWorktreeChangesToMain,
  removeManagedWorktree,
} from '../../../runtime/agent/worktreeManager.js';
import {
  isProjectTrusted,
  trustProject,
  untrustProject,
  listTrustedProjects,
  resolveDefaultSandboxForProject,
} from '../../../runtime/trust/projectTrust.js';
import { createGithubPrTool, buildCodeReviewPrompt } from '../githubPrTool.js';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'neox-codex-parity-'));

afterAll(() => {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

describe('WorktreeManager (.worktreeinclude + lifecycle + apply)', () => {
  it('creates isolated worktree, copies .worktreeinclude gitignored files, applies changes back, and removes cleanly', () => {
    const repo = path.join(tmpRoot, 'demo-repo');
    fs.mkdirSync(repo, { recursive: true });
    execFileSync('git', ['init', '-b', 'main'], { cwd: repo });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repo });
    execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: repo });

    fs.writeFileSync(path.join(repo, '.gitignore'), '.env.local\n');
    fs.writeFileSync(path.join(repo, '.worktreeinclude'), '# local secrets\n.env.local\n');
    fs.writeFileSync(path.join(repo, '.env.local'), 'API_SECRET=hello-worktree\n');
    fs.writeFileSync(path.join(repo, 'app.ts'), 'export const v = 1;\n');
    execFileSync('git', ['add', '.gitignore', '.worktreeinclude', 'app.ts'], { cwd: repo });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repo });

    expect(readWorktreeIncludePatterns(repo)).toEqual(['.env.local']);

    const wt = createManagedWorktree({ repoPath: repo, name: 'feat-test', runSetupScript: false });
    try {
      expect(wt.copiedIncludes).toEqual(['.env.local']);
      expect(fs.readFileSync(path.join(wt.worktreePath, '.env.local'), 'utf8')).toBe('API_SECRET=hello-worktree\n');

      const list = listRepoWorktrees(repo);
      expect(list.some((item) => item.branch === wt.branch && !item.isMain)).toBe(true);

      // Edit inside worktree and apply back to main working tree
      fs.writeFileSync(path.join(wt.worktreePath, 'app.ts'), 'export const v = 2;\n');
      const applied = applyWorktreeChangesToMain(wt.gitRoot, wt.worktreePath);
      expect(applied.applied).toBe(true);
      expect(fs.readFileSync(path.join(repo, 'app.ts'), 'utf8')).toBe('export const v = 2;\n');
    } finally {
      removeManagedWorktree(wt.gitRoot, wt.worktreePath, { force: true, deleteBranch: wt.branch });
    }
  });
});

describe('Project Trust Gate', () => {
  it('defaults untrusted dirs to read-only and persists trust / untrust across reads', () => {
    const storeFile = path.join(tmpRoot, 'trusted-projects.json');
    const repo = path.join(tmpRoot, 'untrusted-repo');
    const sub = path.join(repo, 'packages', 'app');
    fs.mkdirSync(sub, { recursive: true });

    expect(isProjectTrusted(repo, storeFile)).toBe(false);
    expect(resolveDefaultSandboxForProject(repo, undefined, storeFile)).toEqual({ mode: 'read-only', trusted: false });

    trustProject(repo, 'my repo', storeFile);
    expect(isProjectTrusted(repo, storeFile)).toBe(true);
    // Child directory inherits parent trust
    expect(isProjectTrusted(sub, storeFile)).toBe(true);
    expect(resolveDefaultSandboxForProject(sub, undefined, storeFile)).toEqual({ mode: 'workspace-write', trusted: true });
    expect(listTrustedProjects(storeFile)).toHaveLength(1);

    expect(untrustProject(repo, storeFile)).toBe(true);
    expect(isProjectTrusted(repo, storeFile)).toBe(false);
  });
});

describe('GitHub PR Tool & Code Review Prompt', () => {
  it('routes status/comments/checks/failed_logs cleanly via gh CLI', async () => {
    const calls: string[][] = [];
    const tool = createGithubPrTool({
      resolveWorkspacePath: () => tmpRoot,
      getGitRepoRoot: async () => ({ repoRoot: tmpRoot }),
      runCommand: async (cmd, args) => {
        calls.push([cmd, ...args]);
        if (args[0] === '--version') return { exitCode: 0, stdout: 'gh version 2.65.0', stderr: '' };
        if (args[0] === 'pr' && args[1] === 'checks') return { exitCode: 8, stdout: 'build\tfail\t12s', stderr: '' };
        if (args[0] === 'run' && args[1] === 'list') return { exitCode: 0, stdout: '[{"databaseId":98765}]', stderr: '' };
        if (args[0] === 'run' && args[1] === 'view') return { exitCode: 0, stdout: 'FAIL src/a.test.ts', stderr: '' };
        return { exitCode: 0, stdout: 'ok', stderr: '' };
      },
    });

    const checksRes = JSON.parse(String(await tool.function({ action: 'checks' }, {} as any)));
    expect(checksRes.status).toBe('success');
    expect(checksRes.summary).toContain('failures');

    const logsRes = JSON.parse(String(await tool.function({ action: 'failed_logs' }, {} as any)));
    expect(logsRes.status).toBe('success');
    expect(logsRes.content).toContain('FAIL src/a.test.ts');
    expect(calls.some((c) => c.includes('98765') && c.includes('--log-failed'))).toBe(true);
  });

  it('builds structured review prompts for uncommitted, base branch, and commit scopes', () => {
    expect(buildCodeReviewPrompt({ scope: 'uncommitted' })).toContain('git diff');
    expect(buildCodeReviewPrompt({ scope: 'base', baseBranch: 'develop' })).toContain('develop...HEAD');
    expect(buildCodeReviewPrompt({ scope: 'commit', commit: 'abc1234', focus: 'memory safety' })).toContain('git show abc1234');
  });
});
