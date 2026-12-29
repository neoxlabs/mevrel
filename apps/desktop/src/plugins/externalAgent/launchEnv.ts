
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { resolveWindowsAgent, windowsBinDirs, windowsInstallFs } from '../../agentHub/windowsInstall.js';
import { ensureZcodeShim } from './zcodeShim.js';
import {
  EXTERNAL_AGENT_CREDENTIALS,
  type PluginExternalAgentDefinition,
} from '@mevrel/platform/shared/plugin-external-agent.js';

export type CredentialResolver = (hosts: readonly string[]) => { apiKey: string; baseUrl?: string } | null;

/* 宿主注入: 用户登录 shell 的完整环境 (shellEnv 缓存) + 按域名找 Neox 里已配置服务商的 key。
 * 不注入时退回 process.env / 不注入凭据 —— 单测和 CLI 走这条。 */
let hostEnv: () => NodeJS.ProcessEnv = () => process.env;
let credentialResolver: CredentialResolver | null = null;

export function setExternalAgentLaunchHooks(hooks: { getEnv?: () => NodeJS.ProcessEnv; resolveCredential?: CredentialResolver }): void {
  if (hooks.getEnv) hostEnv = hooks.getEnv;
  if (hooks.resolveCredential) credentialResolver = hooks.resolveCredential;
}

/**
 * Director D-06 (11-25): 只认一家的 CLI 不该拿到别家的密钥 —— Codex 用不上 ANTHROPIC_API_KEY,
 * 万一它的某个工具把环境打进日志 / 发给模型, 漏的是用户另一家的账号。多家通吃的 (OpenCode / Pi / Cline / Droid)
 * 不收: 用户可能就是让它走那家。Codex 自定义接口的 env_key 是用户自己起的名字, 不在这张表里, 不受影响。
 */
const OPENAI_KEYS = ['OPENAI_API_KEY', 'OPENAI_ORG_ID', 'OPENAI_PROJECT_ID'];
const ANTHROPIC_KEYS = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN'];
const GOOGLE_KEYS = ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_GENAI_API_KEY'];
/* E-06 (11-27) 国产几家的 Key 也只给它自己: DeepSeek / Moonshot / 智谱 / 腾讯 */
const CN_KEYS = ['DEEPSEEK_API_KEY', 'MOONSHOT_API_KEY', 'KIMI_API_KEY', 'ZHIPUAI_API_KEY', 'ZAI_API_KEY', 'CODEBUDDY_API_KEY'];
const except = (keys: readonly string[], keep: string[]) => keys.filter((k) => !keep.includes(k));
const FOREIGN_KEYS: Record<string, readonly string[]> = {
  codex: [...ANTHROPIC_KEYS, ...GOOGLE_KEYS, ...CN_KEYS],
  claude: [...OPENAI_KEYS, ...GOOGLE_KEYS, ...CN_KEYS],
  claude_code: [...OPENAI_KEYS, ...GOOGLE_KEYS, ...CN_KEYS],
  antigravity: [...OPENAI_KEYS, ...ANTHROPIC_KEYS, ...CN_KEYS],
  agy: [...OPENAI_KEYS, ...ANTHROPIC_KEYS, ...CN_KEYS],
  gemini: [...OPENAI_KEYS, ...ANTHROPIC_KEYS, ...CN_KEYS],
  /* ZCode 自己的登录走钥匙串; 继承来的 ANTHROPIC_* 会把它的 Anthropic 协议请求改道别处 —— 一律不给 */
  zcode: [...OPENAI_KEYS, ...ANTHROPIC_KEYS, ...GOOGLE_KEYS, ...except(CN_KEYS, ['ZHIPUAI_API_KEY', 'ZAI_API_KEY'])],
  /* CodeBuddy 跟 Claude Code 同源, 认 CODEBUDDY_API_KEY; 别家的不给 */
  workbuddy: [...OPENAI_KEYS, ...GOOGLE_KEYS, ...except(CN_KEYS, ['CODEBUDDY_API_KEY'])],
  deepseek_harness: [...OPENAI_KEYS, ...ANTHROPIC_KEYS, ...GOOGLE_KEYS, ...except(CN_KEYS, ['DEEPSEEK_API_KEY'])],
  kimi_code: [...ANTHROPIC_KEYS, ...GOOGLE_KEYS, ...except(CN_KEYS, ['MOONSHOT_API_KEY', 'KIMI_API_KEY'])],
};
/** Electron 自己的变量: ELECTRON_RUN_AS_NODE 漏进去会让带 Electron 的 CLI 起成裸 Node */
const ELECTRON_ONLY = /^(ELECTRON_RUN_AS_NODE|ELECTRON_NO_ATTACH_CONSOLE|ELECTRON_ENABLE_LOGGING|ELECTRON_ENABLE_STACK_DUMPING)$/;
const CLAUDE_HOST_SESSION = /^(CLAUDECODE|CLAUDE_CODE_SESSION_ID|CLAUDE_CODE_HOST_SESSION_ID|CLAUDE_CODE_CHILD_SESSION|CLAUDE_CODE_SESSION_ATTENDED|CLAUDE_CODE_MESSAGING_SOCKET|CLAUDE_CODE_MESSAGING_TOKEN|CLAUDE_CODE_EXECPATH|CLAUDE_CODE_DESKTOP_APP_VERSION|CLAUDE_EFFORT|CLAUDE_PID|CLAUDE_AGENT_SDK_VERSION|CLAUDE_CODE_ENTRYPOINT)$/;
/**
 * 派活 (结构化、-p stream-json) 的 claude 照实报自己是谁: T3 Code 设 "t3-code", Orca 设 "orca" —— 两家都不冒充
 * 官方客户端。只给派活用; 控制台里用户自己敲的 claude 不走这里, 保留它的默认值 (跟 Orca 一样)。
 */
