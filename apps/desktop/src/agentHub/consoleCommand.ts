
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { findInstall } from '../director/detect.js';
import { CONFIG_DIR_ENV, ensureAccountDir, preferredAccount, vendorOfAgentId } from '../director/vendors.js';
import { hubAgentSettings } from './settings.js';
import { effectiveNet } from './accountNet.js';
import { resolveWindowsAgent, type WindowsInstallFs } from './windowsInstall.js';
import { ensureZcodeShim } from '../plugins/externalAgent/zcodeShim.js';
import { hubAgent } from './catalog.js';
import { npmPackageOf } from './cliUpdate.js';
import { zcodeInfo } from './accountInfo.js';

export type ConsoleAction = 'new' | 'continue' | 'resume' | 'login' | 'logout' | 'upgrade';
/** 登录 / 退出这类账号动作: 不带模型 / 推理参数 */
const isAuthAction = (a: ConsoleAction) => a === 'login' || a === 'logout' || a === 'upgrade';

const LOGOUT: Record<string, string[]> = {
  claude: ['/logout'], codex: ['logout'], zcode: ['logout'], opencode: ['auth', 'logout'], pi: ['auth', 'logout'],
};
const LOGOUT_AGENTS: Record<string, string> = { claude_code: 'claude', codex: 'codex', zcode: 'zcode', opencode: 'opencode', pi: 'pi' };
/** 能在控制台里用命令行退出登录的几家 (Hub id) */
export const consoleLogoutAgents = (): string[] => Object.keys(LOGOUT_AGENTS);
const argsFor = (key: string, action: ConsoleAction, id?: string): string[] | null =>
  action === 'logout' ? (LOGOUT[key] ? [...LOGOUT[key]] : null) : action === 'upgrade' ? null : ARGS[key][action](id);

const shq = (s: string) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);
/* 家目录写成 "$HOME"/… (env 的参数里 ~ 不展开; 命令行上也短) */
const tilde = (p: string) => { const h = os.homedir(); return p === h ? '"$HOME"' : p.startsWith(`${h}/`) ? `"$HOME"/${shq(p.slice(h.length + 1))}` : shq(p); };

const ARGS: Record<string, Record<Exclude<ConsoleAction, 'logout' | 'upgrade'>, (id?: string) => string[]>> = {
  claude: { new: () => [], continue: () => ['--continue'], resume: (id) => (id ? ['--resume', id] : ['--resume']), login: () => ['/login'] },
  codex: { new: () => [], continue: () => ['resume', '--last'], resume: (id) => (id ? ['resume', id] : ['resume']), login: () => ['login'] },
  antigravity: { new: () => [], continue: () => ['--continue'], resume: (id) => (id ? ['--conversation', id] : ['--continue']), login: () => [] },
  /* C-10 其它几家 (各自 --help 里的写法, 11-26 本机版本) */
  opencode: { new: () => [], continue: () => ['--continue'], resume: (id) => (id ? ['--session', id] : ['--continue']), login: () => ['auth', 'login'] },
  pi: { new: () => [], continue: () => ['--continue'], resume: (id) => (id ? ['--session', id] : ['--resume']), login: () => [] },
  kimi: { new: () => [], continue: () => ['--continue'], resume: (id) => (id ? ['--session', id] : ['--session']), login: () => ['login'] },
  /* L-07 ZCode CLI (0.17.1 --help): 不带命令就是全屏界面; 没有「接着上一次」, 只有 --resume sess_…; 登录 = login zai (浏览器授权) */
  zcode: { new: () => [], continue: () => [], resume: (id) => (id ? ['--resume', id] : []), login: () => ['login', 'zai'] },
  /* L-08 CodeBuddy (WorkBuddy): 跟 Claude Code 同一套; 登录 = 直接起它, 首次会提示登录 */
  codebuddy: { new: () => [], continue: () => ['--continue'], resume: (id) => (id ? ['--resume', id] : ['--resume']), login: () => [] },
  dsh: { new: () => ['--profile', 'tui'], continue: () => ['--profile', 'tui'], resume: (id) => (id ? ['--profile', 'tui', '--resume', id] : ['--profile', 'tui']), login: () => ['--profile', 'tui'] },
};
/**
 * 出口设置 → 命令片段。C-03: 自定义代理带账号密码时不能明文出现在终端里 —— 写一个 0600 的临时文件,
 * 命令里 `. 文件 && rm -f 文件` 读进来马上删掉; 终端里只看得到文件名。无账号密码的照旧走 env 参数。
 */
