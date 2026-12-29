/**
 * 常用网络闸 (D-01 / D-02 / D-03) —— 对各家订阅账号做任何事 (派任务 / 登录续期 / 查账号状态) 之前,
 * 先看是不是用户常用的网络。换了机场 / 出国 / 陌生 Wi-Fi → 先拦下问一次「这是你的网络吗」。
 *
 * 为什么: 平台风控会把「同一个订阅账号频繁换出口 IP / 跨国」判成共享或异常, 轻则验证、重则封号。
 * 这层保护的是用户的订阅账号, 不是我们自己。
 *
 * 指纹 (用户定 11-25, 方案 A):
 *   · 商业版 (officialServices): 问一次我们自己的 Cloudflare 节点 /cdn-cgi/trace 拿出口 IP 和国家,
 *     取 IPv4 /24 或 IPv6 /48 网段 + 国家做指纹 (家宽 IP 会变, 网段和国家基本不变)。
 *   · 开源版: 不出网 —— 本机默认网关 + 网关 MAC + Wi-Fi 名。
 *   只存加盐哈希, 只存本机 (~/.neox/director/networks.json), 不存明文 IP / Wi-Fi 名。
 *
 * 第一次用 (没有任何常用网络) 自动把当前网络记为常用 —— 不能一上来就拦。
 */

import { createHash, randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { neoxHome } from '@mevrel/kernel/platform/neoxHome.js';
import { DISTRIBUTION } from '@mevrel/kernel/platform/distribution.js';

const pexec = promisify(execFile);

export type GateAction = 'dispatch' | 'login' | 'account' | 'quota';

export type NetworkFingerprint = {
  /** 本机网络特征的哈希 (网关 + 网关 MAC + Wi-Fi 名); 拿不到为 null */
  local: string | null;
  /** 出口网段 + 国家的哈希 (只有商业版有) */
  egress: string | null;
  /** 给人看的一句 (不含明文 IP): 「Wi-Fi · 国家 US」 */
  label: string;
};

/** label = 自动起的 (「Wi-Fi · 出口 US」); name = 用户改的 (「家」/「公司」), 清空就回到自动的 (F-05) */
export type TrustedNetwork = { id: string; local: string | null; egress: string | null; label: string; name?: string; addedAt: number; lastSeenAt: number };

/** denyCountries: L-06 用户设的禁止出口地区 (两位国家码), 出口在这些地方一律不连 (派活 / 控制台 / 测速 / 额度都不去) */
type Store = { salt: string; enabled: boolean; trusted: TrustedNetwork[]; denyCountries?: string[] };

export type GateVerdict =
  | { verdict: 'allow'; reason: 'trusted' | 'first-network' | 'disabled' | 'no-fingerprint' }
  | { verdict: 'ask'; current: NetworkFingerprint; message: string };

const storeFile = () => path.join(neoxHome('director'), 'networks.json');

function loadStore(file = storeFile()): Store {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<Store>;
    if (raw && typeof raw.salt === 'string') {
      return {
        salt: raw.salt, enabled: raw.enabled !== false, trusted: Array.isArray(raw.trusted) ? raw.trusted : [],
        ...(Array.isArray(raw.denyCountries) ? { denyCountries: cleanCountries(raw.denyCountries) } : {}),
      };
    }
  } catch { /* 没有就新建 */ }
  return { salt: randomBytes(16).toString('hex'), enabled: true, trusted: [] };
}

const cleanCountries = (xs: unknown[]): string[] =>
  [...new Set(xs.filter((x): x is string => typeof x === 'string' && /^[a-z]{2}$/i.test(x.trim())).map((x) => x.trim().toUpperCase()))].slice(0, 60);

/**
 * L-06 禁止出口地区: 防护关着也照样生效 (这是用户明确划的红线, 不是「问一下」那一档)。
 * 读不到 / 没设 = 空。
 */
/**
 * L-06 这个出口国家算不算「禁止」(纯函数, 闸 / 测速 / 额度三处共用一个规则):
 *   没设名单 → 不禁止; 设了名单: 在名单里 → 禁止; 测不出国家 → 也禁止 (宁可不连)。
 */
export function isDeniedCountry(country: string | null | undefined, deny: readonly string[]): boolean {
  if (!deny.length) return false;
  const c = country?.trim().toUpperCase();
  return !c || deny.includes(c);
}

