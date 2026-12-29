/**
 * 团队看板给界面的快照 (纯 JSON, 走总线推给渲染层 / 打开会话时一次性读)。
 * 字段只放界面要画的: 分工、成员 (角色 / 模型 / 状态 / 在改的文件 / 真实检查 / 自述)、排队。
 */

import * as path from 'path';
import type { TeamView } from './teamLedger.js';

export interface TeamBoardSnapshot {
  teamId: string;
  roles: Array<{ role: string; model: string }>;
  members: Array<{
    id: string;
    role?: string;
    model?: string;
    status: string;
    /** status = paused 时为什么停: network / rate_limit / upstream */
    pauseReason?: string;
    task?: string;
    canExec?: boolean;
    startedAt: number;
    endedAt?: number;
    lastActivityAt: number;
    /** 最近写过的文件 (相对工作区), 新的在前, 最多 6 个 */
    files: string[];
    fileCount: number;
    lastCheck?: { command: string; ok: boolean; tail: string; at: number };
    claim?: string;
    /** 走了几步 (工具调用次数) */
    steps: number;
    /** 活跃度: 最近 SPARK_BINS 段 (每段 SPARK_BIN_MS) 各调了几次工具, 旧 → 新 */
    spark: number[];
    tokens: { input: number; output: number; cacheRead: number };
    /** 在跑的成员预计总时长 (同角色已交付成员的中位数; 没有可参照的就没有) */
    expectedMs?: number;
    /** 外部执行者 (本机 Codex / Claude Code): 用户自己的账号, 不占并发 */
    external?: boolean;
    /** G-01 在等调用上限的空位 (「Pi 1/1 在跑」) */
    waitingSlot?: string;
  }>;
  queued: Array<{ key: string; task: string; role?: string }>;
  leadCheck?: { command: string; ok: boolean; tail: string; at: number };
  /** 同时最多跑几个 (并发上限) */
  maxConcurrent?: number;
  updatedAt: number;
}

const SPARK_BINS = 16;
const SPARK_BIN_MS = 30_000;

function median(xs: number[]): number | undefined {
  if (xs.length === 0) return undefined;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

export function toTeamBoardSnapshot(view: TeamView, workDir?: string, opts?: { maxConcurrent?: number; now?: number }): TeamBoardSnapshot {
  const now = opts?.now ?? Date.now();
  const done = [...view.members.values()].filter((m) => !m.isLead && m.status === 'completed' && m.endedAt);
  const durOf = (role?: string) => median(done.filter((m) => !role || m.role === role).map((m) => m.endedAt! - m.startedAt));
  const rel = (p: string) => {
    if (!workDir) return p;
    const r = path.relative(workDir, p);
    return r && !r.startsWith('..') && !path.isAbsolute(r) ? r : p;
  };
  return {
    teamId: view.teamId,
    roles: view.roles.map((r) => ({ role: r.role, model: r.model })),
    members: [...view.members.values()].filter((m) => !m.isLead).map((m) => {
      const files = [...m.files.entries()].sort((a, b) => b[1].lastAt - a[1].lastAt).map(([p]) => rel(p));
      return {
        id: m.memberId,
        role: m.role,
        model: m.model,
        status: m.status,
        ...(m.status === 'paused' && m.pauseReason ? { pauseReason: m.pauseReason } : {}),
        task: (m.task ?? m.description)?.slice(0, 600),
        canExec: m.canExec,
        startedAt: m.startedAt,
        endedAt: m.endedAt,
        lastActivityAt: m.lastActivityAt,
        files: files.slice(0, 6),
        fileCount: files.length,
        lastCheck: m.lastCheck ? { ...m.lastCheck } : undefined,
        claim: m.claim,
        steps: m.steps,
        spark: sparkOf(m.activity, m.endedAt ?? now),
        tokens: { ...m.tokens },
        expectedMs: m.status === 'running' || m.status === 'stalled' ? (durOf(m.role) ?? durOf()) : undefined,
        ...(m.agentType === 'external' ? { external: true } : {}),
        ...(m.waitingSlot && (m.status === 'running' || m.status === 'stalled') ? { waitingSlot: m.waitingSlot } : {}),
      };
    }),
    queued: [...view.queued.entries()].map(([key, q]) => ({ key, task: q.description, role: q.role })),
    ...(() => { const c = [...view.members.values()].find((m) => m.isLead)?.lastCheck; return c ? { leadCheck: { ...c } } : {}; })(),
    maxConcurrent: opts?.maxConcurrent,
    updatedAt: now,
  };
}

function sparkOf(times: number[], end: number): number[] {
  const bins = new Array<number>(SPARK_BINS).fill(0);
  const start = end - SPARK_BINS * SPARK_BIN_MS;
  for (const t of times) {
    if (t < start || t > end) continue;
    bins[Math.min(SPARK_BINS - 1, Math.floor((t - start) / SPARK_BIN_MS))] += 1;
  }
  return bins;
}
