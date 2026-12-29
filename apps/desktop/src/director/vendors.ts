
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { neoxHome } from '@mevrel/kernel/platform/neoxHome.js';

export type DirectorVendor = 'codex' | 'claude' | 'antigravity' | 'opencode' | 'pi' | 'kimi' | 'cline' | 'droid';

export const DIRECTOR_VENDORS: readonly DirectorVendor[] = ['codex', 'claude', 'antigravity', 'opencode', 'pi', 'kimi', 'cline', 'droid'];

/** Agent Hub / 插件里的 agent id → 厂商 (Hub 用 claude_code / kimi_code 这种 id) */
const AGENT_ID_VENDOR: Record<string, DirectorVendor> = {
  codex: 'codex', claude_code: 'claude', claude: 'claude', antigravity: 'antigravity', agy: 'antigravity',
  opencode: 'opencode', pi: 'pi', kimi_code: 'kimi', kimi: 'kimi', cline: 'cline', droid: 'droid',
};
export function vendorOfAgentId(agentId: string): DirectorVendor | undefined {
  return AGENT_ID_VENDOR[agentId];
}

/** 各家用哪个环境变量换配置目录 (没有的 = 不支持多账号, 只有默认目录) */
export const CONFIG_DIR_ENV: Partial<Record<DirectorVendor, string>> = {
  codex: 'CODEX_HOME',
  claude: 'CLAUDE_CONFIG_DIR',
};

export type AgentAccount = {
  /** `${vendor}:${configDir}` (configDir 里的 home 写成 ~) */
  id: string;
  vendor: DirectorVendor;
  configDir: string;
  label?: string;
  /** 默认目录 (没设环境变量时 CLI 自己用的那个) */
  isDefault: boolean;
  /** 用户手选的套餐 id (识别失败时问的那一次) */
  planOverride?: string;
  preferred?: boolean;
  /**
   * G-03 派活专用的账号 (跟上面的默认分开: 手动开用 bnb3, 派活用 bnb1)。每家至多一个; 没设 = 派活也用默认账号。
   */
  dispatch?: boolean;
  /** 12-16 这个账号单独的网络出口 (不设 = 跟这家 Agent 的网络设置); proxyUrl 可能带密码, 只在主进程用, 不回界面 */
  proxyMode?: AccountProxyMode;
  proxyUrl?: string;
  /** 12-16 网页授权用哪个浏览器 (loginBrowser.ts 的选项 id); 不设 = 默认的隐私窗口 */
  loginBrowser?: string;
};

/** 账号级出口: direct = 直连; custom = proxyUrl。没有「跟系统」—— 不设就是跟 Agent 走 */
export type AccountProxyMode = 'direct' | 'custom';

const tildify = (p: string, home: string) => (p === home ? '~' : p.startsWith(`${home}${path.sep}`) ? `~${p.slice(home.length)}` : p);
const untildify = (p: string, home: string) => (p === '~' ? home : p.startsWith('~/') ? path.join(home, p.slice(2)) : p);

export function accountId(vendor: DirectorVendor, configDir: string, home = os.homedir()): string {
  return `${vendor}:${tildify(path.resolve(untildify(configDir, home)), home)}`;
}

/** CLI 自己默认用的配置目录 (尊重 CODEX_HOME / CLAUDE_CONFIG_DIR / XDG_CONFIG_HOME) */
export function defaultConfigDir(vendor: DirectorVendor, env: NodeJS.ProcessEnv = process.env, home = os.homedir()): string {
  const fromEnv = CONFIG_DIR_ENV[vendor] ? env[CONFIG_DIR_ENV[vendor]!] : undefined;
  if (fromEnv && fromEnv.trim()) return path.resolve(untildify(fromEnv.trim(), home));
  switch (vendor) {
    case 'codex': return path.join(home, '.codex');
    case 'claude': return path.join(home, '.claude');
    case 'antigravity': return path.join(home, '.gemini');
    case 'opencode': return path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'opencode');
    case 'pi': return path.join(home, '.pi', 'agent');
    case 'kimi': return path.join(home, '.kimi-code');
    case 'cline': return path.join(home, '.cline');
    case 'droid': return path.join(home, '.factory');
  }
}

