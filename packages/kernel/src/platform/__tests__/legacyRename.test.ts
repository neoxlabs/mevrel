/**
 * 改名 Mevrel 的目录搬家 (legacyRename.ts): 真建临时目录跑 rename + 软链。
 */
import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, lstatSync, existsSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { renameWithLink, legacyRenamePairs } from '../legacyRename.js';

import { mevrelDataPath, mevrelWorkspacePath } from '../neoxHome.js';
import { DISTRIBUTION } from '../distribution.js';
const dirs: string[] = [];
it('prefers new files and keeps existing legacy databases together with their WAL', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mevrel-db-'));
  dirs.push(dir);
  for (const suffix of ['.db', '-cli.db', '-artifacts'] as const) {
    const current = join(dir, 'mevrel' + suffix);
    const old = join(dir, 'neox' + suffix);
    expect(mevrelDataPath(dir, suffix)).toBe(current);
    writeFileSync(old, 'old');
    writeFileSync(old + '-wal', 'pending');
    expect(mevrelDataPath(dir, suffix)).toBe(old);
    writeFileSync(current, 'new');
    expect(mevrelDataPath(dir, suffix)).toBe(current);
    expect(readFileSync(old + '-wal', 'utf8')).toBe('pending');
  }
});
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const sandbox = () => { const d = mkdtempSync(join(tmpdir(), 'mv-rename-')); dirs.push(d); return d; };

