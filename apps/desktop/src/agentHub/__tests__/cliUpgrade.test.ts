/**
 * 11-28 晚 升级页: 升级执行器 —— 假 npm 子进程, 不碰本机的全局包。
 *   成功要「版本号真的变了」; 失败按 npm 报错说人话 + 给手动命令。
 */
import { describe, it, expect } from 'vitest';
import { EventEmitter } from 'node:events';
import { classifyUpgradeError, runCliUpgrade } from '../cliUpgrade.js';

const U = { id: 'codex', current: '0.120.0', latest: '0.172.0', pkg: '@openai/codex', command: 'npm i -g @openai/codex@latest' };

function fakeSpawn(lines: string[], code: number) {
  const calls: Array<{ file: string; args: string[] }> = [];
  const spawn = (file: string, args: string[]) => {
    calls.push({ file, args });
    const c = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: () => void };
    c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.kill = () => {};
    setTimeout(() => { for (const l of lines) c.stderr.emit('data', Buffer.from(l + '\n')); c.emit('close', code); }, 1);
    return c as never;
  };
  return { spawn, calls };
}
const base = { npmPath: () => '/opt/homebrew/bin/npm', env: () => ({}) };

describe('runCliUpgrade', () => {
  it('npm 成功且版本真的到了新版 → 成功, 一行行推给界面', async () => {
    const { spawn, calls } = fakeSpawn(['added 1 package in 3s'], 0);
    const lines: string[] = [];
    const r = await runCliUpgrade(U, { ...base, spawn, probeVersion: async () => 'codex-cli 0.172.0', onLine: (l) => lines.push(l) });
    expect(r).toEqual({ ok: true, id: 'codex', from: '0.120.0', to: '0.172.0' });
    expect(calls[0].args).toEqual(['i', '-g', '@openai/codex@latest', '--no-fund', '--no-audit']);
    expect(lines).toEqual(['added 1 package in 3s']);
  });

  it('npm 退出 0 但版本没变 → 失败 (不假装成功)', async () => {
    const { spawn } = fakeSpawn([], 0);
    const r = await runCliUpgrade(U, { ...base, spawn, probeVersion: async () => '0.120.0' });
    expect(r.ok).toBe(false);
    if (!r.ok) { expect(r.reason).toBe('version-unchanged'); expect(r.message).toContain('0.120.0'); }
  });

  it('没权限 → 说清楚 + 给 sudo 命令', async () => {
    const { spawn } = fakeSpawn(['npm ERR! code EACCES', 'npm ERR! syscall mkdir'], 243);
    const r = await runCliUpgrade(U, { ...base, spawn, probeVersion: async () => null });
    expect(r.ok).toBe(false);
    if (!r.ok) { expect(r.reason).toBe('permission'); expect(r.manual).toBe('sudo npm i -g @openai/codex@latest'); expect(r.tail).toContain('npm ERR! code EACCES'); }
  });

  it('找不到 npm → 直接失败, 不起进程', async () => {
    const r = await runCliUpgrade(U, { npmPath: () => null, env: () => ({}), probeVersion: async () => null });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe('npm-missing');
  });
});

describe('classifyUpgradeError', () => {
  it.each([
    ['npm ERR! network request to https://registry.npmjs.org failed, reason: getaddrinfo ENOTFOUND', 'network'],
    ['npm ERR! code EBUSY', 'busy'],
    ['npm ERR! something else', 'exit'],
  ])('%s → %s', (out, reason) => expect(classifyUpgradeError(out, 'npm i -g x').reason).toBe(reason));
});