export function denyCountries(file = storeFile()): string[] {
  return loadStore(file).denyCountries ?? [];
}
export function setDenyCountries(list: unknown[], file = storeFile()): string[] {
  const s = loadStore(file);
  s.denyCountries = cleanCountries(list);
  saveStore(s, file);
  return s.denyCountries;
}

function saveStore(s: Store, file = storeFile()): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(s, null, 2), { mode: 0o600 });
}

const hash = (salt: string, v: string) => createHash('sha256').update(`${salt}\n${v}`).digest('hex').slice(0, 24);

/* ── 采集 ─────────────────────────────────────────────────────────────── */

export type RawNetwork = { gateway?: string; gatewayMac?: string; ssid?: string; egressPrefix?: string; country?: string };

/** IPv4 → /24, IPv6 → /48 */
export function egressPrefix(ip: string): string | undefined {
  const v4 = ip.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.\d{1,3}$/);
  if (v4) return `${v4[1]}.${v4[2]}.${v4[3]}.0/24`;
  if (ip.includes(':')) return `${ip.split(':').slice(0, 3).join(':')}::/48`;
  return undefined;
}

/** Cloudflare trace 的 key=value 文本 → ip / loc */
export function parseTrace(text: string): { ip?: string; loc?: string } {
  const out: Record<string, string> = {};
  for (const line of text.split('\n')) { const i = line.indexOf('='); if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim(); }
  return { ip: out.ip, loc: out.loc };
}

async function run(cmd: string, args: string[]): Promise<string> {
  try { return (await pexec(cmd, args, { timeout: 3000, windowsHide: true })).stdout; } catch { return ''; }
}

/** 本机网络特征, 不出网 */
export async function readLocalNetwork(platform = process.platform): Promise<RawNetwork> {
  const r: RawNetwork = {};
  if (platform === 'darwin') {
    const route = await run('route', ['-n', 'get', 'default']);
    r.gateway = route.match(/gateway:\s*(\S+)/)?.[1];
    const iface = route.match(/interface:\s*(\S+)/)?.[1];
    if (iface) r.ssid = (await run('ipconfig', ['getsummary', iface])).match(/\n\s*SSID\s*:\s*(.+)/)?.[1]?.trim();
  } else if (platform === 'win32') {
    r.gateway = (await run('powershell', ['-NoProfile', '-Command', '(Get-NetRoute -DestinationPrefix 0.0.0.0/0 | Sort-Object RouteMetric | Select-Object -First 1).NextHop'])).trim() || undefined;
    r.ssid = (await run('netsh', ['wlan', 'show', 'interfaces'])).match(/^\s*SSID\s*:\s*(.+)$/m)?.[1]?.trim();
  } else {
    r.gateway = (await run('ip', ['route', 'show', 'default'])).match(/via\s+(\S+)/)?.[1];
  }
  if (r.gateway) {
    const arp = await run('arp', ['-n', r.gateway]);
    r.gatewayMac = arp.match(/([0-9a-f]{1,2}(?::[0-9a-f]{1,2}){5})/i)?.[1]?.toLowerCase();
  }
  return r;
}

/** 商业版: 问自家 Cloudflare 节点一次出口 IP 和国家 (开源版不调用) */
export async function readEgress(fetchImpl: typeof fetch = fetch): Promise<Pick<RawNetwork, 'egressPrefix' | 'country'>> {
  try {
    const res = await fetchImpl('https://mevrel.com/cdn-cgi/trace', { signal: AbortSignal.timeout(4000) });
    const t = parseTrace(await res.text());
    return { egressPrefix: t.ip ? egressPrefix(t.ip) : undefined, country: t.loc };
  } catch {
    return {};
  }
}

export function fingerprintOf(raw: RawNetwork, salt: string): NetworkFingerprint {
  const localParts = [raw.gateway, raw.gatewayMac, raw.ssid].filter(Boolean);
  const local = localParts.length ? hash(salt, `local|${raw.gateway ?? ''}|${raw.gatewayMac ?? ''}|${raw.ssid ?? ''}`) : null;
  const egress = raw.egressPrefix || raw.country ? hash(salt, `egress|${raw.egressPrefix ?? ''}|${raw.country ?? ''}`) : null;
  const label = [raw.ssid ? 'Wi-Fi' : raw.gateway ? '有线 / 热点' : null, raw.country ? `出口 ${raw.country}` : null].filter(Boolean).join(' · ') || '当前网络';
  return { local, egress, label };
}

