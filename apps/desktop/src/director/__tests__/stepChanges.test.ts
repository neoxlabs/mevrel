import { describe, it, expect, beforeEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { listStepChanges, revertStepFile } from '../stepChanges.js';

const g = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

let repo: string;
let wt: string;

beforeEach(() => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nx-step-'));
  repo = path.join(root, 'repo');
  fs.mkdirSync(repo);
  g(repo, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n');
  fs.writeFileSync(path.join(repo, 'b.txt'), 'b\n');
  fs.writeFileSync(path.join(repo, 'gone.txt'), 'x\n');
  g(repo, 'add', '-A');
  g(repo, 'commit', '-qm', 'init');
  wt = path.join(root, '.neox-tree-codex-1');
  g(repo, 'worktree', 'add', '-q', '-b', 'neox/agent/ext-codex-1', wt);
  /* 成员干的活: 改 a (提交了), 新建 c (提交了), 删 gone (提交了), 改 b (没提交), 新建 d (没跟踪) */
  fs.writeFileSync(path.join(wt, 'a.txt'), 'a\nA2\nA3\n');
  fs.writeFileSync(path.join(wt, 'c.txt'), 'c1\nc2\n');
  fs.rmSync(path.join(wt, 'gone.txt'));
  g(wt, 'add', '-A');
  g(wt, 'commit', '-qm', 'work');
  fs.writeFileSync(path.join(wt, 'b.txt'), 'B\n');
  fs.writeFileSync(path.join(wt, 'd.txt'), 'd\n');
  /* 主仓库之后又往前走了一步, 起点仍是分叉点 */
  fs.writeFileSync(path.join(repo, 'main-only.txt'), 'm\n');
  g(repo, 'add', '-A');
  g(repo, 'commit', '-qm', 'main moves');
});

describe('每步改动按文件列出、逐个退回 (E-05)', () => {
  it('列出已提交 + 没提交 + 没跟踪的, 带行数和状态', () => {
    const r = listStepChanges(wt);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.branch).toBe('neox/agent/ext-codex-1');
    const by = Object.fromEntries(r.files.map((f) => [f.file, f]));
    expect(Object.keys(by).sort()).toEqual(['a.txt', 'b.txt', 'c.txt', 'd.txt', 'gone.txt']);
    expect(by['a.txt']).toMatchObject({ added: 2, removed: 0, status: 'modified' });
    expect(by['c.txt']).toMatchObject({ added: 2, status: 'added' });
    expect(by['gone.txt']).toMatchObject({ removed: 1, status: 'deleted' });
    expect(by['d.txt']).toMatchObject({ added: 1, status: 'added' });
    expect(by['main-only.txt']).toBeUndefined();
  });

  it('退回一个改过的文件: 只动它, 分支上补一个提交', () => {
    const r = revertStepFile(wt, 'a.txt');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.files.map((f) => f.file)).not.toContain('a.txt');
    expect(r.files.map((f) => f.file)).toContain('c.txt');
    expect(fs.readFileSync(path.join(wt, 'a.txt'), 'utf8')).toBe('a\n');
    expect(g(wt, 'log', '-1', '--format=%s').trim()).toBe('neox: 退回 a.txt');
  });

  it('退回新建的文件 = 删掉; 退回删掉的文件 = 恢复; 没提交的改动也能退', () => {
    for (const f of ['c.txt', 'gone.txt', 'b.txt', 'd.txt']) expect(revertStepFile(wt, f).ok).toBe(true);
    expect(fs.existsSync(path.join(wt, 'c.txt'))).toBe(false);
    expect(fs.existsSync(path.join(wt, 'd.txt'))).toBe(false);
    expect(fs.readFileSync(path.join(wt, 'gone.txt'), 'utf8')).toBe('x\n');
    expect(fs.readFileSync(path.join(wt, 'b.txt'), 'utf8')).toBe('b\n');
    const r = listStepChanges(wt);
    expect(r.ok && r.files.map((f) => f.file)).toEqual(['a.txt']);
  });

  it('不在改动里的文件 / 路径穿越 / 用户自己的分支一律拒绝', () => {
    expect(revertStepFile(wt, 'main-only.txt')).toMatchObject({ ok: false });
    expect(revertStepFile(wt, '../repo/a.txt')).toMatchObject({ ok: false });
    expect(listStepChanges(repo)).toMatchObject({ ok: false });
    const other = path.join(path.dirname(repo), 'mine');
    g(repo, 'worktree', 'add', '-q', '-b', 'feature/mine', other);
    expect(listStepChanges(other)).toMatchObject({ ok: false, error: expect.stringContaining('不是 Mevrel') });
    expect(listStepChanges('relative/path')).toMatchObject({ ok: false });
  });
});
