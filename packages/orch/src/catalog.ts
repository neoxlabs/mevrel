/**
 * Orch 能接的 Agent 清单: 走哪条通道、怎么探测装没装、切到终端时用什么命令续上同一个会话。
 * 第一版只开 Codex / Claude Code; Kimi / Grok / OpenCode 走 ACP, 已接好但默认不列 (enabled: false)。
 */
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import type { AgentId } from './types.js';

/** neox = 不走外部引擎 (Neox 自己的 runtime 跑这一轮) */
export type Transport = 'neox' | 'codex-app-server' | 'claude-sdk' | 'pi-rpc' | 'acp';

export interface AgentSpec {
  id: AgentId;
  name: string;
  transport: Transport;
  bin: string;
  /** ACP 的启动参数 */
  acpArgs?: string[];
  /** 切到终端: 续上同一个会话的命令 (agentSessionId 为空 = 新开) */
  terminalCommand: (agentSessionId?: string) => string;
  enabled: boolean;
  /** 官方安装包 (npm 全局装) */
  npmPackage?: string;
  /** 登录: 在终端里跑这个 (交互式, 会开浏览器) */
  loginArgs?: string[];
  /** 查登没登录 (只读本机凭据, 不联网): 跑这个, 用 loggedIn 判 */
  statusArgs?: string[];
  loggedIn?: (stdout: string) => boolean;
}

export const AGENTS: AgentSpec[] = [
  { id: 'neox', name: 'Mevrel', transport: 'neox', bin: '', terminalCommand: () => '', enabled: true },
  {
    id: 'codex', name: 'Codex', transport: 'codex-app-server', bin: 'codex', terminalCommand: (s) => (s ? `codex resume ${s}` : 'codex'), enabled: true,
    npmPackage: '@openai/codex', loginArgs: ['login'], statusArgs: ['login', 'status'],
    /* 「Logged in using ChatGPT / an API key」; 没登是「Not logged in」 */
    loggedIn: (out) => /logged in/i.test(out) && !/not logged in/i.test(out),
  },
  {
    id: 'claude_code', name: 'Claude Code', transport: 'claude-sdk', bin: 'claude', terminalCommand: (s) => (s ? `claude --resume ${s}` : 'claude'), enabled: true,
    npmPackage: '@anthropic-ai/claude-code', loginArgs: ['auth', 'login'], statusArgs: ['auth', 'status'],
    loggedIn: (out) => { try { return !!JSON.parse(out)?.loggedIn; } catch { return /"loggedIn":\s*true/.test(out); } },
  },
  {
    id: 'pi', name: 'Pi', transport: 'pi-rpc', bin: 'pi',
    terminalCommand: (s) => (s ? `pi --session ${s}` : 'pi'), enabled: true,
    npmPackage: '@earendil-works/pi-coding-agent',
  },
  {
    id: 'opencode', name: 'OpenCode', transport: 'acp', bin: 'opencode', acpArgs: ['acp'],
    terminalCommand: (s) => (s ? `opencode --session ${s}` : 'opencode'), enabled: true,
  },
  {
    id: 'hermes', name: 'Hermes', transport: 'acp', bin: 'hermes', acpArgs: ['acp'],
    terminalCommand: (s) => (s ? `hermes chat --resume ${s}` : 'hermes'), enabled: true,
  },
  { id: 'kimi', name: 'Kimi Code', transport: 'acp', bin: 'kimi', acpArgs: ['acp'], terminalCommand: (s) => (s ? `kimi -S ${s}` : 'kimi'), enabled: false },
  { id: 'grok', name: 'Grok', transport: 'acp', bin: 'grok', acpArgs: ['agent', 'stdio'], terminalCommand: (s) => (s ? `grok --resume ${s}` : 'grok'), enabled: false },
];

/**
 * 外层 Agent 自己的会话变量 —— Neox 被某个 Claude Code / Codex 拉起时会继承到, 再传给里面起的 CLI,
 * 对方就以为自己是别人的子会话 (例: Claude 关掉会话记录, 时间线读不到)。起 CLI 前删掉。
 * 用户自己的配置 (CLAUDE_CONFIG_DIR / CODEX_HOME / 各家 API key) 不动。
 */
export const PARENT_SESSION_ENV = [
  'CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_CODE_CHILD_SESSION', 'CLAUDE_CODE_SESSION_ATTENDED',
  'CLAUDE_CODE_MESSAGING_SOCKET', 'CLAUDE_CODE_MESSAGING_TOKEN', 'CLAUDE_CODE_EXECPATH', 'CLAUDE_PID',
  'CODEX_SANDBOX', 'CODEX_SANDBOX_NETWORK_DISABLED', 'CODEX_THREAD_ID',
];
export function cleanChildEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out = { ...env };
  for (const k of PARENT_SESSION_ENV) delete out[k];
  return out;
}