export const CLAUDE_ENTRYPOINT_NEOX = 'neox';

/**
 * 子进程环境: **继承用户环境** (登录 shell 的, 不是 Electron 从 launchctl 拿到的那份),
 * 只剥掉 Neox 自己的 `NEOX_*`。
 *
 *   外部 agent 是用户自己装、自己配的 CLI —— 它接哪个网关、认哪个变量名是用户的事,
 *   剥光环境等于把用户配好的 codex 弄坏。NEOX_* 里有本机 server token 之类只属于我们的东西。
 */
export function buildAgentEnv(agent: PluginExternalAgentDefinition, workdir?: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ...hostEnv() };
  const foreign = FOREIGN_KEYS[agent.id] ?? [];
  for (const key of Object.keys(env)) {
    if (key.startsWith('NEOX_') || ELECTRON_ONLY.test(key) || CLAUDE_HOST_SESSION.test(key) || foreign.includes(key)) delete env[key];
  }
  if (agent.id === 'claude_code') env.CLAUDE_CODE_ENTRYPOINT = CLAUDE_ENTRYPOINT_NEOX;
  /* PWD 必须跟 cwd 一致: OpenCode 认 PWD 不认 cwd —— 继承来的 PWD 是 Neox 的启动目录,
   * 派到 worktree 的任务会把文件写进那里。 */
  if (workdir) env.PWD = workdir;
  /* 外部 agent 是非交互跑的, 明说一声免得它试图画 TUI */
  env.TERM = 'dumb';
  /* 内置定义要的变量: ZCode 随 App 带的服务商清单、用户在 Agent Hub 里填的接口地址 / 密钥。
   * Hub 里填的是用户对这个 Agent 的明确选择, 盖过 shell 里继承来的同名变量 */
  for (const [k, v] of Object.entries(agent.hostEnv ?? {})) {
    /* 空串 = 删掉继承来的 (Hub 里选了「直连」: 清掉 shell 里的代理变量) */
    if (process.platform === 'win32' && agent.id === 'zcode' && k === 'ZCODE_BUILTIN_PROVIDER_CONFIG_FILE' && v.startsWith('/Applications/')) continue;
    if (v) env[k] = v;
    else delete env[k];
  }

  if (process.platform === 'win32' && agent.id === 'zcode' && !env.ZCODE_BUILTIN_PROVIDER_CONFIG_FILE) {
    const zcode = resolveWindowsAgent(agent.id, agent.command, env, os.homedir());
    if (zcode.ok && zcode.providerFile) env.ZCODE_BUILTIN_PROVIDER_CONFIG_FILE = zcode.providerFile;
  }

  /* 用户自己设了就用用户的; 没设才从 Neox 里同厂商的服务商取 */
  for (const id of agent.credentials ?? []) {
    const spec = EXTERNAL_AGENT_CREDENTIALS[id];
    if (!spec || env[spec.env]) continue;
    const cred = credentialResolver?.(spec.hosts);
    if (!cred?.apiKey) continue;
    env[spec.env] = cred.apiKey;
    if (spec.baseUrlEnv && !env[spec.baseUrlEnv] && cred.baseUrl) env[spec.baseUrlEnv] = cred.baseUrl;
  }
  return env;
}

