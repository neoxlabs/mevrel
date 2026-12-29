/**
 * 成员还活着吗 —— 「在跑」不能只看账本里有没有收尾记录 (V-19 状态不撒谎)。
 *
 * 漏洞: 账本只在成员收尾时记 member_done。runtime 在 App 没退出的情况下没了 (切工作区换 runtime /
 * worker 崩了重建), 里面在跑的成员跟着死了, 却没人记收尾; 重启判据 (startedAt < 进程启动时刻) 又认不出 ——
 * 进程没重启。于是看板、药丸、侧栏的「N 个在跑」永远挂着, 8 分钟后变「卡住」, 也还算在跑。
 *
 * 做法: 派出成员的那个 runtime 每分钟给自己派出的、还在跑的成员 (和排队) 记一条 alive。
 * 别人 (主进程只读重放 / 换上来的新 runtime) 看到一个在跑的成员 TEAM_GONE_MS 没报过平安、也没任何动静,
 * 就照实标「中断」, 排队的直接拿掉。只在内存里判, 不往账本补写 —— 跟重启判据同一口径。
 */
import type { MemberView, TeamEvent, TeamView } from './teamLedger.js';

/** 报平安的间隔 (= 看门狗扫描周期) */
export const TEAM_ALIVE_EVERY_MS = 60_000;
/** 这么久没报平安、也没动静 = 派它的 runtime 已经不在了 (容忍连丢两次) */
export const TEAM_GONE_MS = 3 * TEAM_ALIVE_EVERY_MS;

/** 内存视图里这个成员最后一次「露面」: 开跑 / 动静 / 报平安取最晚 */
export function memberLastSeen(m: Pick<MemberView, 'startedAt' | 'lastActivityAt' | 'aliveAt'>): number {
  return Math.max(m.startedAt, m.lastActivityAt, m.aliveAt ?? 0);
}

/** 账本原始事件里这个成员最后一次露面 (内存视图可能是旧的: 别的 runtime 报的平安只在库里) */
export function memberLastSeenIn(events: TeamEvent[], memberId: string): number {
  let at = 0;
  for (const ev of events) {
    if (ev.memberId === memberId || (ev.kind === 'alive' && listHas(ev.data.members, memberId))) at = Math.max(at, ev.at);
  }
  return at;
}

/** 账本原始事件里这条排队最后一次露面 */
export function queueLastSeenIn(events: TeamEvent[], key: string): number {
  let at = 0;
  for (const ev of events) {
    const hit = ev.kind === 'alive' ? listHas(ev.data.queued, key) : (ev.kind === 'queued' || ev.kind === 'dequeued') && String(ev.data.key) === key;
    if (hit) at = Math.max(at, ev.at);
  }
  return at;
}

function listHas(list: unknown, id: string): boolean {
  return Array.isArray(list) && list.includes(id);
}

/**
 * 把「派它的 runtime 已经不在了」的成员标中断、排队拿掉。返回有没有改动。
 * @param owned 本 runtime 亲手派出的 (它们活没活本 runtime 自己最清楚, 不判)
 * @param events 给了就用账本原始事件复核 (视图可能早于别的 runtime 报的平安); 不给只看内存视图
 */
export function markGoneMembers(
  v: TeamView,
  now: number,
  owned: (kind: 'member' | 'queue', id: string) => boolean,
  events?: () => TeamEvent[],
): boolean {
  let changed = false;
  let loaded: TeamEvent[] | null = null;
  const evs = () => (loaded ??= events ? events() : []);
  for (const m of v.members.values()) {
    if (m.isLead || (m.status !== 'running' && m.status !== 'stalled') || owned('member', m.memberId)) continue;
    let seen = memberLastSeen(m);
    if (now - seen < TEAM_GONE_MS) continue;
    if (events) {
      seen = Math.max(seen, memberLastSeenIn(evs(), m.memberId));
      if (now - seen < TEAM_GONE_MS) continue;
    }
    m.status = 'interrupted';
    m.endedAt = seen;
    changed = true;
  }
  for (const [key, q] of v.queued) {
    if (owned('queue', key)) continue;
    let seen = Math.max(q.at, q.aliveAt ?? 0);
    if (now - seen < TEAM_GONE_MS) continue;
    if (events) {
      seen = Math.max(seen, queueLastSeenIn(evs(), key));
      if (now - seen < TEAM_GONE_MS) continue;
    }
    v.queued.delete(key);
    changed = true;
  }
  return changed;
}
