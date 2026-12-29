/**
 * Agent Hub 设置 —— ~/.neox/agent-hub.json
 *
 *   主进程 (界面改) 和 Agent 运行时 (派活时读) 可能不在一个进程, 所以不走内存单例:
 *   读的一方按文件 mtime 缓存, 写完下一次派活就生效, 不用重启。
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { neoxHome } from '@mevrel/kernel/platform/neoxHome.js';
import type { HubAgentSettings } from './catalog.js';

export type HubSettingsFile = {
  version: 1;
  agents: Record<string, HubAgentSettings>;
};

const FILE = () => neoxHome('agent-hub.json');
let cache: { mtimeMs: number; ino: number; size: number; data: HubSettingsFile } | null = null;

const EMPTY = (): HubSettingsFile => ({ version: 1, agents: {} });
/** 代理地址里账号密码在界面上的样子 */
const MASK = '•••';

export function loadHubSettings(): HubSettingsFile {
  let st: fs.Stats;
  try { st = fs.statSync(FILE()); } catch { cache = null; return EMPTY(); }
  if (cache && cache.mtimeMs === st.mtimeMs && cache.ino === st.ino && cache.size === st.size) return cache.data;
  try {
    const raw = JSON.parse(fs.readFileSync(FILE(), 'utf8'));
    const data: HubSettingsFile = { version: 1, agents: raw && typeof raw.agents === 'object' && raw.agents ? raw.agents : {} };
    cache = { mtimeMs: st.mtimeMs, ino: st.ino, size: st.size, data };
    return data;
  } catch {
    /* 文件写坏了不能让派活整个挂掉: 当没设置 */
    return EMPTY();
  }
}

export function hubAgentSettings(id: string): HubAgentSettings {
  return loadHubSettings().agents[id] ?? {};
}

/** 给界面看的设置: 去掉密钥, 代理地址里的账号密码遮掉 */
export function publicSettings(s: HubAgentSettings): Omit<HubAgentSettings, 'apiKey' | 'quotaKey'> & { apiKeySet: boolean; quotaKeySet: boolean } {
  const { apiKey, quotaKey, ...rest } = s;
  let proxyUrl = rest.proxyUrl;
  if (proxyUrl) {
    /* 按字符串遮: URL.username = '•••' 会被编码成 %E2%80%A2…, 送回来时认不出是遮过的 */
    try { const u = new URL(proxyUrl); if (u.username || u.password) proxyUrl = proxyUrl.replace(/^([a-z0-9+.-]+:\/\/)[^@/]*@/i, `$1${MASK}@`); } catch { proxyUrl = undefined; }
  }
  return { ...rest, ...(proxyUrl ? { proxyUrl } : {}), apiKeySet: !!apiKey, quotaKeySet: !!quotaKey };
}

/** http / https / socks5 / socks5h + 主机 + 端口 (可带 user:pass@) */
export function isProxyUrl(u: string): boolean {
  try {
    const x = new URL(u);
    return /^(https?|socks5h?|socks4):$/.test(x.protocol) && !!x.hostname && !!x.port && Number(x.port) > 0 && Number(x.port) < 65536;
  } catch {
    return false;
  }
}

