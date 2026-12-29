/**
 * Director 时间线的交接行 / 换人行 / 额度提醒行 (I-05) —— 从团队看板的成员序列推出来, 不另造事件。
 *
 *   为什么用看板: 成员的 model (哪一家) / role / task / status / pauseReason / startedAt / endedAt 都在账本里,
 *   重开会话也是账本重放出来的同一份; 统筹的工具调用只知道「派了谁」, 不知道谁因额度停了。
 *
 *   挂在哪: 成员卡 (delegation 卡, agentId = 成员 id) 的上方一行 —— 「谁 → 它 · 为什么」;
 *   额度到线还没人接手时, 挂在停下那位的卡下方一行。至少一边是本机外部 Agent 才出 (Director 的事)。
 */
import { HUB_NAME } from '../../agentHub/hubNames';

export type HandoffKind = 'quota' | 'swap' | 'rerun' | 'handoff';

export interface HandoffMember {
  id: string;
  model?: string;
  role?: string;
  task?: string;
  status: string;
  pauseReason?: string;
  startedAt: number;
  endedAt?: number;
  external?: boolean;
}

export interface HandoffLine {
  kind: HandoffKind;
  /** 前一位的 model (外部 Agent 时是 codex / antigravity …) */
  from: string;
  /** 接手那位的 model; 额度到线还没人接时为空 */
  to?: string;
  fromRole?: string;
  toRole?: string;
}

const isQuota = (m: HandoffMember) => m.status === 'paused' && m.pauseReason === 'rate_limit';
const isAgent = (m: HandoffMember) => m.external === true || (!!m.model && m.model in HUB_NAME);
const ended = (m: HandoffMember): m is HandoffMember & { endedAt: number } =>
  typeof m.endedAt === 'number' && m.status !== 'running' && m.status !== 'stalled';

/** 同一步: 同一份任务书 (E-09 重派要求原样), 或同一角色且前一位没做成 */
function sameStep(a: HandoffMember, b: HandoffMember): boolean {
  if (a.task && b.task && a.task.trim() === b.task.trim()) return true;
  return !!a.role && a.role === b.role && a.status !== 'completed';
}

function pool(members: readonly HandoffMember[]): HandoffMember[] {
  return members.filter((m) => m.id !== 'lead' && !!m.model);
}

/** 这位成员卡上方那一行: 它接的是谁的活 */
export function handoffInto(memberId: string, members: readonly HandoffMember[]): HandoffLine | null {
  const all = pool(members);
  const b = all.find((m) => m.id === memberId);
  if (!b) return null;
  const before = all.filter((m) => m !== b && ended(m) && m.endedAt <= b.startedAt);
  const latest = (list: HandoffMember[]) => list.reduce<HandoffMember | null>((x, m) => (!x || (m.endedAt ?? 0) > (x.endedAt ?? 0) ? m : x), null);

  /* 同一步换了人 / 额度到线换人 / 同一家重跑 */
  const prev = latest(before.filter((m) => sameStep(m, b)));
  if (prev) {
    if (!isAgent(prev) && !isAgent(b)) return null;
    const kind: HandoffKind = isQuota(prev) ? 'quota' : prev.model === b.model ? 'rerun' : 'swap';
    return { kind, from: prev.model!, to: b.model, fromRole: prev.role, toRole: b.role };
  }

  /* 一步交给下一步: 前一位做完之后第一个开始的就是它 (中间有人先开始 = 并行分工, 不画) */
  const done = latest(before.filter((m) => m.status === 'completed'));
  if (!done || !(isAgent(done) || isAgent(b))) return null;
  const between = all.some((m) => m !== b && m.startedAt >= done.endedAt! && m.startedAt < b.startedAt);
  if (between) return null;
  const roleChanged = !!done.role && !!b.role && done.role !== b.role;
  if (done.model === b.model && !roleChanged) return null;
  return { kind: 'handoff', from: done.model!, to: b.model, fromRole: done.role, toRole: b.role };
}

/** 这位成员卡下方那一行: 额度到线停了, 还没人接手 (有人接了就由接手那位的卡上方来说) */
export function quotaAfter(memberId: string, members: readonly HandoffMember[]): HandoffLine | null {
  const all = pool(members);
  const a = all.find((m) => m.id === memberId);
  if (!a || !isQuota(a) || !isAgent(a)) return null;
  const taken = all.some((m) => m !== a && m.startedAt >= (a.endedAt ?? a.startedAt) && sameStep(a, m));
  return taken ? null : { kind: 'quota', from: a.model!, fromRole: a.role };
}

export const HANDOFF_LABEL: Record<HandoffKind, { zh: string; en: string }> = {
  quota: { zh: '额度到线', en: 'Quota hit' },
  swap: { zh: '换人', en: 'Swapped' },
  rerun: { zh: '重跑', en: 'Re-run' },
  handoff: { zh: '交接', en: 'Handoff' },
};

const ROLE: Record<string, { zh: string; en: string }> = {
  plan: { zh: '计划', en: 'Plan' }, implement: { zh: '实现', en: 'Build' }, frontend: { zh: '前端', en: 'Frontend' },
  test: { zh: '测试', en: 'Tests' }, review: { zh: '审查', en: 'Review' }, docs: { zh: '文档', en: 'Docs' },
  fix: { zh: '修复', en: 'Fix' }, science: { zh: '计算', en: 'Compute' },
};

/** 悬停里的角色交接 (「实现 → 审查」); 没有角色返回空 */
export function handoffRoles(line: HandoffLine, zh: boolean): string {
  const r = (k?: string) => (k ? (ROLE[k] ? (zh ? ROLE[k].zh : ROLE[k].en) : k) : '');
  const a = r(line.fromRole), b = r(line.toRole);
  return a && b && a !== b ? `${a} → ${b}` : a || b;
}
