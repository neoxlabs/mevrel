import { DISTRIBUTION, type Distribution } from './distribution.js';

export type NetworkCategoryId =
  | 'account'
  | 'model-provider'
  | 'external-agent'
  | 'agent-tools'
  | 'plugin-store'
  | 'update-check'
  | 'crash-reports'
  | 'edge-probe'
  | 'relay';

type Copy = { zh: string; en: string };

export interface NetworkCategory {
  id: NetworkCategoryId;
  label: Copy;
  /** 什么时候会连 */
  when: Copy;
  /** 发出去的是哪类数据 */
  data: Copy;
  /** 目标主机 (官方服务写死的域名; 用户自己配置的写空, 页面上看最近记录) */
  hosts: string[];
  /**
   * 后台自己发起、关掉不影响你正在做的事 → 受「关闭所有可选连接」管。
   * false = 只在你操作时才连 (登录、发消息、打开插件页…), 总开关不管它, 页面上标「用时才连」。
   */
  optional: boolean;
  /** 这个发行版里根本没有这条连接 (开源版不连官方服务) */
  available: boolean;
  /** 没设置过时开还是关 */
  defaultOn: boolean;
  /** 关这一类会顺带关掉什么功能 (页面 ⓘ 里显示) */
  offEffect?: Copy;
}

const OFFICIAL_API = 'mevrel.com';
const OFFICIAL_GATEWAY = 'gateway.mevrel.com';
const OFFICIAL_DOWNLOADS = 'dl.mevrel.com';

/** 官方服务的域名后缀 —— 模型请求打到这里的算「账号与订阅」, 不算 BYOK 服务商 */
export const OFFICIAL_HOST_SUFFIXES = [OFFICIAL_API];

export function isOfficialHost(host: string): boolean {
  const h = host.toLowerCase();
  return OFFICIAL_HOST_SUFFIXES.some((s) => h === s || h.endsWith(`.${s}`));
}