/* ── 判定 ─────────────────────────────────────────────────────────────── */

/**
 * 有出口指纹 (商业版) 时以出口为准 —— 风控看的就是出口; 只有本机指纹 (开源版) 时看本机。
 * 两边都拿不到 (断网 / 命令都失败) 不拦: 拦了用户也没法确认, 而且这时请求本来就发不出去。
 */
export function decide(fp: NetworkFingerprint, store: Pick<Store, 'enabled' | 'trusted'>): GateVerdict {
  if (!store.enabled) return { verdict: 'allow', reason: 'disabled' };
  if (!fp.local && !fp.egress) return { verdict: 'allow', reason: 'no-fingerprint' };
  if (!store.trusted.length) return { verdict: 'allow', reason: 'first-network' };
  const known = store.trusted.some((t) => (fp.egress ? t.egress === fp.egress : t.local !== null && t.local === fp.local));
  if (known) return { verdict: 'allow', reason: 'trusted' };
  return {
    verdict: 'ask',
    current: fp,
    message: `你现在用的不是平时那个网络 (${fp.label})。各家订阅换网络频繁容易被风控, 确认是你自己的网络再继续。`,
  };
}

/* ── 对外 ─────────────────────────────────────────────────────────────── */

let cache: { at: number; fp: NetworkFingerprint } | null = null;
const CACHE_MS = 60_000;

/** logFile: L-05 拦截记录 (测试给临时文件) */
export type GateDeps = { readLocal?: typeof readLocalNetwork; readEgress?: typeof readEgress; officialServices?: boolean; file?: string; logFile?: string; now?: () => number };

/* ── L-05 拦截记录: 网络页顶上「最近一次拦截」用; 只留最近 20 条, 只存本机 ── */

export type GateBlockLog = {
  at: number; agentId: string;
  /** network = 不是常用网络; country = 不是期望出口国家; ip = 出口 IP 跟锁定的不一样; deny = 出口在禁止地区 */
  why: 'network' | 'country' | 'ip' | 'deny';
  /** 一句给人看的 (「Wi-Fi · 出口 US」「US → 只从 JP」「1.2.3.4 → 5.6.7.8」) */
  detail: string;
  kind: 'dispatch' | 'console';
};
const logFileOf = () => path.join(neoxHome('director'), 'gate-log.json');

export function noteGateBlock(e: Omit<GateBlockLog, 'at'> & { at?: number }, file = logFileOf()): void {
  try {
    const all = recentGateBlocks(20, file);
    all.unshift({ ...e, at: e.at ?? Date.now(), detail: e.detail.slice(0, 120) });
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(all.slice(0, 20)), { mode: 0o600 });
  } catch { /* 记不下不影响拦截本身 */ }
}

export function recentGateBlocks(n = 5, file = logFileOf()): GateBlockLog[] {
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    return (Array.isArray(j) ? j : []).filter((x): x is GateBlockLog => !!x && typeof x.at === 'number' && typeof x.agentId === 'string').slice(0, n);
  } catch { return []; }
}

async function currentFingerprint(salt: string, deps: GateDeps): Promise<NetworkFingerprint> {
  const now = (deps.now ?? Date.now)();
  if (cache && now - cache.at < CACHE_MS && !deps.readLocal) return cache.fp;
  const local = await (deps.readLocal ?? readLocalNetwork)();
  const official = deps.officialServices ?? DISTRIBUTION.officialServices;
  const egress = official ? await (deps.readEgress ?? readEgress)() : {};
  const fp = fingerprintOf({ ...local, ...egress }, salt);
  cache = { at: now, fp };
  return fp;
}

/** 闸: 派任务 / 登录 / 账号 / 额度相关动作前调用。第一次自动把当前网络记为常用 */
export async function checkNetworkGate(_action: GateAction, deps: GateDeps = {}): Promise<GateVerdict> {
  const file = deps.file ?? storeFile();
  const store = loadStore(file);
  const fp = await currentFingerprint(store.salt, deps);
  const v = decide(fp, store);
  const now = (deps.now ?? Date.now)();
  if (v.verdict === 'allow' && (v.reason === 'first-network' || v.reason === 'trusted')) {
    if (v.reason === 'first-network') store.trusted.push({ id: `net-${now}-${randomBytes(3).toString('hex')}`, local: fp.local, egress: fp.egress, label: fp.label, addedAt: now, lastSeenAt: now });
    else for (const t of store.trusted) if ((fp.egress && t.egress === fp.egress) || (!fp.egress && t.local === fp.local)) t.lastSeenAt = now;
    saveStore(store, file);
  }
  return v;
}

