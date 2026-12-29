
import * as fs from 'node:fs';
import * as path from 'node:path';
import { neoxHome } from '@mevrel/kernel/platform/neoxHome.js';
import { DISTRIBUTION } from '@mevrel/kernel/platform/distribution.js';
import { traceEgress } from './netProbe.js';
import { hubAgentSettings } from './settings.js';
import { denyCountries, isDeniedCountry, noteGateBlock } from '../director/networkGate.js';

export type EgressSeen = Record<string, { country: string; at: number }>;
export type EgressDrift = { was: string; now: string; wasAt: number };

const NOW_TTL = 5 * 60_000;
const fileOf = () => path.join(neoxHome('director'), 'egress-seen.json');

function load(file = fileOf()): EgressSeen {
  try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); return j && typeof j === 'object' ? j : {}; } catch { return {}; }
}
function save(s: EgressSeen, file = fileOf()): void {
  try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(s, null, 2), { mode: 0o600 }); } catch { /* 写不了就不提醒 */ }
}

/** 纯函数: 两个国家都知道且不同才算变了 */
export function driftOf(seen: { country: string; at: number } | undefined, now: string | null | undefined): EgressDrift | null {
  if (!seen?.country || !now) return null;
  return seen.country.toUpperCase() === now.toUpperCase() ? null : { was: seen.country.toUpperCase(), now: now.toUpperCase(), wasAt: seen.at };
}

type Deps = { trace?: typeof traceEgress; official?: boolean; file?: string; now?: () => number; passive?: boolean };
type Egress = { country: string | null; ip: string | null };
const current = new Map<string, Egress & { at: number }>();
const inflight = new Map<string, Promise<Egress | null>>();

async function measure(agentId: string, deps: Deps): Promise<Egress | null> {
  const running = inflight.get(agentId);
  if (running) return running;
  const p = (deps.trace ?? traceEgress)(agentId)
    .then((t) => { const e = { country: t.country, ip: t.ip }; current.set(agentId, { ...e, at: (deps.now ?? Date.now)() }); return e; })
    .catch(() => null)
    .finally(() => inflight.delete(agentId));
  inflight.set(agentId, p);
  return p;
}

export async function noteDispatchEgress(agentId: string, deps: Deps = {}): Promise<void> {
  if (!(deps.official ?? DISTRIBUTION.officialServices)) return;
  const country = (await measure(agentId, deps))?.country;
  if (!country) return;
  const s = load(deps.file);
  s[agentId] = { country, at: (deps.now ?? Date.now)() };
  save(s, deps.file);
}

export function seenEgress(agentId: string, deps: Deps = {}): { country: string; at: number } | null {
  return load(deps.file)[agentId] ?? null;
}
export async function freshEgress(agentId: string, deps: Deps = {}): Promise<{ country: string | null; ip: string | null } | null> {
  const c = current.get(agentId);
  if (c && (deps.now ?? Date.now)() - c.at < 60_000) return { country: c.country, ip: c.ip };
  return measure(agentId, deps);
}

/** 列表用: 不阻塞。passive=true 时仅读缓存，不主动触发后台外网探测 */
export function egressDrift(agentId: string, deps: Deps = {}): EgressDrift | null {
  if (!(deps.official ?? DISTRIBUTION.officialServices)) return null;
  const seen = load(deps.file)[agentId];
  if (!seen) return null;
  const c = current.get(agentId);
  if (!deps.passive && (!c || (deps.now ?? Date.now)() - c.at > NOW_TTL)) void measure(agentId, deps);
  return driftOf(seen, c?.country);
}

/**
 * F-07 期望出口国家闸 (比常用网络更严的一档): 这家设了 expectCountry 就在派活前看它**自己那条出口**的国家,
 * 不是这个国家 / 测不出来 → 直接挡下 (不问; 用户明确说过只从这里出去)。
 * 1 分钟内测过就用缓存, 免得连着派几个活每个都等一次 trace。返回 null = 放行。
 */
export async function expectedCountryGate(agentId: string, agentName: string, deps: Deps & { expect?: string; lockIp?: string; deny?: string[]; forUser?: boolean; logFile?: string } = {}): Promise<string | null> {
  const msg = await strictEgress(agentId, agentName, deps);
  /* L-05 挡下就记一笔 (网络页「最近一次拦截」) */
  if (msg) noteGateBlock({ agentId, why: msg.why, detail: msg.detail, kind: deps.forUser ? 'console' : 'dispatch' }, deps.logFile);
  return msg?.text ?? null;
}