// ── Node 运行时 ────────────────────────────────────────────────────────────

function parseVersion(v: string): number[] | null {
  const m = /v?(\d+)\.(\d+)\.(\d+)/.exec(v);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

export function versionAtLeast(v: string, min: string): boolean {
  const a = parseVersion(v);
  if (!a) return false;
  const b = min.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x !== y) return x > y;
  }
  return true;
}

/** 在 PATH 里找可执行文件的绝对路径 */
export function resolveOnPath(command: string, env: NodeJS.ProcessEnv): string | null {
  if (process.platform === 'win32') {
    if (!/^[\w-]+$/.test(command)) return null;
    for (const dir of windowsBinDirs(env, os.homedir())) {
      for (const ext of ['.exe', '.cmd']) {
        const file = path.win32.join(dir, command + ext);
        if (windowsInstallFs.isFile(file)) return file;
      }
    }
    return null;
  }
  for (const dir of (env.PATH ?? '').split(path.delimiter)) {
    if (!dir) continue;
    const full = path.join(dir, command);
    try {
      fs.accessSync(full, fs.constants.X_OK);
      return fs.realpathSync(full);
    } catch { /* 下一个 */ }
  }
  return null;
}

function isNodeScript(file: string): boolean {
  try {
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(128);
    const n = fs.readSync(fd, buf, 0, 128, 0);
    fs.closeSync(fd);
    const first = buf.subarray(0, n).toString('utf8').split('\n')[0] ?? '';
    return /^#!.*\bnode\b/.test(first);
  } catch {
    return false;
  }
}

/** 本机常见的 node 安装位置 —— 只找用户已经装了的 */
function nodeCandidates(env: NodeJS.ProcessEnv): string[] {
  const home = os.homedir();
  const out = new Set<string>();
  const onPath = resolveOnPath('node', env);
  if (onPath) out.add(onPath);
  const globDirs: Array<[string, string]> = [
    [path.join(home, '.nvm', 'versions', 'node'), 'bin/node'],
    [path.join(home, '.local', 'share', 'fnm', 'node-versions'), 'installation/bin/node'],
    [path.join(home, 'Library', 'Application Support', 'fnm', 'node-versions'), 'installation/bin/node'],
    [path.join(home, '.volta', 'tools', 'image', 'node'), 'bin/node'],
    [path.join(home, '.asdf', 'installs', 'nodejs'), 'bin/node'],
    [path.join(home, '.local', 'share', 'mise', 'installs', 'node'), 'bin/node'],
    ['/opt/homebrew/opt', 'bin/node'],
    ['/usr/local/opt', 'bin/node'],
  ];
  for (const [dir, rel] of globDirs) {
    let names: string[] = [];
    try { names = fs.readdirSync(dir); } catch { continue; }
    for (const name of names) {
      if (dir.endsWith('/opt') && !/^node(@\d+)?$/.test(name)) continue;
      out.add(path.join(dir, name, rel));
    }
  }
  for (const p of ['/opt/homebrew/bin/node', '/usr/local/bin/node']) out.add(p);
  try {
    for (const name of fs.readdirSync(path.join(home, '.local', 'share'))) {
      if (/^node/.test(name)) out.add(path.join(home, '.local', 'share', name, 'bin', 'node'));
    }
  } catch { /* 没这个目录 */ }
  return [...out].filter((p) => { try { fs.accessSync(p, fs.constants.X_OK); return true; } catch { return false; } });
}

