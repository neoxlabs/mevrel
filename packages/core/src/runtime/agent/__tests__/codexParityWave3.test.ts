import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  createApplyPatchTool,
  createManagedWorktree,
  syncWorktreeFromBase,
  diffWorktreeAgainstBase,
  removeManagedWorktree,
  listRepoWorktrees,
  trustProject,
  untrustProject,
  isProjectTrusted,
  resolveDefaultSandboxForProject,
  scrubSensitiveEnvForSandbox,
} from '../../../sdk/index.js';
import {
  createDefaultGuardianReviewer,
  getGuardianAuditLog,
  clearGuardianAuditLog,
} from '@mevrel/kernel';
import { createGithubPrTool } from '../../../tools/git/githubPrTool.js';

function tmpDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe('Wave 3: Codex Parity Engine (apply_patch, Worktree, Trust, Guardian, Env Scrub, GitHub PR)', () => {
  it('CX-047: apply_patch atomically creates, updates, and deletes files using Codex patch format', async () => {
    const dir = tmpDir('neox-patch-');
    fs.writeFileSync(path.join(dir, 'hello.txt'), 'line1\nline2\nline3\n', 'utf8');
    fs.writeFileSync(path.join(dir, 'old.txt'), 'bye\n', 'utf8');

    const tool = createApplyPatchTool({
      resolveWorkspacePath: (p) => path.resolve(dir, p || '.'),
      formatDisplayPath: (abs) => path.relative(dir, abs),
    });

    const patch = [
      '*** Begin Patch',
      '*** Update File: hello.txt',
      '@@',
      ' line1',
      '-line2',
      '+line2-updated',
      ' line3',
      '*** Add File: created.txt',
      '+brand new line',
      '*** Delete File: old.txt',
      '*** End Patch',
    ].join('\n');

    const dry = JSON.parse(await tool.function({ patch, dry_run: true } as any));
    expect(dry.status).toBe('success');
    expect(fs.existsSync(path.join(dir, 'created.txt'))).toBe(false);

    const res = JSON.parse(await tool.function({ patch } as any));
    expect(res.status).toBe('success');
    expect(fs.readFileSync(path.join(dir, 'hello.txt'), 'utf8')).toContain('line2-updated');
    expect(fs.readFileSync(path.join(dir, 'created.txt'), 'utf8')).toContain('brand new line');
    expect(fs.existsSync(path.join(dir, 'old.txt'))).toBe(false);

    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('CX-001 ~ CX-007: worktree create, diffWorktreeAgainstBase, syncWorktreeFromBase, and remove', () => {
    const repo = tmpDir('neox-wt-repo-');
    execFileSync('git', ['init', '-b', 'main'], { cwd: repo });
    execFileSync('git', ['config', 'user.email', 'test@mevrel.dev'], { cwd: repo });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repo });
    fs.writeFileSync(path.join(repo, 'README.md'), 'init\n', 'utf8');
    fs.writeFileSync(path.join(repo, '.env.local'), 'SECRET=1\n', 'utf8');
    fs.writeFileSync(path.join(repo, '.worktreeinclude'), '.env.local\n', 'utf8');
    execFileSync('git', ['add', 'README.md', '.worktreeinclude'], { cwd: repo });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repo });

    const created = createManagedWorktree({ repoPath: repo, name: 'feature-wave3' });
    expect(created.copiedIncludes).toContain('.env.local');
    expect(fs.existsSync(path.join(created.worktreePath, '.env.local'))).toBe(true);
    expect(listRepoWorktrees(repo).length).toBeGreaterThanOrEqual(2);

    fs.writeFileSync(path.join(created.worktreePath, 'feature.ts'), 'export const x = 1;\n', 'utf8');
    execFileSync('git', ['add', 'feature.ts'], { cwd: created.worktreePath });
    execFileSync('git', ['commit', '-m', 'feat'], { cwd: created.worktreePath });

    // Committed file must appear in vs Base diff!
    const diff = diffWorktreeAgainstBase(created.worktreePath, 'main');
    expect(diff.files.some((f) => f.path === 'feature.ts')).toBe(true);

    const sync = syncWorktreeFromBase(created.worktreePath, 'main');
    expect(sync.ok).toBe(true);

    removeManagedWorktree(repo, created.worktreePath, { force: true, deleteBranch: created.branch });
    fs.rmSync(repo, { recursive: true, force: true });
  });

  it('CX-025: projectTrust enforces read-only default for untrusted repos and workspace-write once trusted', () => {
    const dir = tmpDir('neox-trust-');
    const storeFile = path.join(dir, 'trusted.json');
    const proj = path.join(dir, 'repoA');
    fs.mkdirSync(proj, { recursive: true });

    expect(isProjectTrusted(proj, storeFile)).toBe(false);
    expect(resolveDefaultSandboxForProject(proj, undefined, storeFile)).toEqual({
      mode: 'read-only',
      trusted: false,
    });

    trustProject(proj, 'unit test', storeFile);
    expect(isProjectTrusted(proj, storeFile)).toBe(true);
    expect(resolveDefaultSandboxForProject(proj, undefined, storeFile)).toEqual({
      mode: 'workspace-write',
      trusted: true,
    });

    untrustProject(proj, storeFile);
    expect(isProjectTrusted(proj, storeFile)).toBe(false);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('CX-036: scrubSensitiveEnvForSandbox strips API keys unless allowlisted', () => {
    const scrubbed = scrubSensitiveEnvForSandbox({
      PATH: '/usr/bin',
      OPENAI_API_KEY: 'sk-secret',
      ANTHROPIC_API_KEY: 'sk-ant-secret',
      DEEPSEEK_API_KEY: 'sk-ds-secret',
      GITHUB_TOKEN: 'ghp_secret',
      NEOX_SANDBOX_PASSTHROUGH_ENV: 'GITHUB_TOKEN',
    });
    expect(scrubbed.PATH).toBe('/usr/bin');
    expect(scrubbed.OPENAI_API_KEY).toBeUndefined();
    expect(scrubbed.ANTHROPIC_API_KEY).toBeUndefined();
    expect(scrubbed.DEEPSEEK_API_KEY).toBeUndefined();
    expect(scrubbed.GITHUB_TOKEN).toBe('ghp_secret');
  });

  it('CX-029 / CX-030: Guardian LLM judge delegates non-critical escalations and records audit log', async () => {
    clearGuardianAuditLog();
    const reviewer = createDefaultGuardianReviewer({
      llmJudge: async () => ({
        verdict: 'allow',
        confidence: 0.92,
        reason: 'Safe read-only script',
        rule: 'guardian:llm-allow',
        reviewer: 'llm',
      }),
    });
    const dec = await reviewer({
      id: 'req-1',
      toolName: 'execute_shell',
      args: { command: 'node scripts/custom-inspect.mjs' },
      reason: 'shell execution',
    } as any);
    expect(dec.verdict).toBe('allow');
    expect(dec.reviewer).toBe('llm');
    expect(getGuardianAuditLog().length).toBeGreaterThanOrEqual(1);
    clearGuardianAuditLog();
  });

  it('CX-055: github_pr supports comment, review, merge, and diff write actions', async () => {
    const calls: string[][] = [];
    const prTool = createGithubPrTool({
      resolveWorkspacePath: () => '/tmp/repo',
      getGitRepoRoot: async () => ({ repoRoot: '/tmp/repo' }),
      runCommand: async (cmd, args) => {
        calls.push([cmd, ...args]);
        return { exitCode: 0, stdout: 'ok', stderr: '' };
      },
    });
    const rComment = JSON.parse(await prTool.function({ action: 'comment', pr: '42', body: 'LGTM' } as any));
    const rReview = JSON.parse(await prTool.function({ action: 'review', pr: '42', event: 'approve', body: 'Ship it' } as any));
    const rMerge = JSON.parse(await prTool.function({ action: 'merge', pr: '42', method: 'squash', delete_branch: true } as any));
    expect(rComment.status).toBe('success');
    expect(rReview.status).toBe('success');
    expect(rMerge.status).toBe('success');
    expect(calls.some((c) => c.join(' ').includes('pr comment 42 --body LGTM'))).toBe(true);
    expect(calls.some((c) => c.join(' ').includes('pr review 42 --approve'))).toBe(true);
    expect(calls.some((c) => c.join(' ').includes('pr merge 42 --squash --delete-branch'))).toBe(true);
  });
});
