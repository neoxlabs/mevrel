/**
 * 快捷通道 (G-02 / G-03 / G-04 / G-05) —— 没装的一键装, 没登的一键拉起各家官方登录, 登好自动刷新。
 *
 *   装: 跑各家官方的安装命令 (npm -g / 官方脚本), 走用户的登录 shell (PATH / 代理跟终端里一样), 逐行回报进度。
 *   登: 开一个系统终端窗口跑各家自己的登录命令 —— 登录是它和用户之间的事 (浏览器授权 / 交互选项),
 *       Neox 不碰账号密码、不代填, 只轮询本机登录文件, 登好就通知界面。
 *   登录前过常用网络闸 (D-02): 陌生网络登录订阅账号是风控重点。
 */

import { spawn, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { checkNetworkGate, type GateDeps } from './networkGate.js';
import { detectLogin, type LoginState } from './login.js';
import { CONFIG_DIR_ENV, type AgentAccount, type DirectorVendor } from './vendors.js';

export type AccessSpec = {
  /** 一条能在终端里跑的官方安装命令; 没有 = 只能去官网 */
  install?: string;
  /** Windows 下的安装命令 (跟 mac / linux 不一样时) */
  installWin?: string;
  installUrl: string;
  /** 登录命令 (交互由用户在它自己的窗口里完成); 没有 = 第一次运行时自己会引导登录 */
  login?: string;
};

export const ACCESS: Partial<Record<DirectorVendor, AccessSpec>> = {
  /* 地址与命令跟 agentHub/catalog.ts 一致; agy 的 Windows 安装方式还没核实, Windows 上给官网链接 */
  codex: { install: 'npm i -g @openai/codex', installUrl: 'https://developers.openai.com/codex', login: 'codex login' },
  claude: { install: 'npm i -g @anthropic-ai/claude-code', installUrl: 'https://claude.com/claude-code', login: 'claude' },
  antigravity: { install: 'curl -fsSL https://antigravity.google/cli/install.sh | bash', installUrl: 'https://antigravity.google/docs/cli/headless/', login: 'agy' },
  kimi: { install: 'npm i -g @moonshot-ai/kimi-code', installUrl: 'https://www.kimi.com/code', login: 'kimi login' },
  opencode: { install: 'npm i -g opencode-ai', installUrl: 'https://opencode.ai', login: 'opencode auth login' },
  pi: { install: 'npm i -g @earendil-works/pi-coding-agent', installUrl: 'https://pi.dev', login: 'pi auth login' },
};

/* ── 安装 ─────────────────────────────────────────────────────────────── */

export type InstallProgress = { line: string; at: number };
export type InstallResult = { ok: boolean; exitCode: number | null; error?: string; tail: string[] };

/** 用户的登录 shell 跑一条命令 (mac / linux: $SHELL -lc; Windows: PowerShell) */
export function shellInvocation(command: string, platform = process.platform, env: NodeJS.ProcessEnv = process.env): { file: string; args: string[] } {
  if (platform === 'win32') return { file: 'powershell.exe', args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', command] };
  const sh = env.SHELL && fs.existsSync(env.SHELL) ? env.SHELL : '/bin/bash';
  return { file: sh, args: ['-lc', command] };
}

export function installCommandFor(vendor: DirectorVendor, platform = process.platform): string | null {
  const s = ACCESS[vendor];
  if (!s) return null;
  if (platform === 'win32') return s.installWin ?? (s.install && !/\bbash\b/.test(s.install) ? s.install : null);
  return s.install ?? null;
}

export function runInstall(
  vendor: DirectorVendor,
  opts: { onProgress?: (p: InstallProgress) => void; signal?: AbortSignal; spawnImpl?: typeof spawn; platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv; timeoutMs?: number } = {},
): Promise<InstallResult> {
  const cmd = installCommandFor(vendor, opts.platform);
  if (!cmd) {
    const url = ACCESS[vendor]?.installUrl;
    return Promise.resolve({ ok: false, exitCode: null, tail: [], error: url ? `这一家没有命令行安装方式, 去官网装: ${url}` : '这一家不支持一键安装' });
  }
  const env = { ...(opts.env ?? process.env), CI: '1', npm_config_fund: 'false', npm_config_audit: 'false' };
  const { file, args } = shellInvocation(cmd, opts.platform, env);
  const tail: string[] = [];
  return new Promise((resolve) => {
    let child: ChildProcess;
    try {
      child = (opts.spawnImpl ?? spawn)(file, args, { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    } catch (err: any) {
      resolve({ ok: false, exitCode: null, tail, error: `起不来安装命令: ${err?.message ?? err}` });
      return;
    }
    let buf = '';
    const onData = (d: Buffer) => {
      buf += d.toString('utf8');
      const lines = buf.split(/\r?\n|\r/);
      buf = lines.pop() ?? '';
      for (const raw of lines) {
        const line = raw.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').trimEnd();
        if (!line.trim()) continue;
        tail.push(line);
        if (tail.length > 30) tail.shift();
        opts.onProgress?.({ line, at: Date.now() });
      }
    };
    child.stdout?.on('data', onData);
    child.stderr?.on('data', onData);
    const timer = setTimeout(() => child.kill('SIGTERM'), opts.timeoutMs ?? 10 * 60_000);
    const abort = () => child.kill('SIGTERM');
    opts.signal?.addEventListener('abort', abort, { once: true });
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ ok: false, exitCode: null, tail, error: `安装命令出错: ${err.message}` });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', abort);
      if (buf.trim()) tail.push(buf.trim());
      if (opts.signal?.aborted) resolve({ ok: false, exitCode: code, tail, error: '已取消安装' });
      else if (code === 0) resolve({ ok: true, exitCode: 0, tail });
      else resolve({ ok: false, exitCode: code, tail, error: installFailureHint(tail) });
    });
  });
}