const nodeVersionCache = new Map<string, string | null>();
function nodeVersion(bin: string): string | null {
  if (nodeVersionCache.has(bin)) return nodeVersionCache.get(bin)!;
  let v: string | null = null;
  try { v = execFileSync(bin, ['-v'], { timeout: 5000, encoding: 'utf8' }).trim(); } catch { v = null; }
  nodeVersionCache.set(bin, v);
  return v;
}

export type Launch =
  | { ok: true; file: string; prefixArgs: string[]; note?: string }
  | { ok: false; reason: string };

/**
 * 决定怎么起这个命令。
 *
 *   没声明 runtime.node → 原样按命令名起 (走 PATH)。
 *   声明了且它是 node 脚本 → PATH 上的 node 够新就原样起; 不够新就在本机找一个够新的,
 *   用它跑同一个脚本; 一个都没有就**直说**要装哪个版本 (不去跑一个注定静默退出的进程)。
 */
/**
 * 命令名 → 真正要起的文件。PATH 上有就用命令名; 没有再试内置定义给的固定位置
 * (ZCode 的 CLI 只随桌面 App 装在 /Applications 里, 不进 PATH)。插件清单里没有 hostPaths (校验器拦)。
 */
export function resolveCommand(agent: PluginExternalAgentDefinition, env: NodeJS.ProcessEnv): string {
  if (!agent.hostPaths?.length || resolveOnPath(agent.command, env)) return agent.command;
  for (const p of agent.hostPaths) {
    const full = p.startsWith('~/') ? path.join(os.homedir(), p.slice(2)) : p;
    try { fs.accessSync(full, fs.constants.X_OK); return full; } catch { /* 下一个 */ }
  }
  return agent.command;
}

export function resolveLaunch(agent: PluginExternalAgentDefinition, env: NodeJS.ProcessEnv): Launch {
  if (process.platform === 'win32') {
    const result = resolveWindowsAgent(agent.id, agent.command, env, os.homedir());
    return result;
  }
  const command = resolveCommand(agent, env);
  /* 11-27 App 里的 zcode.cjs: node 挂钥匙串钩子跑 (见 zcodeShim.ts) */
  if (path.isAbsolute(command) && command.endsWith('/glm/zcode.cjs')) {
    const reg = ensureZcodeShim(command);
    const node = resolveOnPath('node', env);
    if (reg && node) return { ok: true, file: node, prefixArgs: ['--import', reg, command] };
  }
  const min = agent.runtime?.node;
  if (!min) return { ok: true, file: command, prefixArgs: [] };

  const script = path.isAbsolute(command) ? command : resolveOnPath(command, env);
  if (!script || !isNodeScript(script)) return { ok: true, file: command, prefixArgs: [] };

  const defaultNode = resolveOnPath('node', env);
  const defaultVersion = defaultNode ? nodeVersion(defaultNode) : null;
  if (defaultVersion && versionAtLeast(defaultVersion, min)) return { ok: true, file: command, prefixArgs: [] };

  let best: { bin: string; version: string } | null = null;
  for (const bin of nodeCandidates(env)) {
    const v = nodeVersion(bin);
    if (!v || !versionAtLeast(v, min)) continue;
    if (!best || versionAtLeast(v, best.version.replace(/^v/, ''))) best = { bin, version: v };
  }
  if (best) {
    return { ok: true, file: best.bin, prefixArgs: [script], note: `node ${best.version} (默认 ${defaultVersion ?? '无'} 低于 ${min})` };
  }
  return {
    ok: false,
    reason: `\`${agent.command}\` 需要 Node.js ${min} 以上，本机默认是 ${defaultVersion ?? '未安装'}，也没找到别的够新的版本。`
      + `装一个即可（任选其一）：brew install node@24 · nvm install 24 · fnm install 24。装好后不用改默认版本，Mevrel 会自己找到。`,
  };
}