/** 用户点「是我的网络」→ 记为常用 */
export async function trustCurrentNetwork(deps: GateDeps = {}): Promise<TrustedNetwork> {
  const file = deps.file ?? storeFile();
  const store = loadStore(file);
  const fp = await currentFingerprint(store.salt, { ...deps });
  const now = (deps.now ?? Date.now)();
  const entry: TrustedNetwork = { id: `net-${now}-${randomBytes(3).toString('hex')}`, local: fp.local, egress: fp.egress, label: fp.label, addedAt: now, lastSeenAt: now };
  store.trusted.push(entry);
  saveStore(store, file);
  return entry;
}

/** D-03: 设置里看 / 删常用网络, 开关闸 */
export function listTrustedNetworks(file = storeFile()): { enabled: boolean; trusted: TrustedNetwork[]; denyCountries: string[] } {
  const s = loadStore(file);
  return { enabled: s.enabled, trusted: s.trusted, denyCountries: s.denyCountries ?? [] };
}
export function removeTrustedNetwork(id: string, file = storeFile()): void {
  const s = loadStore(file);
  s.trusted = s.trusted.filter((t) => t.id !== id);
  saveStore(s, file);
}
/** F-05 常用网络改名 (家 / 公司); 空 = 用回自动的名字。最多 24 个字 */
export function renameTrustedNetwork(id: string, name: string, file = storeFile()): boolean {
  const s = loadStore(file);
  const t = s.trusted.find((x) => x.id === id);
  if (!t) return false;
  const v = name.replace(/\s+/g, ' ').trim().slice(0, 24);
  if (v) t.name = v; else delete t.name;
  saveStore(s, file);
  return true;
}
export function setNetworkGateEnabled(enabled: boolean, file = storeFile()): void {
  const s = loadStore(file);
  s.enabled = enabled;
  saveStore(s, file);
}

export function __resetGateCache(): void { cache = null; }

/**
 * 派活前用: 只管走订阅的 (API Key / 自建接口不涉及账号风控)。Antigravity 只有 Google 账号登录一种, 一律算订阅。
 * 返回 null = 放行; 字符串 = 拦下, 给用户看的话。
 */
export async function subscriptionNetworkGate(
  agentId: string, accountKind: string | undefined, action: GateAction = 'dispatch', deps: GateDeps & { waitMs?: number } = {},
  ctx: { sessionId?: string; task?: string; cwd?: string; signal?: AbortSignal; kind?: 'dispatch' | 'console' } = {},
): Promise<string | null> {
  const isSub = accountKind === 'subscription' || agentId === 'antigravity' || agentId === 'agy';
  if (!isSub) return null;
  const v = await checkNetworkGate(action, deps).catch(() => null);
  if (!v || v.verdict !== 'ask') return null;
  const refused = `${v.message} 在 Agent Hub → 网络 里点「是我的网络」, 或在对话里说一声「这是我的网络」。`;
  const logBlock = () => noteGateBlock({ agentId, why: 'network', detail: v.current.label, kind: ctx.kind ?? 'dispatch' }, deps.logFile);
  if (!blockedListeners.size) { logBlock(); return refused; }
  const id = `gate-${Date.now()}-${randomBytes(3).toString('hex')}`;
  const task = ctx.task ? ctx.task.replace(/\s+/g, ' ').trim().slice(0, 80) : undefined;
  const decision = new Promise<GateDecision>((resolve) => {
    const timer = setTimeout(() => settle(id, 'timeout'), deps.waitMs ?? GATE_WAIT_MS);
    pending.set(id, { resolve, timer });
  });
  ctx.signal?.addEventListener('abort', () => settle(id, 'deny'), { once: true });
  for (const fn of blockedListeners) {
    try { fn({ id, agentId, label: v.current.label, message: v.message, sessionId: ctx.sessionId, task, cwd: ctx.cwd, waitMs: deps.waitMs ?? GATE_WAIT_MS, kind: ctx.kind ?? 'dispatch' }); } catch { /* 界面没开 */ }
  }
  /* 用户点了「是我的网络」: 记常用在 decideGate 里已经做了 → 放行; 别的都按挡下 (记一笔) */
  if ((await decision) === 'trust') return null;
  logBlock();
  return refused;
}

