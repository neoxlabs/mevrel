import { describe, it, expect, beforeEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { predictMerge, runMerge } from '../mergeEngine.js';

const g = (cwd: string, ...a: string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
let repo = '';

function branch(name: string, file: string, content: string) {
  g(repo, 'checkout', '-q', '-b', name, 'main');
  fs.writeFileSync(path.join(repo, file), content);
  g(repo, 'add', '-A'); g(repo, 'commit', '-q', '-m', name);
  g(repo, 'checkout', '-q', 'main');
}

beforeEach(() => {
  repo = fs.mkdtempSync(path.join(os.tmpdir(), 'nx-merge-'));
  g(repo, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'one\n');
  g(repo, 'add', '-A'); g(repo, 'commit', '-q', '-m', 'init');
});

describe('mergeEngine', () => {
  it('预测: 不同文件都干净, 工作区和 HEAD 不动', () => {
    branch('ext-codex', 'b.txt', 'b\n');
    branch('ext-agy', 'c.txt', 'c\n');
    const head = g(repo, 'rev-parse', 'HEAD');
    const p = predictMerge(repo, [{ branch: 'ext-codex' }, { branch: 'ext-agy' }]);
    expect(p.ok).toBe(true);
    expect(p.steps.map((s) => s.state)).toEqual(['clean', 'clean']);
    expect(g(repo, 'rev-parse', 'HEAD')).toBe(head);
    expect(fs.existsSync(path.join(repo, 'b.txt'))).toBe(false);
  });

  it('预测: 两家改同一行 → 第二个冲突, 后面的跳过', () => {
    branch('x1', 'a.txt', 'codex\n');
    branch('x2', 'a.txt', 'agy\n');
    branch('x3', 'd.txt', 'd\n');
    const p = predictMerge(repo, [{ branch: 'x1' }, { branch: 'x2', label: 'Antigravity' }, { branch: 'x3' }]);
    expect(p.steps.map((s) => s.state)).toEqual(['clean', 'conflict', 'skipped']);
    expect(p.steps[1].conflicts).toEqual(['a.txt']);
    expect(p.summary).toContain('Antigravity');
  });

  it('合并: 按顺序 --no-ff; 冲突就撤回这一次, 前面的保留', () => {
    branch('x1', 'b.txt', 'b\n');
    branch('x2', 'a.txt', 'codex\n');
    branch('x3', 'a.txt', 'agy\n');
    const r = runMerge(repo, [{ branch: 'x1' }, { branch: 'x2' }, { branch: 'x3' }]);
    expect(r.steps.map((s) => s.state)).toEqual(['merged', 'merged', 'conflict']);
    expect(fs.readFileSync(path.join(repo, 'a.txt'), 'utf8')).toBe('codex\n');
    expect(g(repo, 'status', '--porcelain').trim()).toBe('');
    expect(r.ok).toBe(false);
  });

  it('仓库不干净不合; 不存在 / 没改动的分支如实标出', () => {
    fs.writeFileSync(path.join(repo, 'a.txt'), 'dirty\n');
    expect(runMerge(repo, [{ branch: 'nope' }]).error).toBe('dirty');
    g(repo, 'checkout', '--', 'a.txt');
    g(repo, 'branch', 'same');
    expect(predictMerge(repo, [{ branch: 'nope' }, { branch: 'same' }]).steps.map((s) => s.state)).toEqual(['missing', 'empty']);
  });

  it('每一步带增删行数、提交数和最新提交标题 (合并卡画改动量用)', () => {
    branch('ext-codex', 'b.txt', 'b1\nb2\nb3\n');
    g(repo, 'checkout', '-q', 'ext-codex');
    fs.writeFileSync(path.join(repo, 'a.txt'), 'uno\n');
    g(repo, 'commit', '-qam', '改写 a');
    g(repo, 'checkout', '-q', 'main');
    const [s] = predictMerge(repo, [{ branch: 'ext-codex' }]).steps;
    expect(s.stats?.sort()).toEqual([['a.txt', 1, 1], ['b.txt', 3, 0]]);
    expect(s.commits).toBe(2);
    expect(s.subject).toBe('改写 a');
    expect(s.files.sort()).toEqual(['a.txt', 'b.txt']);
  });
});
