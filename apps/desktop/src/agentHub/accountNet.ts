
import * as path from 'node:path';
import { proxyEnv, type HubAgentSettings } from './catalog.js';
import { hubAgentSettings } from './settings.js';
import { CONFIG_DIR_ENV, accountEnv, listAccounts, preferredAccount, storedAccountFor, vendorOfAgentId, type AgentAccount, type DirectorVendor } from '../director/vendors.js';

export type NetSetting = Pick<HubAgentSettings, 'proxyMode' | 'proxyUrl'>;

/** 这个账号自己设的出口; 没设 = null (跟 Agent) */
export function accountNetOf(vendor: DirectorVendor, configDir: string): NetSetting | null {
  const s = storedAccountFor(vendor, configDir);
  if (s?.proxyMode === 'direct') return { proxyMode: 'direct' };
  if (s?.proxyMode === 'custom' && s.proxyUrl) return { proxyMode: 'custom', proxyUrl: s.proxyUrl };
  return null;
}

/**
 * 实际生效的出口。configDir 不给 = 这家的默认账号 (Neox 启动 / 派活默认用的那个)。
 * 不支持多账号的家 (没有配置目录变量) 只看 Agent 设置。
 */
export function effectiveNet(agentId: string, configDir?: string): NetSetting & { source: 'account' | 'agent' } {
  const vendor = vendorOfAgentId(agentId);
  if (vendor && CONFIG_DIR_ENV[vendor]) {
    const dir = configDir ? path.resolve(configDir) : preferredAccount(vendor).configDir;
    const own = accountNetOf(vendor, dir);
    if (own) return { ...own, source: 'account' };
  }
  const s = hubAgentSettings(agentId);
  return { proxyMode: s.proxyMode, proxyUrl: s.proxyUrl, source: 'agent' };
}

/**
 * 起 CLI 进程用的环境变量: 账号的配置目录 (非默认目录才给) + 账号自己的出口 (盖过 Agent 的那份)。
 * 值为 '' = 从继承的环境里删掉 (跟 proxyEnv 同一约定; 起进程前用 applyEnv 落实)。
 */
export function accountLaunchEnv(agentId: string, account: Pick<AgentAccount, 'vendor' | 'configDir' | 'isDefault'> | null): Record<string, string> {
  if (!account) return {};
  const own = accountNetOf(account.vendor, account.configDir);
  return { ...(account.isDefault ? {} : accountEnv(account)), ...(own ? proxyEnv(own) : {}) };
}

/**
 * 派活: 把账号 (仓库钉的 / 派活账号; null = CLI 默认目录那个号) 叠到 Hub 给的启动定义上。
 * hostEnv 里已经有 Agent 级出口, 账号自己设了就盖过去。
 */
export function withAccount<T extends { hostEnv?: Record<string, string> }>(agentId: string, live: T, pinned: AgentAccount | null): T {
  const vendor = vendorOfAgentId(agentId);
  if (!vendor || !CONFIG_DIR_ENV[vendor]) return live;
  const acc = pinned ?? listAccounts(vendor).find((a) => a.isDefault) ?? null;
  const extra = accountLaunchEnv(agentId, acc);
  return Object.keys(extra).length ? { ...live, hostEnv: { ...(live.hostEnv ?? {}), ...extra } } : live;
}

/** 完整出口变量 (Agent 的 + 账号覆盖), 给自己起进程的地方 (额度现查 / 登录 / Orch) 用 */
export function netEnv(agentId: string, configDir?: string): Record<string, string> {
  return proxyEnv(effectiveNet(agentId, configDir));
}

/** 把 extra 合进 base: '' 的键删掉 (直连 = 清掉继承来的代理变量) */
export function applyEnv(base: NodeJS.ProcessEnv, extra: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base };
  for (const [k, v] of Object.entries(extra)) {
    if (v === '') delete env[k]; else env[k] = v;
  }
  return env;
}

/** 浏览器用的代理 (Chromium --proxy-server): 直连 / 没设 → null; 带账号密码的 Chromium 收不了 → 'auth' */
export function browserProxyOf(net: NetSetting): string | null | 'auth' {
  if (net.proxyMode !== 'custom' || !net.proxyUrl) return null;
  try {
    const u = new URL(net.proxyUrl);
    if (u.username || u.password) return 'auth';
    /* socks5h (代理那头解析域名) Chromium 不认这个写法, 它的 socks5 本来就让代理解析 */
    return `${u.protocol.replace(/^socks5h:$/, 'socks5:').replace(/:$/, '')}://${u.host}`;
  } catch {
    return null;
  }
}