/** 安装失败给人话 (常见三种), 其余带最后一行原文 */
export function installFailureHint(tail: string[]): string {
  const all = tail.join('\n');
  if (/EACCES|permission denied/i.test(all)) return '没有权限写全局目录。换成用户目录的 npm 前缀 (npm config set prefix ~/.npm-global) 或用 nvm 装的 Node 再试。';
  if (/command not found: npm|'npm' is not recognized|npm: not found/i.test(all)) return '这台机器还没有 Node.js / npm。先装 Node.js 再点一次。';
  if (/ETIMEDOUT|ECONNRESET|ENOTFOUND|Could not resolve host|network/i.test(all)) return '网络连不上安装源。检查代理或换个网络再试。';
  const last = tail.filter((l) => l.trim()).at(-1);
  return last ? `安装没成功: ${last.slice(0, 200)}` : '安装没成功';
}

/* ── 登录 ─────────────────────────────────────────────────────────────── */

/** 在系统终端里开一个窗口跑登录命令 (非默认配置目录的账号带上 CODEX_HOME / CLAUDE_CONFIG_DIR) */
export function terminalInvocation(command: string, platform = process.platform): { file: string; args: string[] } {
  if (platform === 'darwin') {
    const esc = command.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    return { file: 'osascript', args: ['-e', `tell application "Terminal" to do script "${esc}"`, '-e', 'tell application "Terminal" to activate'] };
  }
  if (platform === 'win32') return { file: 'cmd.exe', args: ['/c', 'start', '"Mevrel 登录"', 'cmd', '/k', command] };
  return { file: 'x-terminal-emulator', args: ['-e', 'sh', '-lc', `${command}; exec $SHELL`] };
}