describe('legacyRename', () => {
  it('selects each workspace entry independently without splitting a knowledge store', () => {
    const d = sandbox();
    mkdirSync(join(d, '.neox', 'knowledge'), { recursive: true });
    mkdirSync(join(d, '.mevrel'));
    expect(mevrelWorkspacePath(d, 'knowledge', '_meta', 'fts.db')).toBe(join(d, '.neox', 'knowledge', '_meta', 'fts.db'));
    expect(mevrelWorkspacePath(d, 'settings.json')).toBe(join(d, '.mevrel', 'settings.json'));
    writeFileSync(join(d, '.neox', 'settings.json'), '{}');
    expect(mevrelWorkspacePath(d, 'settings.json')).toBe(join(d, '.neox', 'settings.json'));
    writeFileSync(join(d, '.mevrel', 'settings.json'), '{}');
    expect(mevrelWorkspacePath(d, 'settings.json')).toBe(join(d, '.mevrel', 'settings.json'));
  });
  it('never displaces a populated CLI database or user files', () => {
    const d = sandbox();
    const from = join(d, 'old');
    const to = join(d, 'new');
    mkdirSync(from); mkdirSync(to);
    for (const name of ['mevrel-cli.db', 'neox-cli.db', 'work.txt']) {
      writeFileSync(join(to, name), 'keep');
      expect(renameWithLink({ from, to })).toBe('skip-target-exists');
      expect(readFileSync(join(to, name), 'utf8')).toBe('keep');
      rmSync(join(to, name));
    }
  });
  it('先 Mentonte 后 Neox 的目录对: 家目录 / 成品根 / appData, 新名字取自发行版', () => {
    const pairs = legacyRenamePairs('/h', '/a', 'darwin');
    if (DISTRIBUTION.id === 'mevrel-open') {
      expect(pairs).toEqual([
        { from: '/h/.neox-open', to: '/h/.mevrel-open' },
        { from: '/h/OpenNeox', to: '/h/Mevrel Open' },
        { from: '/a/OpenNeox', to: '/a/Mevrel Open' },
      ]);
      expect(legacyRenamePairs('/h', '/a', 'linux')[2]).toEqual({ from: '/a/openneox', to: '/a/mevrel open' });
      return;
    }
    expect(pairs).toEqual([
      { from: '/h/.mentonte', to: '/h/.mevrel' },
      { from: '/h/Mentonte', to: '/h/Mevrel' },
      { from: '/a/Mentonte', to: '/a/Mevrel' },
      { from: '/h/.neox', to: '/h/.mevrel' },
      { from: '/h/Neox', to: '/h/Mevrel' },
      { from: '/a/Neox', to: '/a/Mevrel' },
    ]);
    expect(legacyRenamePairs('/h', '/a', 'linux')[2]).toEqual({ from: '/a/mentonte', to: '/a/mevrel' });
    expect(legacyRenamePairs('/h', '/a', 'linux')[5]).toEqual({ from: '/a/neox', to: '/a/mevrel' });
  });

  it('旧目录在、新目录不在: 整体搬过去, 旧位置变成指向新目录的软链, 文件经两条路径都读得到', () => {
    const d = sandbox();
    mkdirSync(join(d, '.mentonte', 'sessions'), { recursive: true });
    writeFileSync(join(d, '.mentonte', 'config.json'), '{"a":1}');
    const r = renameWithLink({ from: join(d, '.mentonte'), to: join(d, '.mevrel') });
    expect(r).toBe('moved');
    expect(readFileSync(join(d, '.mevrel', 'config.json'), 'utf8')).toBe('{"a":1}');
    expect(lstatSync(join(d, '.mentonte')).isSymbolicLink()).toBe(true);
    expect(readFileSync(join(d, '.mentonte', 'config.json'), 'utf8')).toBe('{"a":1}');
    /* 再跑一次: 旧位置已是软链, 什么都不做 */
    expect(renameWithLink({ from: join(d, '.mentonte'), to: join(d, '.mevrel') })).toBe('skip-no-source');
  });

  it('新目录已经存在: 不合并、不覆盖, 两边原样', () => {
    const d = sandbox();
    mkdirSync(join(d, '.mentonte')); writeFileSync(join(d, '.mentonte', 'old.txt'), 'old');
    mkdirSync(join(d, '.mevrel')); writeFileSync(join(d, '.mevrel', 'config.json'), '{}');
    expect(renameWithLink({ from: join(d, '.mentonte'), to: join(d, '.mevrel') })).toBe('skip-target-exists');
    expect(existsSync(join(d, '.mentonte', 'old.txt'))).toBe(true);
    expect(existsSync(join(d, '.mevrel', 'old.txt'))).toBe(false);
  });

  it('新目录里只有 logs/ (日志抢先建的): 挪到旁边, 照常搬', () => {
    const d = sandbox();
    mkdirSync(join(d, '.mentonte')); writeFileSync(join(d, '.mentonte', 'auth.enc'), 'x');
    mkdirSync(join(d, '.mevrel', 'logs'), { recursive: true }); writeFileSync(join(d, '.mevrel', 'logs', 'stall.log'), 'l');
    expect(renameWithLink({ from: join(d, '.mentonte'), to: join(d, '.mevrel') })).toBe('moved');
    expect(readFileSync(join(d, '.mevrel', 'auth.enc'), 'utf8')).toBe('x');
  });

  it('新目录里只有测试 / 命令行抢先写的杂物 (crash-report / 空 neox-cli.db): 挪开照常搬', () => {
    const d = sandbox();
    mkdirSync(join(d, '.mentonte')); writeFileSync(join(d, '.mentonte', 'auth.enc'), 'x');
    mkdirSync(join(d, '.mevrel', 'crash-report'), { recursive: true });
    writeFileSync(join(d, '.mevrel', 'neox-cli.db'), '');
    mkdirSync(join(d, '.mevrel', 'mobile-images'));
    expect(renameWithLink({ from: join(d, '.mentonte'), to: join(d, '.mevrel') })).toBe('moved');
    expect(readFileSync(join(d, '.mevrel', 'auth.enc'), 'utf8')).toBe('x');
  });

  it('新目录里已有登录态: 当真数据, 不动', () => {
    const d = sandbox();
    mkdirSync(join(d, '.mentonte')); writeFileSync(join(d, '.mentonte', 'auth.enc'), 'old');
    mkdirSync(join(d, '.mevrel')); writeFileSync(join(d, '.mevrel', 'auth.enc'), 'new');
    expect(renameWithLink({ from: join(d, '.mentonte'), to: join(d, '.mevrel') })).toBe('skip-target-exists');
  });

  it('没有旧目录 / 旧位置本来就是软链: 跳过', () => {
    const d = sandbox();
    expect(renameWithLink({ from: join(d, '.mentonte'), to: join(d, '.mevrel') })).toBe('skip-no-source');
    mkdirSync(join(d, 'real'));
    symlinkSync(join(d, 'real'), join(d, '.mentonte'));
    expect(renameWithLink({ from: join(d, '.mentonte'), to: join(d, '.mevrel') })).toBe('skip-no-source');
    expect(existsSync(join(d, '.mevrel'))).toBe(false);
  });
});