export type GateDecision = 'trust' | 'deny' | 'timeout';
/** kind: dispatch = 团队派活; console = 用户在控制台里启动 / 登录 (弹窗文案不同) */
export type GateBlocked = { id: string; agentId: string; label: string; message: string; sessionId?: string; task?: string; cwd?: string; waitMs: number; kind?: 'dispatch' | 'console' };
const GATE_WAIT_MS = 3 * 60_000;
const pending = new Map<string, { resolve: (d: GateDecision) => void; timer: ReturnType<typeof setTimeout> }>();
const blockedListeners = new Set<(e: GateBlocked) => void>();
const resolvedListeners = new Set<(ids: string[], d: GateDecision) => void>();

function settle(id: string, d: GateDecision): boolean {
  const p = pending.get(id);
  if (!p) return false;
  clearTimeout(p.timer);
  pending.delete(id);
  p.resolve(d);
  for (const fn of resolvedListeners) { try { fn([id], d); } catch { /* 忽略 */ } }
  return true;
}

/**
 * 界面回了话。trust: 先把当前网络记为常用, 再放行**所有**挂着的 (同一个网络, 一次确认全放);
 * deny: 只挡这一次。返回实际处理了几条。
 */
export async function decideGate(id: string, d: 'trust' | 'deny', deps: GateDeps = {}): Promise<number> {
  if (!pending.has(id)) return 0;
  if (d === 'deny') return settle(id, 'deny') ? 1 : 0;
  await trustCurrentNetwork(deps);
  let n = 0;
  for (const k of [...pending.keys()]) if (settle(k, 'trust')) n++;
  return n;
}

/** 派活被常用网络闸拦下时通知 (主进程转给界面弹窗) */
export function onGateBlocked(fn: (e: GateBlocked) => void): () => void {
  blockedListeners.add(fn);
  return () => { blockedListeners.delete(fn); };
}
/** 挂着的派活有了结果 (用户点了 / 超时) —— 别的窗口把同一个弹窗收掉 */
export function onGateResolved(fn: (ids: string[], d: GateDecision) => void): () => void {
  resolvedListeners.add(fn);
  return () => { resolvedListeners.delete(fn); };
}

/* ── D-12 异常并发提醒 ─────────────────────────────────────────────────── */

const starts = new Map<string, number[]>();

/** 同一账号短时间内起太多次 → 提醒风控风险 (默认 10 分钟内超过 6 次) */
export function noteRunStart(accountId: string, now = Date.now(), limit = 6, windowMs = 10 * 60_000): string | null {
  const arr = (starts.get(accountId) ?? []).filter((t) => now - t < windowMs);
  arr.push(now);
  starts.set(accountId, arr);
  return arr.length > limit ? `同一个账号 ${Math.round(windowMs / 60_000)} 分钟内已经起了 ${arr.length} 次, 短时间大量并发容易触发平台风控。` : null;
}
export function __resetRunStarts(): void { starts.clear(); accountUses.clear(); warnedRotation.clear(); }

/* E-07 多账号轮换: 同一家短时间内换着账号派活 (典型的号池 / 绕额度做法) → 提醒一次 */
const accountUses = new Map<string, Array<{ id: string; at: number }>>();
const warnedRotation = new Map<string, number>();
export function noteAccountUse(vendor: string, accountId: string, now = Date.now(), windowMs = 30 * 60_000): string | null {
  const arr = (accountUses.get(vendor) ?? []).filter((u) => now - u.at < windowMs);
  arr.push({ id: accountId, at: now });
  accountUses.set(vendor, arr);
  const distinct = new Set(arr.map((u) => u.id)).size;
  if (distinct < 2) return null;
  /* 同一家一个窗口里只提醒一次, 别每派一次都说 */
  const last = warnedRotation.get(vendor);
  if (last !== undefined && now - last < windowMs) return null;
  warnedRotation.set(vendor, now);
  return `${Math.round(windowMs / 60_000)} 分钟内用了这家的 ${distinct} 个账号轮流派活 —— 平台会把多账号轮换当成绕额度, 容易被风控; 没必要的话固定一个账号。`;
}