/** 按发行版身份算出这一份登记表。导出成函数是为了单测能用开源版身份算一遍。 */
export function buildNetworkCategories(dist: Pick<Distribution, 'officialServices' | 'autoUpdate' | 'releasesRepo'>): NetworkCategory[] {
  const official = dist.officialServices;
  const githubRepo = dist.releasesRepo ? 'api.github.com' : null;
  return [
    {
      id: 'account',
      label: { zh: '账号与订阅', en: 'Account & subscription' },
      when: { zh: '登录、刷新登录、用订阅模型发消息', en: 'Signing in, refreshing the session, sending with subscription models' },
      data: { zh: '账号、设备标识、你发给订阅模型的消息', en: 'Account, device ID, messages you send to subscription models' },
      hosts: [OFFICIAL_API, OFFICIAL_GATEWAY],
      optional: false,
      available: true,
      defaultOn: true,
    },
    {
      id: 'model-provider',
      label: { zh: '模型服务商 (自带 Key)', en: 'Model providers (your own key)' },
      when: { zh: '用你自己配置的服务商发消息', en: 'Sending with a provider you configured' },
      data: { zh: '对话内容、工具结果、你的 API Key', en: 'Conversation, tool results, your API key' },
      hosts: [],
      optional: false,
      available: true,
      defaultOn: true,
    },
    {
      id: 'external-agent',
      label: { zh: '外部 Agent 命令行', en: 'External agent CLIs' },
      when: { zh: '把任务派给 Claude Code、Codex、Antigravity 等', en: 'Delegating to Claude Code, Codex, Antigravity and others' },
      data: { zh: '派出去的任务, 由该工具自己连它的服务', en: 'The delegated task; the tool connects to its own service' },
      hosts: [],
      optional: false,
      available: true,
      defaultOn: true,
    },
    {
      id: 'agent-tools',
      label: { zh: 'Agent 工具', en: 'Agent tools' },
      when: { zh: 'Agent 联网搜索、打开网页、调用远程 MCP、GitHub 集成', en: 'Web search, opening pages, remote MCP servers, GitHub integration' },
      data: { zh: '搜索词、网址、工具参数', en: 'Search terms, URLs, tool arguments' },
      hosts: [],
      optional: false,
      available: true,
      defaultOn: true,
    },
    {
      id: 'plugin-store',
      label: { zh: '插件市场', en: 'Plugin store' },
      when: { zh: '打开插件页、安装或更新插件', en: 'Opening the Plugins page, installing or updating plugins' },
      data: { zh: '搜索词、插件名和版本', en: 'Search terms, plugin names and versions' },
      hosts: [OFFICIAL_API],
      optional: false,
      available: true,
      defaultOn: true,
    },
    official || dist.autoUpdate
      ? {
        id: 'update-check',
        label: { zh: '检查更新', en: 'Update checks' },
        when: { zh: '启动 15 秒后, 之后每 6 小时', en: '15 seconds after launch, then every 6 hours' },
        data: { zh: '当前版本和系统类型', en: 'Current version and OS' },
        hosts: [OFFICIAL_DOWNLOADS],
        optional: true,
        available: dist.autoUpdate,
        defaultOn: true,
        offEffect: { zh: '不再自动下载新版, 可在「关于」里手动检查', en: 'No automatic downloads; check manually in About' },
      }
      : {
        id: 'update-check',
        label: { zh: '检查更新', en: 'Update checks' },
        when: { zh: '在「关于」里点检查更新', en: 'Clicking Check for updates in About' },
        data: { zh: '不发数据, 只读公开的发布页', en: 'Nothing; reads the public releases page' },
        hosts: githubRepo ? [githubRepo] : [],
        optional: false,
        available: true,
        defaultOn: true,
      },
    {
      id: 'crash-reports',
      label: { zh: '崩溃与卡顿报告', en: 'Crash & freeze reports' },
      when: { zh: '应用崩溃、窗口未响应、界面卡住超过 3 秒', en: 'When the app crashes, stops responding, or freezes over 3 seconds' },
      data: { zh: '错误信息和调用栈 (已去掉路径、密钥、IP、邮箱)、版本、系统类型', en: 'Error and stack trace (paths, keys, IPs, emails removed), version, OS' },
      hosts: [OFFICIAL_API],
      optional: true,
      available: official,
      defaultOn: true,
    },
    {
      id: 'edge-probe',
      label: { zh: '接入线路测速', en: 'Connection route test' },
      when: { zh: '启动时 (6 小时内测过就跳过), 之后每 2 分钟测一次当前线路', en: 'At launch (skipped if tested in the last 6 hours), then the current route every 2 minutes' },
      data: { zh: '不发数据, 只测连接耗时', en: 'Nothing; only measures connection time' },
      hosts: [OFFICIAL_API, OFFICIAL_GATEWAY],
      optional: true,
      available: official,
      defaultOn: true,
      offEffect: { zh: '沿用上次选的线路, 网络变化后不再自动换', en: 'Keeps the last chosen route; no automatic switching' },
    },
    {
      id: 'relay',
      label: { zh: '手机连接 (官方中继)', en: 'Phone link (official relay)' },
      when: { zh: '登录后: 在线状态常连, 每 4 分钟报一次设备, 会话变化时同步列表', en: 'While signed in: online status, device check-in every 4 minutes, session list sync' },
      data: { zh: '设备名、主机名、局域网地址、公钥、版本; 会话标题只传密文', en: 'Device name, host name, LAN address, public key, version; session titles end-to-end encrypted' },
      hosts: [OFFICIAL_API],
      optional: true,
      available: true,
      /* 开源版: 手机连接要用户自己打开 —— 登录了也不默认往官方报在线 / 设备 / 会话索引 */
      defaultOn: official,
      offEffect: { zh: '手机看不到这台电脑, 远程发消息不可用 (自建中继不受影响)', en: 'Your phone cannot see this computer (a self-hosted relay still works)' },
    },
  ];
}

export const NETWORK_CATEGORIES: NetworkCategory[] = buildNetworkCategories(DISTRIBUTION);

export function getNetworkCategory(id: NetworkCategoryId, list: NetworkCategory[] = NETWORK_CATEGORIES): NetworkCategory | undefined {
  return list.find((c) => c.id === id);
}

/* ── 闸门 ─────────────────────────────────────────────────────────────── */

export interface NetworkPrefs {
  /** 「关闭所有可选连接」总开关 */
  optionalOff?: boolean;
  /** 单项开关; 没写 = 用 defaultOn */
  allow?: Partial<Record<NetworkCategoryId, boolean>>;
}

export type NetworkCategoryStatus =
  | 'on'          // 后台连接, 开着
  | 'on-demand'   // 只在你操作时连
  | 'off'         // 你关的 (或开源版默认关)
  | 'master-off'  // 总开关关的
  | 'unavailable'; // 这个发行版没有

export interface NetworkCategoryState {
  allowed: boolean;
  status: NetworkCategoryStatus;
}

export function networkCategoryState(
  id: NetworkCategoryId,
  prefs: NetworkPrefs,
  list: NetworkCategory[] = NETWORK_CATEGORIES,
): NetworkCategoryState {
  const cat = getNetworkCategory(id, list);
  if (!cat || !cat.available) return { allowed: false, status: 'unavailable' };
  if (!cat.optional) return { allowed: true, status: 'on-demand' };
  if (prefs.optionalOff === true) return { allowed: false, status: 'master-off' };
  const own = prefs.allow?.[id];
  const on = typeof own === 'boolean' ? own : cat.defaultOn;
  return on ? { allowed: true, status: 'on' } : { allowed: false, status: 'off' };
}