/** 12-16 清过的环境 + 宿主给的账号变量 (配置目录 / 出口代理); 值为 '' = 删掉继承来的这个变量 (直连) */
export function childEnvWith(extra?: Record<string, string>): NodeJS.ProcessEnv {
  const out = cleanChildEnv();
  for (const [k, v] of Object.entries(extra ?? {})) {
    if (v === '') delete out[k]; else out[k] = v;
  }
  return out;
}

/**
 * Windows: npm 装的 CLI 是 codex.cmd / claude.cmd, PTY 和 spawn 都不能直接起批处理 —— 交给 cmd /c。
 * 只给了名字 (codex) 时先找到真路径再判断。其它平台原样。
 */
export function winCmd(file: string, args: string[]): { file: string; args: string[] } {
  if (process.platform !== 'win32') return { file, args };
  let real = file;
  if (!/[\\/]/.test(file)) {
    try { real = execFileSync('where', [file], { encoding: 'utf8', timeout: 3000 }).split(/\r?\n/)[0]?.trim() || file; } catch { /* 找不到就原样 */ }
  }
  if (/\.(cmd|bat)$/i.test(real)) return { file: process.env.ComSpec || 'cmd.exe', args: ['/d', '/s', '/c', real, ...args] };
  return { file: real, args };
}

/** 切到终端时直接跑的程序 + 参数 (不经 shell, 没有提示符和回显) */
export function terminalArgv(id: AgentId, agentSessionId?: string): string[] {
  switch (id) {
    case 'codex': return agentSessionId ? ['resume', agentSessionId] : [];
    case 'claude_code': return agentSessionId ? ['--resume', agentSessionId] : [];
    case 'kimi': return agentSessionId ? ['-S', agentSessionId] : [];
    case 'grok': return agentSessionId ? ['--resume', agentSessionId] : [];
    case 'pi': return agentSessionId ? ['--session', agentSessionId] : [];
    case 'opencode': return agentSessionId ? ['--session', agentSessionId] : [];
    case 'hermes': return agentSessionId ? ['chat', '--resume', agentSessionId] : ['chat'];
    default: return [];
  }
}

export function agentSpec(id: string): AgentSpec | undefined {
  return AGENTS.find((a) => a.id === id);
}

