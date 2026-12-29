import { describe, it, expect } from 'vitest';
import { spawn, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { forgetLiveRun, reapOrphanRuns, recordLiveRun } from '../liveRunRegistry.js';

const tmpFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'nx-live-')), 'live-runs.json');
/** 一个已经退出的进程的 pid (当作「上一个 Neox」) */
const deadPid = () => spawnSync(process.execPath, ['-e', '0']).pid!;
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const waitGone = async (pid: number) => { for (let i = 0; i < 40 && alive(pid); i++) await new Promise((r) => setTimeout(r, 50)); return !alive(pid); };

describe('外部 Agent 运行落盘登记 (V-13)', () => {
  it('登记 / 划掉', () => {
    const f = tmpFile();
    recordLiveRun({ pid: 111, command: '/usr/local/bin/codex' }, f);
    recordLiveRun({ pid: 222, command: 'agy' }, f);
    forgetLiveRun(111, f);
    expect(JSON.parse(fs.readFileSync(f, 'utf8')).map((r: { pid: number }) => r.pid)).toEqual([222]);
    expect(fs.statSync(f).mode & 0o777).toBe(0o600);
  });

  it.skipIf(process.platform === 'win32')('起它的 Neox 已经不在: 把还活着的外部进程 (连进程组) 停掉', async () => {
    const f = tmpFile();
    const child = spawn('sleep', ['30'], { detached: true, stdio: 'ignore' });
    child.unref();
    recordLiveRun({ pid: child.pid!, owner: deadPid(), command: '/bin/sleep' }, f);
    expect(reapOrphanRuns(f)).toBe(1);
    expect(await waitGone(child.pid!)).toBe(true);
    expect(JSON.parse(fs.readFileSync(f, 'utf8'))).toEqual([]);
  });

  it.skipIf(process.platform === 'win32')('起它的 Neox 还活着 (同一个 home 开着两个实例): 不动', () => {
    const f = tmpFile();
    const child = spawn('sleep', ['30'], { detached: true, stdio: 'ignore' });
    child.unref();
    try {
      recordLiveRun({ pid: child.pid!, owner: process.ppid, command: 'sleep' }, f);
      expect(reapOrphanRuns(f)).toBe(0);
      expect(alive(child.pid!)).toBe(true);
      expect(JSON.parse(fs.readFileSync(f, 'utf8'))).toHaveLength(1);
    } finally { try { process.kill(-child.pid!, 'SIGKILL'); } catch { /* */ } }
  });

  it('pid 被系统复用给了别的程序 (命令名对不上) / 拿不到命令行: 不动, 记录清掉', () => {
    const f = tmpFile();
    const killed: number[] = [];
    recordLiveRun({ pid: 4242, owner: 1_999_999, command: '/opt/bin/codex' }, f);
    recordLiveRun({ pid: 4343, owner: 1_999_999, command: '/opt/bin/agy' }, f);
    const n = reapOrphanRuns(f, {
      isAlive: (pid) => pid === 4242 || pid === 4343,
      commandOf: (pid) => (pid === 4242 ? '/Applications/Safari.app/Contents/MacOS/Safari' : null),
      kill: (pid) => killed.push(pid),
    });
    expect(n).toBe(0);
    expect(killed).toEqual([]);
    expect(JSON.parse(fs.readFileSync(f, 'utf8'))).toEqual([]);
  });

  it('外部进程早就自己退了: 只清记录', () => {
    const f = tmpFile();
    recordLiveRun({ pid: deadPid(), owner: deadPid(), command: 'codex' }, f);
    expect(reapOrphanRuns(f)).toBe(0);
    expect(JSON.parse(fs.readFileSync(f, 'utf8'))).toEqual([]);
  });
});