/* ── 记录 ─────────────────────────────────────────────────────────────── */

export interface NetworkActivityRecord {
  /** 第一次 (这一组里) 的时间 */
  at: number;
  /** 最后一次的时间 */
  lastAt: number;
  category: NetworkCategoryId;
  /** 主机名; 外部 Agent 是命令名。不含路径和查询参数。 */
  host: string;
  /** 一分钟内同一类别同一主机合并成一条, 这里是次数 */
  count: number;
}

const RING_MAX = 200;
const MERGE_WINDOW_MS = 60_000;
const CHANNEL_NAME = 'neox:network-activity';

const ring: NetworkActivityRecord[] = [];

/** 从 URL / host / 命令名里取出主机部分。取不到就原样 (截断) 返回。 */
export function hostOf(target: string | URL): string {
  const raw = String(target ?? '').trim();
  if (!raw) return '';
  try {
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) return new URL(raw).hostname;
  } catch { /* 落到下面 */ }
  return raw.replace(/^\/+/, '').split(/[/?#]/)[0].slice(0, 120);
}

function push(category: NetworkCategoryId, host: string, at: number, count = 1): void {
  for (let i = ring.length - 1; i >= Math.max(0, ring.length - 20); i--) {
    const r = ring[i];
    if (r.category === category && r.host === host && at - r.lastAt <= MERGE_WINDOW_MS) {
      r.count += count;
      r.lastAt = Math.max(r.lastAt, at);
      return;
    }
  }
  ring.push({ at, lastAt: at, category, host, count });
  if (ring.length > RING_MAX) ring.splice(0, ring.length - RING_MAX);
}

type Channel = { postMessage(m: unknown): void; onmessage: ((e: { data: unknown }) => void) | null; unref?: () => void; close(): void };
let channel: Channel | null | undefined;

function getChannel(): Channel | null {
  if (channel !== undefined) return channel;
  channel = null;
  try {
    /* 只在 Node 里用 (worker ↔ 主线程); 渲染进程不走这里 */
    const isNode = typeof process !== 'undefined' && !!process.versions?.node;
    const BC = (globalThis as unknown as { BroadcastChannel?: new (name: string) => Channel }).BroadcastChannel;
    if (isNode && BC) {
      channel = new BC(CHANNEL_NAME);
      channel.unref?.();
    }
  } catch {
    channel = null;
  }
  return channel;
}

/**
 * 记一次对外连接。必须便宜、绝不抛: 调用点都在网络路径上。
 * 模型请求打到官方域名时归到「账号与订阅」。
 */
export function noteNetworkActivity(category: NetworkCategoryId, target: string | URL, at: number = Date.now()): void {
  try {
    const host = hostOf(target);
    if (!host) return;
    const cat: NetworkCategoryId = category === 'model-provider' && isOfficialHost(host) ? 'account' : category;
    push(cat, host, at);
    getChannel()?.postMessage({ t: 'note', category: cat, host, at });
  } catch { /* 记录失败不影响请求 */ }
}

let collecting = false;

/** 主线程调一次: 收 worker 线程发来的记录。重复调无副作用。 */
export function startNetworkActivityCollector(): void {
  if (collecting) return;
  const ch = getChannel();
  if (!ch) return;
  collecting = true;
  ch.onmessage = (e) => {
    const m = e?.data as { t?: string; category?: NetworkCategoryId; host?: string; at?: number } | undefined;
    if (!m || m.t !== 'note' || typeof m.host !== 'string' || !m.category) return;
    if (!getNetworkCategory(m.category)) return;
    push(m.category, m.host.slice(0, 120), typeof m.at === 'number' ? m.at : Date.now());
  };
}

/** 最近的连接记录, 新的在前。 */
export function recentNetworkActivity(limit = RING_MAX): NetworkActivityRecord[] {
  return ring.slice(-limit).reverse().map((r) => ({ ...r }));
}

/** 单测用 */
export function __resetNetworkActivity(): void {
  ring.length = 0;
}

/** 给 axios 实例挂一个请求拦截器: 每次请求记一笔 (模型服务商的四个客户端共用)。 */
export function tapAxiosNetworkActivity(
  client: { interceptors?: { request?: { use: (fn: (cfg: any) => any) => unknown } } },
  category: NetworkCategoryId,
): void {
  try {
    client.interceptors?.request?.use((cfg: { baseURL?: string; url?: string }) => {
      const url = cfg?.url && /^[a-z]+:\/\//i.test(cfg.url) ? cfg.url : (cfg?.baseURL ?? cfg?.url ?? '');
      noteNetworkActivity(category, url);
      return cfg;
    });
  } catch { /* 拿不到拦截器就不记 */ }
}