const shq = (s: string, platform: NodeJS.Platform) => (platform === 'win32' ? `"${s.replace(/"/g, '')}"` : `'${s.replace(/'/g, `'\\''`)}'`);

export function loginCommandFor(account: Pick<AgentAccount, 'vendor' | 'configDir' | 'isDefault'>, platform = process.platform): string | null {
  const base = ACCESS[account.vendor]?.login;
  if (!base) return null;
  const envName = CONFIG_DIR_ENV[account.vendor];
  if (!envName || account.isDefault || !account.configDir) return base;
  return platform === 'win32'
    ? `set ${envName}=${account.configDir.replace(/"/g, '')}&& ${base}`
    : `${envName}=${shq(account.configDir, platform)} ${base}`;
}

export type LoginLaunch = { ok: true; command: string } | { ok: false; error: string; gate?: boolean };

export async function launchLogin(
  account: AgentAccount,
  opts: { spawnImpl?: typeof spawn; platform?: NodeJS.Platform; gate?: GateDeps | false } = {},
): Promise<LoginLaunch> {
  if (opts.gate !== false) {
    const v = await checkNetworkGate('login', opts.gate || {}).catch(() => null);
    if (v?.verdict === 'ask') return { ok: false, gate: true, error: v.message };
  }
  const platform = opts.platform ?? process.platform;
  const command = loginCommandFor(account, platform);
  if (!command) return { ok: false, error: '这一家没有单独的登录命令, 第一次派活时它会自己引导登录。' };
  if (account.configDir && !account.isDefault) fs.mkdirSync(account.configDir, { recursive: true });
  const { file, args } = terminalInvocation(command, platform);
  try {
    const child = (opts.spawnImpl ?? spawn)(file, args, { detached: true, stdio: 'ignore', windowsHide: false });
    child.on?.('error', () => { /* 终端起不来时 watchLogin 会超时, 界面给出手动命令 */ });
    child.unref?.();
    return { ok: true, command };
  } catch (err: any) {
    return { ok: false, error: `打不开终端: ${err?.message ?? err}。手动在终端里跑: ${command}` };
  }
}

/**
 * 登好自动检测 (G-04): 每 2 秒看一次本机登录文件, 变成已登录 (或档位变了) 就回调一次并结束。
 * 返回取消函数。超时 (默认 10 分钟) 回调 timeout。
 */
export function watchLogin(
  account: AgentAccount,
  onDone: (r: { status: 'logged-in'; login: LoginState } | { status: 'timeout' | 'cancelled' }) => void,
  opts: { intervalMs?: number; timeoutMs?: number; detect?: (a: AgentAccount) => LoginState } = {},
): () => void {
  const detect = opts.detect ?? ((a: AgentAccount) => detectLogin(a));
  const before = detect(account);
  const sig = (l: LoginState) => `${l.loggedIn}|${l.authKind}|${l.plan ?? ''}|${l.planTier ?? ''}`;
  const start = sig(before);
  let done = false;
  const finish = (r: Parameters<typeof onDone>[0]) => { if (done) return; done = true; clearInterval(iv); clearTimeout(to); onDone(r); };
  const iv = setInterval(() => {
    const now = detect(account);
    if (now.loggedIn === 'yes' && sig(now) !== start) finish({ status: 'logged-in', login: now });
  }, opts.intervalMs ?? 2000);
  const to = setTimeout(() => finish({ status: 'timeout' }), opts.timeoutMs ?? 10 * 60_000);
  return () => finish({ status: 'cancelled' });
}

/* ── 过期 (G-05) ─────────────────────────────────────────────────────── */

/**
 * 登录过期: Codex 的 id_token 有 exp, 但它会自己用 refresh_token 续 —— 只有 last_refresh 很久没动 (> 30 天)
 * 且 access 已过期, 才大概率续不上了。其他家拿不到过期时间, 由派活失败的报错 (401 / not logged in) 判断。
 */
export function looksExpired(errorText: string): boolean {
  return /\b401\b|unauthori[sz]ed|not logged in|please (log ?in|sign in|run .*login)|token (has )?expired|refresh token|re-?authenticate|登录已过期|请重新登录/i.test(errorText);
}

export function codexStale(configDir = path.join(os.homedir(), '.codex'), now = Date.now()): boolean {
  try {
    const auth = JSON.parse(fs.readFileSync(path.join(configDir, 'auth.json'), 'utf8'));
    const last = Date.parse(auth?.last_refresh ?? '');
    return Number.isFinite(last) && now - last > 30 * 86_400_000;
  } catch {
    return false;
  }
}