const clean = (s: HubAgentSettings): HubAgentSettings => {
  const out: HubAgentSettings = {};
  if (s.enabled === false) out.enabled = false;
  if (s.model?.trim()) out.model = s.model.trim().slice(0, 200);
  if (s.profile?.trim() && /^[\w.-]{1,64}$/.test(s.profile.trim())) out.profile = s.profile.trim();
  if (s.isolation === 'workspace' || s.isolation === 'worktree') out.isolation = s.isolation;
  if (s.apiBaseUrl?.trim() && /^https?:\/\/\S+$/i.test(s.apiBaseUrl.trim())) out.apiBaseUrl = s.apiBaseUrl.trim().replace(/\/+$/, '');
  if (s.apiKey?.trim()) out.apiKey = s.apiKey.trim().slice(0, 400);
  /* 额度专用凭据 (GLM plan key / OpenCode cookie): 可能很长, 单独放宽; 只给查额度用 */
  if (s.quotaKey?.trim()) out.quotaKey = s.quotaKey.trim().slice(0, 4000);
  if (s.quotaRegion === 'global' || s.quotaRegion === 'cn') out.quotaRegion = s.quotaRegion;
  if (s.effort?.trim() && /^[a-z]{2,12}$/.test(s.effort.trim())) out.effort = s.effort.trim();
  if (s.proxyMode === 'direct' || s.proxyMode === 'custom') out.proxyMode = s.proxyMode;
  if (s.proxyUrl?.trim() && isProxyUrl(s.proxyUrl.trim())) out.proxyUrl = s.proxyUrl.trim();
  /* 权限档 (V-24): 三选一; 传空串 = 跟会话 */
  if (s.permission === 'readonly' || s.permission === 'workspace' || s.permission === 'full') out.permission = s.permission;
  /* 调用上限: 1~16 的整数; 0 / 空 = 不限 */
  if (typeof s.maxSessions === 'number' && Number.isInteger(s.maxSessions) && s.maxSessions >= 1 && s.maxSessions <= 16) out.maxSessions = s.maxSessions;
  /* F-07 期望出口国家: 两位字母国家码, 存大写; 空 = 不限 */
  if (typeof s.expectCountry === 'string' && /^[a-z]{2}$/i.test(s.expectCountry.trim())) out.expectCountry = s.expectCountry.trim().toUpperCase();
  /* L-04 锁定出口 IP: 只收 IPv4 / IPv6 的样子; 空 = 不锁 */
  if (typeof s.lockIp === 'string' && /^(\d{1,3}(\.\d{1,3}){3}|[0-9a-f:]{3,45})$/i.test(s.lockIp.trim())) out.lockIp = s.lockIp.trim().toLowerCase();
  /* G-04 次数上限 / G-05 超时: 正整数, 越界就当没设 */
  const int = (v: unknown, lo: number, hi: number) => (typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi ? v : undefined);
  const ph = int(s.maxPerHour, 1, 500); if (ph) out.maxPerHour = ph;
  const pd = int(s.maxPerDay, 1, 5000); if (pd) out.maxPerDay = pd;
  const to = int(s.timeoutMin, 1, 600); if (to) out.timeoutMin = to;
  /* 11-28 晚 额度现查: 只认明确的 true, 默认关 */
  if (s.liveQuota === true) out.liveQuota = true;
  /* 选了自定义却没给能用的地址: 不留半截设置, 退回跟系统 */
  if (out.proxyMode === 'custom' && !out.proxyUrl) delete out.proxyMode;
  return out;
};

/**
 * DSH headless 没有 --model: 模型写进一个配置叠加层 (`dsh --patch`), 按模型名一份文件, 写过就复用。
 * 叠加层的目标 id 来自 `dsh --profile headless --dump-config` (11-15: agent-default-model, 默认 deepseek-flash)。
 */
export function modelPatchFile(agentId: string, model: string): string | undefined {
  if (agentId !== 'deepseek_harness' || !/^[\w./:-]{1,120}$/.test(model)) return undefined;
  const dir = neoxHome('agent-hub');
  const file = path.join(dir, `dsh-model-${model.replace(/[^\w.-]/g, '_')}.yml`);
  try {
    if (!fs.existsSync(file)) {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(file, `# Mevrel Agent Hub: DSH 派活用的模型\n- id: agent-default-model\n  config:\n    provider: deepseek-official\n    model: ${model}\n`);
    }
    return file;
  } catch {
    return undefined;
  }
}

/** 改一个 Agent 的设置 (只合并给了的字段; 传空串 = 清掉) */
export function saveHubAgentSettings(id: string, patch: HubAgentSettings): HubAgentSettings {
  const cur = loadHubSettings();
  /* 界面拿到的是遮过账号密码的代理地址: 送回来 (可能只改了端口) 时把存着的账号密码填回去, 不能丢 */
  if (patch.proxyUrl && /•|%E2%80%A2/i.test(patch.proxyUrl)) {
    const stored = cur.agents[id]?.proxyUrl ?? '';
    const cred = /^[a-z0-9+.-]+:\/\/([^@/]*)@/i.exec(stored)?.[1];
    if (cred) patch = { ...patch, proxyUrl: patch.proxyUrl.replace(/^([a-z0-9+.-]+:\/\/)[^@/]*@/i, `$1${cred}@`) };
    else { const { proxyUrl: _masked, ...rest } = patch; patch = rest; }
  }
  const next = clean({ ...(cur.agents[id] ?? {}), ...patch });
  const file: HubSettingsFile = { version: 1, agents: { ...cur.agents, [id]: next } };
  if (Object.keys(next).length === 0) delete file.agents[id];
  fs.mkdirSync(path.dirname(FILE()), { recursive: true });
  const tmp = `${FILE()}.tmp-${process.pid}`;
  /* 可能存了第三方接口的密钥: 只给自己读写 */
  fs.writeFileSync(tmp, JSON.stringify(file, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, FILE());
  try { fs.chmodSync(FILE(), 0o600); } catch { /* 权限改不了不影响保存 */ }
  cache = null;
  return next;
}