function proxyPart(agentId: string, env: string[], configDir?: string): string {
  /* 12-16 账号单独设了出口就用账号的 (只有多账号的家才会传 configDir) */
  const s = configDir ? effectiveNet(agentId, configDir) : hubAgentSettings(agentId);
  if (s.proxyMode === 'direct') {
    for (const k of ['HTTPS_PROXY', 'HTTP_PROXY', 'ALL_PROXY', 'https_proxy', 'http_proxy', 'all_proxy']) env.unshift('-u', k);
    return '';
  }
  if (s.proxyMode !== 'custom' || !s.proxyUrl) return '';
  if (!/^[a-z0-9+.-]+:\/\/[^/@]+@/i.test(s.proxyUrl)) {
    for (const k of ['HTTPS_PROXY', 'HTTP_PROXY', 'ALL_PROXY']) env.push(`${k}=${shq(s.proxyUrl)}`);
    return '';
  }
  const file = path.join(os.tmpdir(), `neox-con-${crypto.randomBytes(6).toString('hex')}.env`);
  const v = `'${s.proxyUrl.replace(/'/g, `'\\''`)}'`;
  fs.writeFileSync(file, ['HTTPS_PROXY', 'HTTP_PROXY', 'ALL_PROXY'].map((k) => `export ${k}=${v}`).join('\n') + '\n', { mode: 0o600 });
  /* 万一命令没跑 (用户关得快): 一分钟后自己删 */
  setTimeout(() => { try { fs.unlinkSync(file); } catch { /* 已删 */ } }, 60_000).unref?.();
  return `. ${shq(file)} && rm -f ${shq(file)} && `;
}

/**
 * L-07 ZCode 的命令行只随桌面 App 装 (不进 PATH): 跑 App 里的 zcode.cjs, 并把 App 带的服务商清单指给它
 * (跟派活时 catalog 里 hostPaths / hostEnv 同一个位置)。没装 App → null。
 * 11-27 登录凭据存系统钥匙串 (@napi-rs/keyring), 模块只在 App 的 asar 里 —— 光 node 跑会报
 * 「System credential storage is unavailable」。挂 zcodeShim 的 --import 钩子 (写不出钩子就照原样跑)。
 */
export function zcodeCommand(home = os.homedir(), exists: (p: string) => boolean = fs.existsSync, shim: (cjs: string) => string | null = ensureZcodeShim): { command: string; env: string[] } | null {
  for (const app of ['/Applications/ZCode.app', path.join(home, 'Applications', 'ZCode.app')]) {
    const res = path.join(app, 'Contents', 'Resources');
    const cjs = path.join(res, 'glm', 'zcode.cjs');
    if (!exists(cjs)) continue;
    const reg = shim(cjs);
    return { command: `node ${reg ? `--import ${shq(reg)} ` : ''}${shq(cjs)}`, env: [`ZCODE_BUILTIN_PROVIDER_CONFIG_FILE=${shq(path.join(res, 'config', 'provider', 'zcode-builtin.json'))}`] };
  }
  return null;
}

/** 不在 Director 厂商表里的几家: Hub id → 命令名 */
const OTHER: Record<string, { key: string; command: string; title: string }> = {
  zcode: { key: 'zcode', command: 'zcode', title: 'ZCode' },
  opencode: { key: 'opencode', command: 'opencode', title: 'OpenCode' },
  pi: { key: 'pi', command: 'pi', title: 'Pi' },
  kimi_code: { key: 'kimi', command: 'kimi', title: 'Kimi Code' },
  workbuddy: { key: 'codebuddy', command: 'codebuddy', title: 'WorkBuddy' },
  deepseek_harness: { key: 'dsh', command: 'dsh', title: 'DeepSeek Harness' },
};
export const CONSOLE_AGENTS = ['claude_code', 'codex', 'antigravity', ...Object.keys(OTHER)];

type ConsoleRequest = { configDir?: string; action?: ConsoleAction; sessionId?: string; model?: string; effort?: string; cwd?: string; region?: 'cn' | 'global' };
type ConsoleResult = { ok: true; command: string; title: string } | { ok: false; error: string };

/** AgentConsole opens a default Windows PTY (cmd.exe). Only fixed catalog commands
 * and validated arguments are allowed; never evaluate the text of an npm shim. */
export function windowsConsoleCommand(
  agent: string, req: ConsoleRequest, env: NodeJS.ProcessEnv = process.env, home = os.homedir(),
  io?: WindowsInstallFs,
): ConsoleResult {
  const a = hubAgent(agent);
  if (!a) return { ok: false, error: '未知的 Agent' };
  const vendor = vendorOfAgentId(agent);
  const key = OTHER[agent]?.key ?? vendor;
  if (!key || !Object.hasOwn(ARGS, key)) return {ok:false,error:'这一家没有控制台'};
  const action = req.action ?? 'new';
  if (!['new','resume','continue','login','logout','upgrade'].includes(action)) return {ok:false,error:'未知的控制台动作'};
  const upgrade = action === 'upgrade';
  const command = upgrade ? 'npm' : a.def.command;
  const launch = resolveWindowsAgent(upgrade ? 'npm' : agent, command, env, home, io);
  if (!launch.ok) return {ok:false,error:launch.reason};
  const id = typeof req.sessionId === 'string' && /^[\w.-]{4,120}$/.test(req.sessionId) ? req.sessionId : undefined;
  let args: string[] | null;
  if (upgrade) {
    const pkg=npmPackageOf(a.install.command);
    if(!pkg) return {ok:false,error:'这一家不是 npm 装的，请在官方客户端升级'};
    args=['i','-g',pkg+'@latest'];
  } else args=argsFor(key, action, id);
  if (!args) return {ok:false,error:'该命令不支持此操作'};
  if (key==='zcode' && action==='login') args=['login',(req.region ?? zcodeInfo().region)==='global'?'zai':'bigmodel'];
  if (!isAuthAction(action)) {
    if (req.model && /^[\w.:/@[\]-]{1,120}$/.test(req.model) && key !== 'dsh') args.push('--model',req.model);
    if (vendor && req.effort && /^[a-z]{2,10}$/.test(req.effort)) {
      if(key==='codex') args.push('-c',`model_reasoning_effort=${req.effort}`); else args.push('--effort',req.effort);
    }
  }
  // cmd expands %VAR% even inside quotes, and delayed expansion may expand !.
  // Refuse these and control/quote characters rather than silently running different text.
  const quote = (v:string) => {
    if (/[%"!^&|<>\u0000-\u001f]/.test(v)) throw Error('路径或参数含 Windows 控制台无法安全使用的字符');
    return '"'+v+'"';
  };
  try {
    const prefix:string[]=[];
    if (req.cwd) {
      const d=path.win32.resolve(req.cwd);
      if (!fs.statSync(d).isDirectory()) throw Error('工作目录不存在');
      prefix.push('cd /d '+quote(d));
    }
    const set = (name:string,value:string) => prefix.push('set '+quote(name+'='+value));
    let accDir: string | undefined;
    if(!upgrade && vendor && CONFIG_DIR_ENV[vendor]) {
      const dir = req.configDir ? path.win32.resolve(req.configDir.replace(/^~(?=$|[\\/])/, home)) : preferredAccount(vendor).configDir;
      set(CONFIG_DIR_ENV[vendor]!,dir);
      accDir = dir;
      if (action === 'login') { try { ensureAccountDir(dir); } catch { /* 建不了让 CLI 自己报 */ } }
    }
    if(launch.providerFile) set('ZCODE_BUILTIN_PROVIDER_CONFIG_FILE',launch.providerFile);
    const settings = accDir ? effectiveNet(agent, accDir) : hubAgentSettings(agent);
    if (settings.proxyMode === 'custom' && settings.proxyUrl) {
      const url = new URL(settings.proxyUrl);
      if (url.username || url.password) throw Error('此 Windows 控制台不能安全传递含凭据的代理，请在官方客户端中打开');
      for(const k of ['HTTPS_PROXY','HTTP_PROXY','ALL_PROXY']) set(k,settings.proxyUrl);
    } else if (settings.proxyMode === 'direct') {
      for(const k of ['HTTPS_PROXY','HTTP_PROXY','ALL_PROXY']) set(k,'');
    }
    const invocation=[launch.file,...launch.prefixArgs,...args].map(quote).join(' ');
    return {ok:true,command:[...prefix,invocation].join(' && ')+' & exit',title:a.def.displayName.en};
  } catch(err) { return {ok:false,error:err instanceof Error ? err.message : '不能生成控制台命令'}; }
}

export function consoleCommand(agent: string, req: { configDir?: string; action?: ConsoleAction; sessionId?: string; model?: string; effort?: string; cwd?: string; region?: 'cn' | 'global' }):{ ok: true; command: string; title: string } | { ok: false; error: string } {
  if (process.platform === 'win32') return windowsConsoleCommand(agent, req);
  /* C-22 一键升级: npm 装的那几家在控制台里跑 `npm i -g <包>@latest` (走这家的出口设置), 用户看得见过程 */
  if (req.action === 'upgrade') {
    const pkg = npmPackageOf(hubAgent(agent)?.install.command);
    if (!pkg) return { ok: false, error: '这一家不是 npm 装的, 在它自己的客户端里升级' };
    const env: string[] = [];
    const px = proxyPart(agent, env);
    return { ok: true, command: `${px}exec ${env.length ? `env ${env.join(' ')} ` : ''}npm i -g ${shq(`${pkg}@latest`)}`, title: OTHER[agent]?.title ?? agent };
  }
  const other = OTHER[agent];
  if (other) return otherCommand(agent, other, req);
  const vendor = vendorOfAgentId(agent);
  if (vendor !== 'claude' && vendor !== 'codex' && vendor !== 'antigravity') return { ok: false, error: '这一家没有控制台' };
  const bin = findInstall(vendor);
  if (!bin) return { ok: false, error: '本机没装' };
  const action: ConsoleAction = req.action ?? 'new';
  const id = req.sessionId && /^[\w-]{6,80}$/.test(req.sessionId) ? req.sessionId : undefined;
  const env: string[] = [];
  /* 账号: 一律显式给 (用户 shell 里可能 export 了别的目录, 不给就串到那个账号上) */
  const dir = req.configDir ? path.resolve(req.configDir.replace(/^~(?=$|\/)/, os.homedir())) : preferredAccount(vendor).configDir;
  const envName = CONFIG_DIR_ENV[vendor];
  if (envName) env.push(`${envName}=${tilde(dir)}`);
  /* 12-16 新账号目录还没建时 `codex login` 直接报「CODEX_HOME points to … does not exist」退出: 登录前先建好 */
  if (envName && action === 'login') { try { ensureAccountDir(dir); } catch { /* 建不了让 CLI 自己报 */ } }
  /* 出口: 跟 Hub 网络页一致 (账号单独设了就用账号的) */
  const px = proxyPart(agent === 'claude' ? 'claude_code' : agent, env, envName ? dir : undefined);
  const args = argsFor(vendor, action, id);
  if (!args) return { ok: false, error: '这一家的命令行不能退出登录, 在客户端里退' };
  if (req.model && /^[\w.:/@[\]-]{1,120}$/.test(req.model) && !isAuthAction(action)) args.push('--model', req.model);
  /* 推理强度: Codex 用 -c 覆盖配置; Claude / agy 有 --effort */
  if (req.effort && /^[a-z]{2,10}$/.test(req.effort) && !isAuthAction(action)) {
    if (vendor === 'codex') args.push('-c', `model_reasoning_effort=${req.effort}`);
    else args.push('--effort', req.effort);
  }
  const exe = path.basename(bin.path) === bin.path ? bin.path : (process.env.PATH ?? '').split(':').includes(path.dirname(bin.path)) ? path.basename(bin.path) : shq(bin.path);
  /* 别的目录 (恢复另一个工作区的会话 / 用户选的文件夹): 终端只能开在当前工作区里, 先 cd 过去 */
  let cd = '';
  if (req.cwd) {
    const d = path.resolve(req.cwd.replace(/^~(?=$|\/)/, os.homedir()));
    try { if (fs.statSync(d).isDirectory()) cd = `cd ${tilde(d)} && `; } catch { return { ok: false, error: `目录不在了: ${d}` }; }
  }
  /* exec: Agent 退出 = 这个终端结束, 控制台据此给「重开 / 接着上一次」(A-05), 不留一个空 shell */
  const command = `${cd}${px}exec ${env.length ? `env ${env.join(' ')} ` : ''}${[exe, ...args.map(shq)].join(' ')}`;
  const who = vendor === 'claude' ? 'Claude Code' : vendor === 'codex' ? 'Codex' : 'Antigravity';
  return { ok: true, command, title: who };
}

/** OpenCode / Pi / Kimi / DSH: 没有多账号目录, 只拼目录 + 出口 + 动作 + 模型 */
function otherCommand(agent: string, o: { key: string; command: string; title: string }, req: Parameters<typeof consoleCommand>[1]): ReturnType<typeof consoleCommand> {
  const action: ConsoleAction = req.action ?? 'new';
  const id = req.sessionId && /^[\w.-]{4,120}$/.test(req.sessionId) ? req.sessionId : undefined;
  const env: string[] = [];
  const px = proxyPart(agent, env);
  let args = argsFor(o.key, action, id);
  if (!args) return { ok: false, error: '这一家的命令行不能退出登录, 在客户端里退' };
  /* 11-27 ZCode 登录分国内 (智谱 bigmodel.cn) / 海外 (Z.ai): 点了哪个用哪个; 没说就跟客户端当前的区域, 再没有默认国内 */
  if (o.key === 'zcode' && action === 'login') args = ['login', (req.region ?? zcodeInfo().region ?? 'cn') === 'global' ? 'zai' : 'bigmodel'];
  if (req.model && /^[\w.:/@[\]-]{1,120}$/.test(req.model) && !isAuthAction(action) && o.key !== 'dsh') args.push('--model', req.model);
  let cd = '';
  if (req.cwd) {
    const d = path.resolve(req.cwd.replace(/^~(?=$|\/)/, os.homedir()));
    try { if (fs.statSync(d).isDirectory()) cd = `cd ${tilde(d)} && `; } catch { return { ok: false, error: `目录不在了: ${d}` }; }
  }
  /* ZCode: 命令是 App 里的 zcode.cjs (node 跑) + 服务商清单的环境变量 */
  let bin = o.command;
  if (o.key === 'zcode') {
    const z = zcodeCommand();
    if (!z) return { ok: false, error: '本机没装 ZCode App' };
    bin = z.command;
    env.push(...z.env);
  }
  const command = `${cd}${px}exec ${env.length ? `env ${env.join(' ')} ` : ''}${[bin, ...args.map(shq)].join(' ')}`;
  return { ok: true, command, title: o.title };
}