/**
 * Claude Code 的 .claude.json 在哪: 设了 CLAUDE_CONFIG_DIR 就在那个目录里; 默认目录时在 home 下 (不在 ~/.claude 里)。
 */
export function claudeStateFile(configDir: string, home = os.homedir()): string {
  return path.resolve(configDir) === path.join(home, '.claude') ? path.join(home, '.claude.json') : path.join(configDir, '.claude.json');
}

/** 派活时把这个账号的配置目录交给 CLI 的环境变量 (默认目录也显式给, 免得继承来的环境指去别处) */
export function accountEnv(account: Pick<AgentAccount, 'vendor' | 'configDir'>): Record<string, string> {
  const key = CONFIG_DIR_ENV[account.vendor];
  return key ? { [key]: account.configDir } : {};
}

// ── 额外账号 (~/.neox/director/accounts.json) ─────────────────────────────

export type StoredAccount = {
  vendor: DirectorVendor; configDir: string; label?: string; planOverride?: string; preferred?: boolean; dispatch?: boolean;
  proxyMode?: AccountProxyMode; proxyUrl?: string; loginBrowser?: string;
};
type AccountsFile = { version: 1; accounts: StoredAccount[] };

const ACCOUNTS_FILE = () => neoxHome('director', 'accounts.json');

export function loadStoredAccounts(file = ACCOUNTS_FILE()): StoredAccount[] {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<AccountsFile>;
    return (Array.isArray(raw.accounts) ? raw.accounts : []).filter(
      (a): a is StoredAccount => !!a && DIRECTOR_VENDORS.includes(a.vendor) && typeof a.configDir === 'string' && !!a.configDir,
    );
  } catch {
    return [];
  }
}

