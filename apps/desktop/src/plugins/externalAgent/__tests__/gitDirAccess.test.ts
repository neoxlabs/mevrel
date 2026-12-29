import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { withAgyWorkspaceWrites, withGitDirAccess } from '../runner.js';

describe('agy 工作区档在隔离副本里放行写文件', () => {
  const base = ['--mode', 'auto', '--sandbox', '-p', 'TASK'];
  it('工作区档: --settings 放行 write_file(<副本>/**), 插在 -p 之前', () => {
    const out = withAgyWorkspaceWrites('antigravity', base, 'TASK', '/tmp/wt/');
    expect(out.slice(0, 3)).toEqual(['--mode', 'auto', '--sandbox']);
    expect(out[3]).toBe('--settings');
    expect(JSON.parse(out[4])).toEqual({ permissions: { allow: ['write_file(/tmp/wt/**)'] } });
    expect(out.slice(5)).toEqual(['-p', 'TASK']);
  });
  it('plan 档 / 全自动 / 已有 --settings / 别家: 不加', () => {
    expect(withAgyWorkspaceWrites('antigravity', ['--mode', 'plan', '-p', 'T'], 'T', '/w')).toEqual(['--mode', 'plan', '-p', 'T']);
    expect(withAgyWorkspaceWrites('antigravity', ['--dangerously-skip-permissions', '-p', 'T'], 'T', '/w')).toEqual(['--dangerously-skip-permissions', '-p', 'T']);
    expect(withAgyWorkspaceWrites('antigravity', ['--mode', 'auto', '--settings', '{}', '-p', 'T'], 'T', '/w')).toHaveLength(6);
    expect(withAgyWorkspaceWrites('codex', base, 'TASK', '/w')).toBe(base);
  });
});

describe('隔离副本里把主仓库 git 目录加进可访问范围', () => {
  const fake = () => '/repo/.git';
  it('agy: 插在 -p 之前', () => {
    expect(withGitDirAccess('antigravity', ['--mode', 'auto', '--sandbox', '-p', 'TASK', '--output-format', 'stream-json'], 'TASK', '/tmp/wt', fake))
      .toEqual(['--mode', 'auto', '--sandbox', '--add-dir', '/repo/.git', '-p', 'TASK', '--output-format', 'stream-json']);
  });
  it('Codex: 插在任务书之前 (exec 之后)', () => {
    expect(withGitDirAccess('codex', ['exec', '--json', '--sandbox', 'workspace-write', 'TASK'], 'TASK', '/tmp/wt', fake))
      .toEqual(['exec', '--json', '--sandbox', 'workspace-write', '--add-dir', '/repo/.git', 'TASK']);
  });
  it('不认 --add-dir 的家 / 拿不到 git 目录 / .git 就在副本里: 原样', () => {
    const a = ['run', 'TASK'];
    expect(withGitDirAccess('opencode', a, 'TASK', '/tmp/wt', fake)).toBe(a);
    expect(withGitDirAccess('codex', a, 'TASK', '/tmp/wt', () => null)).toBe(a);
    expect(withGitDirAccess('codex', a, 'TASK', '/tmp/wt', () => '/tmp/wt/.git')).toBe(a);
  });
  it('真 git worktree: 拿到的是主仓库的 .git', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nx-gitdir-'));
    const repo = path.join(root, 'repo');
    fs.mkdirSync(repo);
    const g = (cwd: string, ...a: string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { stdio: 'ignore' });
    g(repo, 'init', '-q'); fs.writeFileSync(path.join(repo, 'a'), 'a'); g(repo, 'add', '-A'); g(repo, 'commit', '-qm', 'i');
    const wt = path.join(root, 'wt');
    g(repo, 'worktree', 'add', '-q', '-b', 'b', wt);
    const out = withGitDirAccess('codex', ['exec', 'TASK'], 'TASK', wt);
    expect(out[1]).toBe('--add-dir');
    expect(fs.realpathSync(out[2])).toBe(fs.realpathSync(path.join(repo, '.git')));
  });
});