type Block = { text: string; why: 'country' | 'ip' | 'deny'; detail: string };
async function strictEgress(agentId: string, agentName: string, deps: Deps & { expect?: string; lockIp?: string; deny?: string[]; forUser?: boolean }): Promise<Block | null> {
  if (!(deps.official ?? DISTRIBUTION.officialServices)) return null;
  const hs = deps.expect === undefined || deps.lockIp === undefined ? hubAgentSettings(agentId) : null;
  const want = (deps.expect ?? hs?.expectCountry)?.toUpperCase() || undefined;
  const lockIp = (deps.lockIp ?? hs?.lockIp) || undefined;
  /* L-06 禁止出口地区: 全局的, 每家都管 (防护开关关着也管) */
  const deny = deps.deny ?? denyCountries();
  if (!want && !lockIp && !deny.length) return null;
  const c = current.get(agentId);
  const e = c && (deps.now ?? Date.now)() - c.at < 60_000 ? c : await measure(agentId, deps);
  const country = e?.country?.toUpperCase() ?? null;
  /* 写给主对话的尾巴: 说清楚是防护挡的 (不是网络断了), 没换之前重派也一样 —— 主 Agent 别白重试, 直接告诉用户 */
  const tail = (fix: string) => `这是 Mevrel 出口防护挡下的, 不是网络故障; ${fix}之前重派也会被挡。请用户去 Agent Hub → ${agentName} → 网络 看一下。`;

  /* ① 禁止地区 (测不出国家时只要设了禁止名单也挡: 宁可不连) */
  if (isDeniedCountry(country, deny)) {
    const detail = country ? `出口 ${country} (禁止地区)` : '测不出出口国家';
    if (deps.forUser) {
      return {
        why: 'deny', detail,
        text: country ? `${agentName} 现在从 ${country} 出去, 这是你设的禁止出口地区, 没有连接。换一个出口 (代理) 再试。`
          : `测不出 ${agentName} 现在的出口国家, 你设了禁止出口地区, 为稳妥没有连接。到「网络」里测一下。`,
      };
    }
    return {
      why: 'deny', detail,
      text: country ? `${agentName} 这次没派: 它现在从 ${country} 出去, 这是用户设的禁止出口地区, 一个请求都没发。${tail('出口换走')}`
        : `${agentName} 这次没派: 测不出出口国家, 用户设了禁止出口地区, 为稳妥一个请求都没发。${tail('能测出出口')}`,
    };
  }
  /* ② L-04 锁定出口 IP (精确到 IP, 换了就挡) */
  if (lockIp) {
    const ip = e?.ip ?? null;
    if (ip !== lockIp) {
      const detail = ip ? `${lockIp} → ${ip}` : '测不出出口 IP';
      if (deps.forUser) {
        return {
          why: 'ip', detail,
          text: ip ? `${agentName} 的出口 IP 变了 (锁定的是 ${lockIp}, 现在是 ${ip}), 先不启动。确认没问题就到「网络」里重新锁定。`
            : `测不出 ${agentName} 现在的出口 IP (锁定的是 ${lockIp}), 先不启动。到「网络」里测一下。`,
        };
      }
      return {
        why: 'ip', detail,
        text: ip ? `${agentName} 这次没派: 出口 IP 变了 (用户锁定的是 ${lockIp}, 现在是 ${ip})。${tail('出口 IP 换回来')}`
          : `${agentName} 这次没派: 测不出出口 IP (用户锁定了 ${lockIp}), 为稳妥先挡下。${tail('能测出出口 IP')}`,
      };
    }
  }
  /* ③ F-07 期望出口国家 */
  if (!want || country === want) return null;
  const detail = country ? `${country} → 只从 ${want}` : `测不出国家 (只从 ${want})`;
  /* L-03 控制台里直接给用户看的: 不写「请用户…」 */
  if (deps.forUser) {
    return {
      why: 'country', detail,
      text: country ? `${agentName} 现在从 ${country} 出去, 你设了只从 ${want} 出去。到「网络」里换出口, 或改「只从这里出去」。`
        : `测不出 ${agentName} 现在的出口国家 (你设了只从 ${want} 出去), 先不启动。到「网络」里测一下。`,
    };
  }
  return {
    why: 'country', detail,
    text: country ? `${agentName} 这次没派: 它现在从 ${country} 出去, 用户设了只从 ${want} 出去。${tail('出口换过去')}`
      : `${agentName} 这次没派: 测不出它的出口国家 (用户设了只从 ${want} 出去), 为稳妥先挡下。${tail('能测出出口')}`,
  };
}

/**
 * L-12 列表用 (不阻塞): 手上 5 分钟内的出口国家在不在禁止地区; passive=true 时仅读缓存，不主动触发后台探测。
 * 没设禁止名单就什么都不测。
 */
export function peekEgressDenied(agentId: string, deps: Deps & { deny?: string[] } = {}): string | null {
  if (!(deps.official ?? DISTRIBUTION.officialServices)) return null;
  const deny = deps.deny ?? denyCountries();
  if (!deny.length) return null;
  const c = current.get(agentId);
  if (!c || (deps.now ?? Date.now)() - c.at > NOW_TTL) {
    if (!deps.passive) void measure(agentId, deps);
    return null;
  }
  return isDeniedCountry(c.country, deny) ? (c.country?.toUpperCase() ?? '??') : null;
}

/** L-06 这家现在的出口在不在禁止地区 (测速 / 额度这些「我们自己去连」的地方用); 在 → 返回国家码, 不在 / 没设 → null */
export async function egressDenied(agentId: string, deps: Deps & { deny?: string[] } = {}): Promise<string | null> {
  if (!(deps.official ?? DISTRIBUTION.officialServices)) return null;
  const deny = deps.deny ?? denyCountries();
  if (!deny.length) return null;
  const c = current.get(agentId);
  const e = c && (deps.now ?? Date.now)() - c.at < 60_000 ? c : await measure(agentId, deps);
  const country = e?.country?.toUpperCase() ?? null;
  /* 测不出 = 当它在禁止地区 (宁可不连) */
  return isDeniedCountry(country, deny) ? (country ?? '??') : null;
}

export function __resetEgressWatch(): void { current.clear(); inflight.clear(); }