export function saveStoredAccounts(accounts: StoredAccount[], file = ACCOUNTS_FILE()): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify({ version: 1, accounts } satisfies AccountsFile, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/** 加 / 改一个账号 (同 vendor + 目录视为同一个) */
export function upsertStoredAccount(next: StoredAccount, file = ACCOUNTS_FILE(), home = os.homedir()): StoredAccount[] {
  const id = accountId(next.vendor, next.configDir, home);
  const rest = loadStoredAccounts(file).filter((a) => accountId(a.vendor, a.configDir, home) !== id);
  const all = [...rest, next];
  saveStoredAccounts(all, file);
  return all;
}

/** 删一个用户加的账号 (只删登记, 不动它的配置目录 —— 里面有它的登录和会话, 用户可能还要) */
export function removeStoredAccount(vendor: DirectorVendor, id: string, file = ACCOUNTS_FILE(), home = os.homedir()): StoredAccount[] {
  const all = loadStoredAccounts(file).filter((a) => !(a.vendor === vendor && accountId(a.vendor, a.configDir, home) === id));
  saveStoredAccounts(all, file);
  return all;
}

/** G-06: 给某家再开一个账号目录 (~/.codex-2, ~/.claude-3 …), 第一个没被占用的编号; 只支持能换目录的家 */
export function nextAccountDir(vendor: DirectorVendor, home = os.homedir(), exists: (p: string) => boolean = fs.existsSync, taken: string[] = []): string | null {
  if (!CONFIG_DIR_ENV[vendor]) return null;
  const base = vendor === 'codex' ? '.codex' : vendor === 'claude' ? '.claude' : `.${vendor}`;
  for (let n = 2; n < 100; n++) {
    const p = path.join(home, `${base}-${n}`);
    if (!exists(p) && !taken.includes(p)) return p;
  }
  return null;
}

const discoverCache = new Map<string, { at: number; dirs: string[] }>();
export function discoverAccountDirs(vendor: DirectorVendor, home = os.homedir()): string[] {
  if (vendor !== 'codex' && vendor !== 'claude') return [];
  const key = `${vendor}:${home}`;
  const c = discoverCache.get(key);
  if (c && Date.now() - c.at < 10_000) return c.dirs;
  const re = vendor === 'codex' ? /^\.codex(-[\w.-]+)?$/ : /^\.claude(-[\w.-]+)?$/;
  let names: string[] = [];
  try { names = fs.readdirSync(home); } catch { /* 读不了家目录 */ }
  const dirs = names.filter((n) => re.test(n) && !/backup|bak/i.test(n)).sort().map((n) => path.join(home, n)).filter((dir) => {
    try {
      if (!fs.statSync(dir).isDirectory()) return false;
      if (vendor === 'codex') return fs.existsSync(path.join(dir, 'auth.json'));
      if (fs.existsSync(path.join(dir, '.credentials.json'))) return true;
      const state = claudeStateFile(dir, home);
      const st = fs.statSync(state);
      return st.size < 8 * 1024 * 1024 && fs.readFileSync(state, 'utf8').includes('"oauthAccount"');
    } catch { return false; }
  });
  discoverCache.set(key, { at: Date.now(), dirs });
  return dirs;
}

/** 某家的全部账号: 默认目录 + 本机发现的 + 用户加的 (去重; 套餐手选 / 默认账号从存储里取) */
export function listAccounts(
  vendor: DirectorVendor,
  opts: { env?: NodeJS.ProcessEnv; home?: string; stored?: StoredAccount[]; discover?: boolean } = {},
): AgentAccount[] {
  const home = opts.home ?? os.homedir();
  const stored = (opts.stored ?? loadStoredAccounts()).filter((a) => a.vendor === vendor);
  const defDir = defaultConfigDir(vendor, opts.env ?? process.env, home);
  const out = new Map<string, AgentAccount>();
  const defId = accountId(vendor, defDir, home);
  out.set(defId, { id: defId, vendor, configDir: defDir, isDefault: true });
  /* 测试传了 stored (造好的账号表) 时默认不扫真家目录 */
  if (opts.discover ?? opts.stored === undefined) {
    for (const dir of discoverAccountDirs(vendor, home)) {
      const id = accountId(vendor, dir, home);
      if (!out.has(id)) out.set(id, { id, vendor, configDir: dir, isDefault: false });
    }
  }
  for (const s of stored) {
    if (!CONFIG_DIR_ENV[vendor] && accountId(vendor, s.configDir, home) !== defId) continue; // 不支持换目录的家只有默认账号
    const dir = path.resolve(untildify(s.configDir, home));
    const id = accountId(vendor, dir, home);
    const prev = out.get(id);
    out.set(id, {
      id, vendor, configDir: dir, isDefault: prev?.isDefault ?? false,
      ...(s.label ? { label: s.label } : {}),
      ...(s.planOverride ? { planOverride: s.planOverride } : {}),
      ...(s.proxyMode === 'direct' || (s.proxyMode === 'custom' && s.proxyUrl) ? { proxyMode: s.proxyMode, ...(s.proxyMode === 'custom' ? { proxyUrl: s.proxyUrl } : {}) } : {}),
      ...(s.loginBrowser ? { loginBrowser: s.loginBrowser } : {}),
    });
  }
  const all = [...out.values()];
  const pref = stored.filter((s) => s.preferred).map((s) => accountId(vendor, s.configDir, home)).find((id) => out.has(id)) ?? defId;
  const disp = stored.filter((s) => s.dispatch).map((s) => accountId(vendor, s.configDir, home)).find((id) => out.has(id));
  for (const a of all) {
    a.preferred = a.id === pref;
    if (a.id === disp) a.dispatch = true;
  }
  return all;
}

/** G-03 派活用的账号: 设了派活专用的就用它, 没设 (或那个账号没了) = 默认账号 */
export function dispatchAccount(vendor: DirectorVendor, opts: Parameters<typeof listAccounts>[1] = {}): AgentAccount {
  const all = listAccounts(vendor, opts);
  return all.find((a) => a.dispatch) ?? all.find((a) => a.preferred) ?? all[0];
}

/** G-03 设 / 清派活专用账号 (id = null → 派活跟默认账号走)。只改登记, 不动配置目录 */
export function setDispatchAccount(vendor: DirectorVendor, id: string | null, file = ACCOUNTS_FILE(), home = os.homedir()): boolean {
  const target = id ? listAccounts(vendor, { home, stored: loadStoredAccounts(file), discover: true }).find((a) => a.id === id) : null;
  if (id && !target) return false;
  const strip = (s: StoredAccount): StoredAccount => (s.dispatch ? (({ dispatch: _d, ...rest }) => rest)(s) : s);
  const all = loadStoredAccounts(file).map((s) => (s.vendor === vendor ? strip(s) : s));
  if (target) {
    const i = all.findIndex((s) => s.vendor === vendor && accountId(vendor, s.configDir, home) === target.id);
    if (i >= 0) all[i] = { ...all[i], dispatch: true };
    else all.push({ vendor, configDir: target.configDir, dispatch: true });
  }
  saveStoredAccounts(all, file);
  return true;
}

/**
 * 12-16 账号目录要先在: `codex login` 见 CODEX_HOME 指向不存在的目录直接退出 (「CODEX_HOME points to … but that path does not exist」)。
 * 新建账号时就建好 (0700, 里面要放登录凭据), 登录前再兜一次。
 */
export function ensureAccountDir(configDir: string): void {
  fs.mkdirSync(configDir, { recursive: true, mode: 0o700 });
}

/** 改一个账号的登记 (出口 / 浏览器 …); 发现来的目录第一次改时顺带登记。undefined 的字段 = 清掉 */
export function patchStoredAccount(vendor: DirectorVendor, id: string, patch: Partial<Omit<StoredAccount, 'vendor' | 'configDir'>>, file = ACCOUNTS_FILE(), home = os.homedir()): boolean {
  const target = listAccounts(vendor, { home, stored: loadStoredAccounts(file), discover: true }).find((a) => a.id === id);
  if (!target) return false;
  const all = loadStoredAccounts(file);
  const i = all.findIndex((s) => s.vendor === vendor && accountId(vendor, s.configDir, home) === id);
  const merged: StoredAccount = { ...(i >= 0 ? all[i] : { vendor, configDir: target.configDir }), ...patch };
  for (const k of Object.keys(merged) as Array<keyof StoredAccount>) if (merged[k] === undefined) delete merged[k];
  if (i >= 0) all[i] = merged; else all.push(merged);
  saveStoredAccounts(all, file);
  return true;
}

/** 某个配置目录的登记 (没登记过 = undefined) */
export function storedAccountFor(vendor: DirectorVendor, configDir: string, file = ACCOUNTS_FILE(), home = os.homedir()): StoredAccount | undefined {
  const id = accountId(vendor, configDir, home);
  return loadStoredAccounts(file).find((s) => s.vendor === vendor && accountId(vendor, s.configDir, home) === id);
}

/** 这家 Neox 默认用的账号 (用户设过的; 没设 = CLI 自己的默认目录) */
export function preferredAccount(vendor: DirectorVendor, opts: Parameters<typeof listAccounts>[1] = {}): AgentAccount {
  const all = listAccounts(vendor, opts);
  return all.find((a) => a.preferred) ?? all[0];
}

/** 设默认账号 (只改登记, 不动任何配置目录); 发现来的目录第一次设时顺带登记进去 */
export function setPreferredAccount(vendor: DirectorVendor, id: string, file = ACCOUNTS_FILE(), home = os.homedir()): boolean {
  const target = listAccounts(vendor, { home, stored: loadStoredAccounts(file), discover: true }).find((a) => a.id === id);
  if (!target) return false;
  const all = loadStoredAccounts(file).map((s) => (s.vendor === vendor ? { ...s, preferred: undefined } : s));
  const i = all.findIndex((s) => s.vendor === vendor && accountId(vendor, s.configDir, home) === id);
  if (i >= 0) all[i] = { ...all[i], preferred: true };
  else all.push({ vendor, configDir: target.configDir, preferred: true });
  saveStoredAccounts(all.map((s) => (s.preferred ? s : (({ preferred: _p, ...rest }) => rest)(s))), file);
  return true;
}