/** 登没登录 (跑这家自己的状态命令, 只读本机凭据); 没有状态命令 = 不知道 (undefined)。缓存 60 秒 */
const loginCache = new Map<string, { at: number; v: boolean | undefined }>();
export function detectLogin(id: AgentId, bin: string | null): boolean | undefined {
  const spec = agentSpec(id);
  if (!spec?.statusArgs || !spec.loggedIn || !bin) return undefined;
  const hit = loginCache.get(id);
  if (hit && Date.now() - hit.at < 60_000) return hit.v;
  let v: boolean | undefined;
  /* stdout 和 stderr 都看 (codex login status 写在 stderr); 没登录时有的版本退出码非 0, 输出照样能判 */
  const c = winCmd(bin, spec.statusArgs);
  const r = spawnSync(c.file, c.args, { encoding: 'utf8', timeout: 8000, env: cleanChildEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
  const out = `${r.stdout ?? ''}\n${r.stderr ?? ''}`.trim();
  v = out && !r.error ? spec.loggedIn(r.stdout?.trim().startsWith('{') ? r.stdout : out) : undefined;
  loginCache.set(id, { at: Date.now(), v });
  return v;
}

/** 装完 / 登录完: 下次重新探测 */
export function clearDetectCache(): void { cache.clear(); loginCache.clear(); }

/**
 * 「安装 / 登录」快捷通道: 在 Neox 的终端里跑官方命令 (安装 = npm 全局装官方包; 登录 = 这家自己的登录流程)。
 * arg 形如 install:codex / login:claude_code。
 */
export function setupLaunch(arg: string): { file: string; args: string[]; unsetEnv: string[] } | null {
  const [action, id] = arg.split(':') as ['install' | 'login', AgentId];
  const spec = agentSpec(id);
  if (!spec) return null;
  if (action === 'install' && spec.npmPackage) return { ...winCmd('npm', ['install', '-g', spec.npmPackage]), unsetEnv: PARENT_SESSION_ENV };
  if (action === 'login' && spec.loginArgs) {
    const bin = detectAgent(id).path ?? spec.bin;
    return { ...winCmd(bin, spec.loginArgs), unsetEnv: PARENT_SESSION_ENV };
  }
  return null;
}

/** 本机装没装 (which + --version), 结果缓存 60 秒 */
const cache = new Map<string, { at: number; path: string | null; version: string | null }>();
export function detectAgent(id: AgentId): { installed: boolean; path: string | null; version: string | null } {
  const spec = agentSpec(id);
  if (!spec) return { installed: false, path: null, version: null };
  if (spec.transport === 'neox') return { installed: true, path: null, version: null };
  const hit = cache.get(id);
  if (hit && Date.now() - hit.at < 60_000) return { installed: !!hit.path, path: hit.path, version: hit.version };
  let path: string | null = null;
  let version: string | null = null;
  try {
    /* where 在 Windows 上一行一个、带 \r, 且会把 codex 和 codex.cmd 都列出来 —— 取能直接跑的那个 (.cmd / .exe 优先) */
    const lines = execFileSync(process.platform === 'win32' ? 'where' : 'which', [spec.bin], { encoding: 'utf8', timeout: 3000 }).split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    path = (process.platform === 'win32' ? lines.find((l) => /\.(cmd|exe|bat)$/i.test(l)) : undefined) ?? lines[0] ?? null;
    if (path) {
      const v = winCmd(path, ['--version']);
      version = execFileSync(v.file, v.args, { encoding: 'utf8', timeout: 8000 }).trim().split(/\r?\n/)[0] || null;
    }
  } catch { /* 没装 / 起不来 */ }
  cache.set(id, { at: Date.now(), path, version });
  return { installed: !!path, path, version };
}

function run(file: string, args: string[], timeout: number, env?: NodeJS.ProcessEnv): Promise<{ stdout: string; stderr: string; failed: boolean }> {
  return new Promise((resolve) => {
    execFile(file, args, { encoding: 'utf8', timeout, env, windowsHide: true }, (err, stdout, stderr) => {
      resolve({ stdout: String(stdout ?? ''), stderr: String(stderr ?? ''), failed: !!err && !stdout && !stderr });
    });
  });
}
const inflight = new Map<string, Promise<unknown>>();
function once<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const hit = inflight.get(key) as Promise<T> | undefined;
  if (hit) return hit;
  const p = fn().finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

export function detectAgentAsync(id: AgentId): Promise<{ installed: boolean; path: string | null; version: string | null }> {
  const spec = agentSpec(id);
  if (!spec) return Promise.resolve({ installed: false, path: null, version: null });
  if (spec.transport === 'neox') return Promise.resolve({ installed: true, path: null, version: null });
  const hit = cache.get(id);
  if (hit && Date.now() - hit.at < 60_000) return Promise.resolve({ installed: !!hit.path, path: hit.path, version: hit.version });
  return once(`agent:${id}`, async () => {
    const w = await run(process.platform === 'win32' ? 'where' : 'which', [spec.bin], 3000);
    const lines = w.failed ? [] : w.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    const path = (process.platform === 'win32' ? lines.find((l) => /\.(cmd|exe|bat)$/i.test(l)) : undefined) ?? lines[0] ?? null;
    let version: string | null = null;
    if (path) {
      const v = winCmd(path, ['--version']);
      const r = await run(v.file, v.args, 8000);
      version = r.failed ? null : (r.stdout.trim().split(/\r?\n/)[0] || null);
    }
    cache.set(id, { at: Date.now(), path, version });
    return { installed: !!path, path, version };
  });
}

export function detectLoginAsync(id: AgentId, bin: string | null): Promise<boolean | undefined> {
  const spec = agentSpec(id);
  if (!spec?.statusArgs || !spec.loggedIn || !bin) return Promise.resolve(undefined);
  const hit = loginCache.get(id);
  if (hit && Date.now() - hit.at < 60_000) return Promise.resolve(hit.v);
  const loggedIn = spec.loggedIn;
  const statusArgs = spec.statusArgs;
  return once(`login:${id}`, async () => {
    const c = winCmd(bin, statusArgs);
    const r = await run(c.file, c.args, 8000, cleanChildEnv());
    const out = `${r.stdout}\n${r.stderr}`.trim();
    const v = out && !r.failed ? loggedIn(r.stdout.trim().startsWith('{') ? r.stdout : out) : undefined;
    loginCache.set(id, { at: Date.now(), v });
    return v;
  });
}
