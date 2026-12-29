/**
 * 输入框团队药丸 (I-12) 的纯数据: 一摞 logo 放谁、数字是几、每个成员用了多久。
 * 「在跑」只认 running / stalled —— 跑完 / 失败 / 被停 / 中断的立刻不算 (V-19 状态不撒谎)。
 */
import type { TeamBoardMember, TeamBoardSnapshot } from '../../state/teamBoardStore';
import { dotOf, type Dot } from './teamBoardDot';

export function isMemberLive(m: Pick<TeamBoardMember, 'status'>): boolean {
  return m.status === 'running' || m.status === 'stalled';
}

export interface PillStack {
  /** 摞在药丸上的 logo, 最前面的压在最上面 */
  items: Array<{ key: string; model?: string; dot: Dot }>;
  /** 药丸上的数字: 在跑的成员数 (0 = 不显示) */
  live: number;
  queued: number;
}

/** 在跑的排前 (新派的更前), 其次最近收尾的; 还没派人就摆分工里的模型 */
export function pillStack(board: TeamBoardSnapshot, max = 3): PillStack {
  const ms = [...board.members].sort((a, b) => Number(isMemberLive(b)) - Number(isMemberLive(a)) || b.startedAt - a.startedAt);
  const items: PillStack['items'] = ms.slice(0, max).map((m) => ({ key: m.id, model: m.model, dot: dotOf(m.status) }));
  if (items.length === 0) for (const r of board.roles.slice(0, max)) items.push({ key: `role:${r.role}`, model: r.model, dot: 'idle' });
  return { items, live: board.members.filter(isMemberLive).length, queued: board.queued.length };
}

/** 用了多久: 在跑的算到现在; 收尾的算到收尾 (老记录没有收尾时刻就算到最后一次动静) */
export function memberElapsedMs(m: Pick<TeamBoardMember, 'status' | 'startedAt' | 'endedAt' | 'lastActivityAt'>, now: number): number {
  const end = isMemberLive(m) ? now : (m.endedAt ?? m.lastActivityAt);
  return Math.max(0, end - m.startedAt);
}

export function formatElapsed(ms: number, isZh: boolean): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return isZh ? `${Math.max(1, s)} 秒` : `${Math.max(1, s)}s`;
  const min = Math.round(s / 60);
  if (min < 60) return isZh ? `${min} 分` : `${min}m`;
  const h = Math.floor(min / 60);
  const rest = min % 60;
  if (isZh) return rest ? `${h} 小时 ${rest} 分` : `${h} 小时`;
  return rest ? `${h}h ${rest}m` : `${h}h`;
}
