
import { spawn, type ChildProcess } from 'node:child_process';
import * as os from 'node:os';
import { findInstall } from '../director/detect.js';
import { ensureAccountDir } from '../director/vendors.js';
import { oneTimeProfileDir, openLoginUrl } from '../director/loginBrowser.js';
import { applyEnv, browserProxyOf, effectiveNet, netEnv } from './accountNet.js';
import { cliEnv } from './liveQuota.js';

export type CodexLoginResult = { status: 'logged-in' } | { status: 'failed'; error: string } | { status: 'cancelled' | 'timeout' };

type Active = {
  configDir: string;
  url: string;
  browser: string;
  profileDir?: string;
  cp: ChildProcess;
  timer: NodeJS.Timeout;
  finish: (r: CodexLoginResult) => void;
};

let active: Active | null = null;
const TIMEOUT = 15 * 60_000;

export type StartResult =
  | { ok: true; url: string; opened: 'opened' | 'copy' | 'system' | 'failed'; proxyNote?: 'auth' }
  | { ok: false; error: string };

/**
 * 起一次授权。onDone 只会被调一次 (登好 / 失败 / 取消 / 超时)。
 * openSystem: 选了「系统默认」或专用浏览器打不开时, 交给 Electron 的 shell.openExternal。
 */
export async function startCodexLogin(req: {
  configDir: string;
  browser: string;
  onDone: (r: CodexLoginResult) => void;
  openSystem: (url: string) => void;
}): Promise<StartResult> {
  cancelCodexLogin();
  const bin = findInstall('codex', { env: cliEnv({}) });
  if (!bin) return { ok: false, error: '本机没装 Codex' };
  try { ensureAccountDir(req.configDir); } catch (e) { return { ok: false, error: `建不了账号目录: ${(e as Error).message}` }; }

  const env = applyEnv(cliEnv({ CODEX_HOME: req.configDir }), netEnv('codex', req.configDir));
  const cp = spawn(bin.path, ['app-server'], { env, cwd: os.tmpdir(), stdio: ['pipe', 'pipe', 'ignore'] });
  let settled = false;
  let started: ((v: { url: string } | { error: string }) => void) | null = null;
  const startP = new Promise<{ url: string } | { error: string }>((r) => { started = r; });

  const finish = (r: CodexLoginResult) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    try { cp.stdin?.end(); } catch { /* */ }
    try { cp.kill(); } catch { /* */ }
    if (active?.cp === cp) active = null;
    started?.({ error: r.status === 'failed' ? r.error : 'Codex 授权进程没起来' });
    req.onDone(r);
  };
  const timer = setTimeout(() => finish({ status: 'timeout' }), TIMEOUT);
  timer.unref?.();

  cp.on('error', (e) => finish({ status: 'failed', error: e.message }));
  cp.on('exit', () => finish({ status: 'failed', error: 'Codex 授权进程退出了' }));
  let buf = '';
  cp.stdout?.setEncoding('utf8');
  cp.stdout?.on('data', (d: string) => {
    buf += d;
    let i: number;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line.startsWith('{')) continue;
      let m: any;
      try { m = JSON.parse(line); } catch { continue; }
      if (m?.id === 1) {
        if (m.error) { started?.({ error: String(m.error?.message ?? '授权没开起来') }); finish({ status: 'failed', error: String(m.error?.message ?? 'login start failed') }); return; }
        const url = m.result?.authUrl;
        if (typeof url === 'string' && /^https:\/\//.test(url)) started?.({ url });
        else { started?.({ error: '没拿到授权链接 (这个版本的 Codex 可能不支持)' }); finish({ status: 'failed', error: 'no authUrl' }); }
      } else if (m?.method === 'account/login/completed') {
        if (m.params?.success) finish({ status: 'logged-in' });
        else finish({ status: 'failed', error: String(m.params?.error ?? '授权没完成') });
      }
    }
  });
  const send = (msg: object) => { try { cp.stdin?.write(`${JSON.stringify(msg)}\n`); } catch { /* 进程已退 */ } };
  send({ method: 'initialize', id: 0, params: { clientInfo: { name: 'neox', title: 'Neox', version: '1.0.0' } } });
  send({ method: 'initialized' });
  send({ method: 'account/login/start', id: 1, params: { type: 'chatgpt' } });

  const got = await Promise.race([startP, new Promise<{ error: string }>((r) => setTimeout(() => r({ error: 'Codex 授权进程 20 秒没回应' }), 20_000))]);
  if ('error' in got) { finish({ status: 'failed', error: got.error }); return { ok: false, error: got.error }; }

  active = { configDir: req.configDir, url: got.url, browser: req.browser, cp, timer, finish };
  const opened = await openFor(active, req.openSystem);
  const proxy = browserProxyOf(effectiveNet('codex', req.configDir));
  return { ok: true, url: got.url, opened, ...(proxy === 'auth' && req.browser.endsWith(':private') ? { proxyNote: 'auth' as const } : {}) };
}

async function openFor(a: Active, openSystem: (url: string) => void): Promise<'opened' | 'copy' | 'system' | 'failed'> {
  const proxy = browserProxyOf(effectiveNet('codex', a.configDir));
  if (a.browser.endsWith(':private')) a.profileDir = oneTimeProfileDir();
  const r = await openLoginUrl(a.browser, a.url, { proxy: proxy === 'auth' ? null : proxy, profileDir: a.profileDir });
  if (r === 'system') { openSystem(a.url); return 'system'; }
  return r;
}

export async function reopenCodexLogin(browser: string | undefined, openSystem: (url: string) => void): Promise<{ ok: boolean; opened?: string; url?: string }> {
  if (!active) return { ok: false };
  if (browser) active.browser = browser;
  return { ok: true, opened: await openFor(active, openSystem), url: active.url };
}

export function cancelCodexLogin(): void {
  active?.finish({ status: 'cancelled' });
  active = null;
}

/** 正在等授权的账号目录 (界面刷新后接着显示「等你授权」) */
export function pendingCodexLogin(): { configDir: string; url: string; browser: string } | null {
  return active ? { configDir: active.configDir, url: active.url, browser: active.browser } : null;
}