// ── 接口预检 ───────────────────────────────────────────────────────────────

function readJsonUnderHome(file: string): any {
  try { return JSON.parse(fs.readFileSync(path.join(os.homedir(), file.slice(2)), 'utf8')); } catch { return undefined; }
}

/** CLI 配置里的模型接口地址; path 里 {key} 取根上的字段值 */
export function readEndpoint(agent: PluginExternalAgentDefinition): string | undefined {
  const spec = agent.endpointFrom;
  if (!spec) return undefined;
  const json = readJsonUnderHome(spec.file);
  if (!json || typeof json !== 'object') return undefined;
  const p = spec.path.replace(/\{(\w+)\}/g, (_, k) => String(json[k] ?? ''));
  let cur: any = json;
  for (const seg of p.split('.')) cur = cur == null ? undefined : cur[seg];
  return typeof cur === 'string' && /^https?:\/\//.test(cur) ? cur : undefined;
}

/**
 * 起进程前连一下它要用的接口。只在**确定连不上**时返回原因:
 *   · 连接被拒 (那个端口没人听) —— 本地转发没开、地址写错
 *   · 域名解析失败且没配代理 (配了代理时本机可能本来就不解析外网, 不能据此判死)
 * 超时一律放行 —— 慢不等于不通, 交给 CLI 自己。
 */
export async function probeEndpoint(url: string, env: NodeJS.ProcessEnv, timeoutMs = 2500): Promise<string | null> {
  let host = '';
  let port = 0;
  try {
    const u = new URL(url);
    host = u.hostname;
    port = Number(u.port) || (u.protocol === 'https:' ? 443 : 80);
  } catch {
    return null;
  }
  const net = await import('node:net');
  const hasProxy = !!(env.HTTPS_PROXY || env.https_proxy || env.ALL_PROXY || env.all_proxy || env.HTTP_PROXY || env.http_proxy);
  return new Promise((resolve) => {
    const sock = net.connect({ host, port });
    const done = (r: string | null) => { sock.destroy(); resolve(r); };
    const timer = setTimeout(() => done(null), timeoutMs);
    sock.once('connect', () => { clearTimeout(timer); done(null); });
    sock.once('error', (err: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      if (err.code === 'ECONNREFUSED') return done(`连不上它配置的模型接口 ${url}（连接被拒，那个地址上没有服务在听）`);
      if (err.code === 'ENOTFOUND' && !hasProxy) return done(`连不上它配置的模型接口 ${url}（域名解析失败）`);
      done(null);
    });
  });
}

// ── 默认模型 ───────────────────────────────────────────────────────────────

/** 从 CLI 自己的配置里取默认模型; 取不到返回 undefined (交给 CLI 自己的默认值) */
export function readDefaultModel(agent: PluginExternalAgentDefinition): string | undefined {
  const spec = agent.defaultModelFrom;
  if (!spec) return undefined;
  let json: unknown;
  try {
    json = JSON.parse(fs.readFileSync(path.join(os.homedir(), spec.file.slice(2)), 'utf8'));
  } catch {
    return undefined;
  }
  let re: RegExp | null = null;
  try { re = spec.match ? new RegExp(spec.match) : null; } catch { re = null; }
  for (const p of spec.paths) {
    let cur: any = json;
    for (const seg of p.split('.')) cur = cur == null ? undefined : cur[seg];
    if (typeof cur === 'string' && cur.trim() && (!re || re.test(cur))) return cur.trim();
  }
  return undefined;
}
