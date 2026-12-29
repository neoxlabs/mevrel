import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { cleanupWorktree, createWorktree, removeWorktree } from '../worktreeIsolation.js';

let repo: string;
const git = (args: string[], cwd: string) => execFileSync('git', args, { cwd, encoding: 'utf-8' });

beforeEach(() => {
  repo = fs.mkdtempSync(path.join(os.tmpdir(), 'neox-wt-files-'));
  git(['init', '-q'], repo);
  git(['config', 'user.email', 'test@neox.local'], repo);
  git(['config', 'user.name', 'neox-test'], repo);
  git(['config', 'commit.gpgsign', 'false'], repo);
  fs.writeFileSync(path.join(repo, 'math.js'), 'export const add = (a, b) => a + b;\n');
  git(['add', '.'], repo);
  git(['commit', '-qm', 'init'], repo);
});

afterEach(() => {
  fs.rmSync(repo, { recursive: true, force: true });
});

describe('cleanupWorktree changedFiles', () => {
  it('a modified tracked file keeps its full name', () => {
    const info = createWorktree(repo, 'ext-test');
    expect(info).not.toBeNull();
    try {
      fs.appendFileSync(path.join(info!.path, 'math.js'), 'export const pow = (a, b) => a ** b;\n');
      fs.writeFileSync(path.join(info!.path, 'notes.md'), 'new\n');
      const result = cleanupWorktree(info!, repo);
      expect(result.hasChanges).toBe(true);
      expect(result.changedFiles.sort()).toEqual(['math.js', 'notes.md']);
    } finally {
      removeWorktree(info!, repo);
    }
  });

  it('work the agent committed itself is kept, not force-deleted', () => {
    const info = createWorktree(repo, 'ext-test');
    expect(info).not.toBeNull();
    try {
      fs.writeFileSync(path.join(info!.path, 'feature.ts'), 'export const x = 1;\n');
      git(['add', '.'], info!.path);
      git(['commit', '-qm', 'agent commit'], info!.path);
      const result = cleanupWorktree(info!, repo);
      expect(result.hasChanges).toBe(true);
      expect(result.changedFiles).toEqual(['feature.ts']);
      expect(fs.existsSync(info!.path)).toBe(true);
      expect(git(['branch', '--list', info!.branch], repo).trim()).not.toBe('');
    } finally {
      removeWorktree(info!, repo);
    }
  });

  it('non-ASCII / spaced / renamed file names come back as plain paths', () => {
    const info = createWorktree(repo, 'ext-test');
    expect(info).not.toBeNull();
    try {
      fs.writeFileSync(path.join(info!.path, '中文 文件.md'), '内容\n');
      git(['mv', 'math.js', 'calc.js'], info!.path);
      const result = cleanupWorktree(info!, repo);
      expect(result.changedFiles.sort()).toEqual(['calc.js', '中文 文件.md'].sort());
      expect(result.commitError).toBeUndefined();
    } finally {
      removeWorktree(info!, repo);
    }
  });

  it('an untouched worktree is still removed', () => {
    const info = createWorktree(repo, 'ext-test');
    const result = cleanupWorktree(info!, repo);
    expect(result.hasChanges).toBe(false);
    expect(fs.existsSync(info!.path)).toBe(false);
  });
});
