import { describe, it, expect, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { NeoxDatabase } from '../database.js';
import { _resetMasterKeyCache } from '../dbCipher.js';
import { DISTRIBUTION } from '@mevrel/kernel/platform/distribution.js';


/* key 的唯一可控来源是 machine-id 文件 (无 env 覆盖) —— 换它的内容 = 换 key。
 * os.homedir() 在 POSIX 上读 $HOME, 所以隔离 HOME 就能隔离 machine-id。 */
let dir: string | null = null;
let prevHome: string | undefined;

afterEach(() => {
  if (prevHome === undefined) delete process.env.HOME; else process.env.HOME = prevHome;
  _resetMasterKeyCache();
  if (dir) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* noop */ } dir = null; }
});

function brokenFiles(d: string): string[] {
  return fs.readdirSync(d).filter((f) => f.includes('.broken.'));
}

function setMachineId(home: string, value: string): void {
  const p = path.join(home, 'Library', 'Application Support', DISTRIBUTION.appName);
  fs.mkdirSync(p, { recursive: true });
  fs.writeFileSync(path.join(p, 'machine-id'), value);
  _resetMasterKeyCache();
}

describe('加密库 key 不匹配', () => {
  it('拒绝启动, 且绝不把原库改名 .broken', () => {
    if (process.platform !== 'darwin') return; /* machine-id 路径按平台分叉, 只在 darwin 上构造 */
    prevHome = process.env.HOME;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neox-dbkey-'));
    process.env.HOME = dir;
    const dbDir = path.join(dir, 'db');
    fs.mkdirSync(dbDir, { recursive: true });
    const dbPath = path.join(dbDir, 'neox-cli.db');

    setMachineId(dir, 'machine-AAAA-0000');
    const db1: any = new NeoxDatabase(dbPath);
    try { db1.close?.(); } catch { /* noop */ }

    /* 明文库不构成本用例 — 说明这台机器没编 sqlcipher / 加密没启用 */
    const encrypted = !fs.readFileSync(dbPath).subarray(0, 15).toString('latin1').startsWith('SQLite format');
    if (!encrypted) { expect(brokenFiles(dbDir)).toEqual([]); return; }

    const sizeBefore = fs.statSync(dbPath).size;
    setMachineId(dir, 'machine-BBBB-1111');

    expect(() => { const d2: any = new NeoxDatabase(dbPath); d2.close?.(); }).toThrow();
    expect(brokenFiles(dbDir)).toEqual([]);
    expect(fs.existsSync(dbPath)).toBe(true);
    expect(fs.statSync(dbPath).size).toBe(sizeBefore);
  });
});
