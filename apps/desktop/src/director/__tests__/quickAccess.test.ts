import { describe, it, expect, vi, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  codexStale, installCommandFor, installFailureHint, launchLogin, loginCommandFor, looksExpired, runInstall,
  shellInvocation, terminalInvocation, watchLogin,
} from '../quickAccess.js';
import type { AgentAccount } from '../vendors.js';
import type { LoginState } from '../login.js';

function fakeSpawn(lines: string[], code: number) {
  const calls: Array<{ file: string; args: string[] }> = [];
  const impl = ((file: string, args: string[]) => {
    calls.push({ file, args });
    const child = new EventEmitter() as any;
    child.stdout = new PassThrough(); child.stderr = new PassThrough();
    child.kill = vi.fn(); child.unref = vi.fn();
    setTimeout(() => {
      for (const l of lines) child.stdout.write(`${l}\n`);
      child.stdout.end(); child.stderr.end();
      setTimeout(() => child.emit('close', code), 5);
    }, 5);
    return child;
  }) as any;
  return { impl, calls };
}

const acct = (over: Partial<AgentAccount> = {}): AgentAccount => ({ id: 'codex:~/.codex', vendor: 'codex', configDir: '/h/.codex', isDefault: true, ...over });

afterEach(() => vi.useRealTimers());

describe('安装', () => {
  it('各平台命令: agy 的 bash 脚本在 Windows 上不跑, 给官网', async () => {
    expect(installCommandFor('codex', 'darwin')).toBe('npm i -g @openai/codex');
    expect(installCommandFor('antigravity', 'win32')).toBeNull();
    expect(installCommandFor('cline')).toBeNull();
    const r = await runInstall('antigravity', { platform: 'win32' });
    expect(r.ok).toBe(false);
    expect(r.error).toContain('antigravity.google');
  });
  it('走登录 shell / PowerShell', () => {
    expect(shellInvocation('npm i -g x', 'win32').file).toBe('powershell.exe');
    expect(shellInvocation('npm i -g x', 'darwin', { SHELL: '/no/such' }).args).toEqual(['-lc', 'npm i -g x']);
  });
  it('逐行回报进度, 去掉颜色码; 退出 0 = 成功', async () => {
    const { impl } = fakeSpawn(['\x1b[32madded 1 package\x1b[0m', '', 'done'], 0);
    const seen: string[] = [];
    const r = await runInstall('codex', { spawnImpl: impl, platform: 'darwin', onProgress: (p) => seen.push(p.line) });
    expect(r.ok).toBe(true);
    expect(seen).toEqual(['added 1 package', 'done']);
  });
  it('失败给人话', async () => {
    const { impl } = fakeSpawn(['npm ERR! code EACCES'], 243);
    const r = await runInstall('codex', { spawnImpl: impl, platform: 'darwin' });
    expect(r.ok).toBe(false);
    expect(r.error).toContain('没有权限');
    expect(installFailureHint(['zsh: command not found: npm'])).toContain('Node.js');
    expect(installFailureHint(['curl: (6) Could not resolve host'])).toContain('网络');
    expect(installFailureHint(['weird'])).toBe('安装没成功: weird');
  });
});

describe('登录', () => {
  it('非默认目录的账号带上 CODEX_HOME / CLAUDE_CONFIG_DIR', () => {
    expect(loginCommandFor(acct(), 'darwin')).toBe('codex login');
    expect(loginCommandFor(acct({ isDefault: false, configDir: "/h/it's" }), 'darwin')).toBe(`CODEX_HOME='/h/it'\\''s' codex login`);
    expect(loginCommandFor(acct({ vendor: 'claude', isDefault: false, configDir: 'C:\\c2' }), 'win32')).toBe('set CLAUDE_CONFIG_DIR=C:\\c2&& claude');
    expect(loginCommandFor(acct({ vendor: 'cline' }))).toBeNull();
  });
  it('mac 用 Terminal 开窗口, 引号转义', () => {
    const t = terminalInvocation('X="a b" codex login', 'darwin');
    expect(t.file).toBe('osascript');
    expect(t.args[1]).toBe('tell application "Terminal" to do script "X=\\"a b\\" codex login"');
  });
  it('陌生网络: 不开窗口, 返回闸的话', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nx-qa-'));
    const file = path.join(dir, 'n.json');
    const gate = (ssid: string) => ({ file, officialServices: false, readLocal: async () => ({ gateway: '1.1.1.1', ssid }) });
    const { impl, calls } = fakeSpawn([], 0);
    expect((await launchLogin(acct(), { spawnImpl: impl, platform: 'darwin', gate: gate('home') })).ok).toBe(true);
    const r = await launchLogin(acct(), { spawnImpl: impl, platform: 'darwin', gate: gate('cafe') });
    expect(r).toMatchObject({ ok: false, gate: true });
    expect(calls).toHaveLength(1);
  });
  it('登好自动检测: 变成已登录才回调一次', () => {
    vi.useFakeTimers();
    let state: LoginState = { vendor: 'codex', loggedIn: 'no', authKind: 'none', planSource: 'none' };
    const done = vi.fn();
    watchLogin(acct(), done, { detect: () => state, intervalMs: 1000, timeoutMs: 60_000 });
    vi.advanceTimersByTime(3000);
    expect(done).not.toHaveBeenCalled();
    state = { ...state, loggedIn: 'yes', authKind: 'subscription', plan: 'plus', planSource: 'id_token' };
    vi.advanceTimersByTime(1000);
    expect(done).toHaveBeenCalledWith({ status: 'logged-in', login: state });
    vi.advanceTimersByTime(120_000);
    expect(done).toHaveBeenCalledTimes(1);
  });
  it('超时 / 取消', () => {
    vi.useFakeTimers();
    const st: LoginState = { vendor: 'codex', loggedIn: 'no', authKind: 'none', planSource: 'none' };
    const a = vi.fn();
    watchLogin(acct(), a, { detect: () => st, timeoutMs: 5000 });
    vi.advanceTimersByTime(5000);
    expect(a).toHaveBeenCalledWith({ status: 'timeout' });
    const b = vi.fn();
    const cancel = watchLogin(acct(), b, { detect: () => st });
    cancel();
    expect(b).toHaveBeenCalledWith({ status: 'cancelled' });
  });
});

describe('过期', () => {
  it('认得出各家的「没登录 / 过期」报错', () => {
    expect(looksExpired('Error: 401 Unauthorized')).toBe(true);
    expect(looksExpired('Please run codex login')).toBe(true);
    expect(looksExpired('Invalid API key · Please run /login')).toBe(true);
    expect(looksExpired('compile error in foo.ts')).toBe(false);
  });
  it('Codex 30 天没续过算旧', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nx-qa-'));
    fs.writeFileSync(path.join(dir, 'auth.json'), JSON.stringify({ last_refresh: '2026-10-01T00:00:00Z' }));
    expect(codexStale(dir, Date.parse('2026-11-25T00:00:00Z'))).toBe(true);
    expect(codexStale(dir, Date.parse('2026-10-10T00:00:00Z'))).toBe(false);
    expect(codexStale(path.join(dir, 'nope'))).toBe(false);
  });
});
