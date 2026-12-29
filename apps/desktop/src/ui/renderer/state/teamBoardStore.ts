/**
 * 团队看板快照 (每个会话一份) —— 「团队」药丸和团队面板的数据源。
 *
 * 来路两条: 打开会话时 window.neox.teamBoard 读一次 (账本表重放); 之后 server 每次账本变化
 * bus.publish 一条 team_board, useStreamHandler 收到就 set。没组过队的会话是 null, 药丸不出现。
 */
import { useEffect, useSyncExternalStore } from 'react';

export interface TeamBoardMember {
  id: string;
  role?: string;
  model?: string;
  status: 'running' | 'completed' | 'failed' | 'aborted' | 'stalled' | 'interrupted' | 'paused' | string;
  /** paused 时为什么停: network / rate_limit / upstream (外因, 不是没做成) */
  pauseReason?: string;
  task?: string;
  canExec?: boolean;
  startedAt: number;
  endedAt?: number;
  lastActivityAt: number;
  files: string[];
  fileCount: number;
  lastCheck?: { command: string; ok: boolean; tail: string; at: number };
  claim?: string;
  /** 走了几步 (工具调用次数); 老主进程没有 */
  steps?: number;
  /** 活跃度: 最近 16 段 (每段 30 秒) 各调了几次工具, 旧 → 新 */
  spark?: number[];
  tokens?: { input: number; output: number; cacheRead: number };
  /** 在跑的预计总时长 (同角色已交付成员的中位数) */
  expectedMs?: number;
  /** 外部执行者 (本机 Codex / Claude Code): 用户自己的账号, 不占并发 */
  external?: boolean;
  /** G-01 在等调用上限的空位 (「Pi 1/1 running」) */
  waitingSlot?: string;
}

export interface TeamBoardSnapshot {
  teamId: string;
  roles: Array<{ role: string; model: string }>;
  members: TeamBoardMember[];
  queued: Array<{ key: string; task: string; role?: string }>;
  /** 统筹最后一次真实检查 (合并后在仓库里跑的) */
  leadCheck?: { command: string; ok: boolean; tail: string; at: number };
  /** 同时最多跑几个 */
  maxConcurrent?: number;
  updatedAt: number;
}

const boards = new Map<string, TeamBoardSnapshot | null>();
const listeners = new Set<() => void>();
const loading = new Set<string>();

function emit(): void {
  for (const l of listeners) {
    try { l(); } catch { /* ignore */ }
  }
}

export function setTeamBoard(sessionId: string, board: TeamBoardSnapshot | null): void {
  if (!sessionId) return;
  const prev = boards.get(sessionId);
  /* 推送可能比初次读取早到也可能晚到 —— 只认更新的那份 */
  if (prev && board && prev.updatedAt > board.updatedAt) return;
  boards.set(sessionId, board);
  emit();
}

/** 这个成员在哪个团队 (已加载的看板里找; 时间线里的事件卡只知道成员编号) */
export function findMemberTeam(memberId: string): { teamId: string; member: TeamBoardMember } | null {
  for (const b of boards.values()) {
    const m = b?.members.find((x) => x.id === memberId);
    if (b && m) return { teamId: b.teamId, member: m };
  }
  return null;
}

export function getTeamBoard(sessionId: string | null | undefined): TeamBoardSnapshot | null {
  return sessionId ? boards.get(sessionId) ?? null : null;
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

/**
 * 右侧打开「成员」Surface 并切到这个成员 —— 同一个团队只开一个 Surface (singleton), 换成员是换标签。
 */
export function openTeamMemberSurface(teamId: string, memberId: string, workDir?: string): void {
  /* memberId 可以空: 从 Surface 菜单直接开「成员」, 默认选第一个 */
  if (!teamId || typeof window === 'undefined') return;
  void import('./surfaceStore').then(({ ingestSurfaceEvent }) => {
    const now = Date.now();
    ingestSurfaceEvent(teamId, {
      action: 'open',
      surface: {
        id: `agents-${teamId}`,
        kind: 'agents',
        source: { type: 'inline', content: '' },
        title: '成员',
        pinned: false,
        /* focusAt: 「这一下是用户点了某个成员」—— 成员 Surface 只在这一刻切到单个看它, 重新挂载时不切 */
        metadata: { teamId, memberId, workDir, singleton: true, focusAt: now },
        createdAt: now,
        updatedAt: now,
      },
    }, { reveal: true });
  }).catch(() => { /* surface 打不开不影响面板 */ });
}

const DISMISS_KEY = 'neox:team-pill-dismissed';
let dismissed: Record<string, number> = (() => {
  try { return JSON.parse(localStorage.getItem(DISMISS_KEY) || '{}') as Record<string, number>; } catch { return {}; }
})();

export function dismissTeamPill(sessionId: string): void {
  dismissed = { ...dismissed, [sessionId]: Date.now() };
  /* 只留最近 200 个会话, 不让这张表无限长 */
  const keys = Object.keys(dismissed);
  if (keys.length > 200) for (const k of keys.sort((a, b) => dismissed[a] - dismissed[b]).slice(0, keys.length - 200)) delete dismissed[k];
  try { localStorage.setItem(DISMISS_KEY, JSON.stringify(dismissed)); } catch { /* 记不住也照样收起这一次 */ }
  emit();
}

/** 这个会话收起的时刻 (0 = 没收起) —— 看板对象没变时也要让药丸跟着收起重画 */
export function useTeamPillDismissedAt(sessionId: string | null | undefined): number {
  const get = () => (sessionId ? dismissed[sessionId] ?? 0 : 0);
  return useSyncExternalStore(subscribe, get, () => 0);
}

/** 收起了、且之后没有新成员派出 / 排队 → 不显示 */
export function isTeamPillDismissed(sessionId: string | null | undefined, board: TeamBoardSnapshot | null): boolean {
  if (!sessionId || !board) return false;
  const at = dismissed[sessionId];
  if (!at) return false;
  return board.queued.length === 0 && !board.members.some((m) => m.startedAt > at || m.status === 'running' || m.status === 'stalled');
}

/** 还有成员在干 (在跑 / 卡住 / 排队) 的人数; 没有返回 0 */
export function teamLiveCount(board: TeamBoardSnapshot | null | undefined): number {
  if (!board) return 0;
  return board.members.filter((m) => m.status === 'running' || m.status === 'stalled').length + board.queued.length;
}

let liveCache: { key: string; map: ReadonlyMap<string, number> } = { key: '', map: new Map() };
function liveTeamsSnapshot(): ReadonlyMap<string, number> {
  const entries: Array<[string, number]> = [];
  for (const [sid, b] of boards) {
    const n = teamLiveCount(b);
    if (n > 0) entries.push([sid, n]);
  }
  const key = entries.map(([s, n]) => `${s}:${n}`).join('|');
  if (key !== liveCache.key) liveCache = { key, map: new Map(entries) };
  return liveCache.map;
}

/**
 * 哪些会话的团队还在干活 (会话 id → 在干的人数)。侧栏用: 统筹这一轮结束了但成员还在跑时,
 * 会话不该写「已做完」(用户以为活干完了)。
 */
export function useLiveTeams(): ReadonlyMap<string, number> {
  return useSyncExternalStore(subscribe, liveTeamsSnapshot, liveTeamsSnapshot);
}

export interface ExternalWork { sessionId: string; memberId: string; role?: string; task?: string; status: string; startedAt: number }
let extCache: { key: string; map: ReadonlyMap<string, ExternalWork[]> } = { key: '', map: new Map() };
function externalWorkSnapshot(): ReadonlyMap<string, ExternalWork[]> {
  const by = new Map<string, ExternalWork[]>();
  for (const [sid, b] of boards) {
    for (const m of b?.members ?? []) {
      if (!m.external || !m.model || (m.status !== 'running' && m.status !== 'stalled')) continue;
      const list = by.get(m.model) ?? [];
      list.push({ sessionId: sid, memberId: m.id, role: m.role, task: m.task, status: m.status, startedAt: m.startedAt });
      by.set(m.model, list);
    }
  }
  const key = [...by].map(([k, v]) => `${k}:${v.map((w) => `${w.memberId}/${w.status}/${w.task ?? ''}`).join(',')}`).join('|');
  if (key !== extCache.key) extCache = { key, map: by };
  return extCache.map;
}

/** 本机外部 Agent 现在在哪些团队里干活 (执行者 id → 在跑的成员); Agent Hub 的「在干」用 */
export function useExternalWork(): ReadonlyMap<string, ExternalWork[]> {
  return useSyncExternalStore(subscribe, externalWorkSnapshot, externalWorkSnapshot);
}

/* ── 看板别停在过去 (V-19 状态不撒谎) ──
 * 有人在跑的团队, 派它的 runtime 每分钟报一次平安、顺带推一次看板。runtime 没了 (换工作区 / worker 崩了重建)
 * 就再也不推 —— 这边原来会一直留着「N 个在跑」直到重启 App。这么久没收到推送就去主进程重读一次:
 * 主进程重放账本时会把好几分钟没报平安的成员照实标「中断」(packages/core teamLiveness.ts TEAM_GONE_MS = 3 分钟)。 */
export const TEAM_BOARD_STALE_MS = 3.5 * 60_000;
const workDirs = new Map<string, string | undefined>();

type TeamBoardApi = { teamBoard?: (s: string, w?: string) => Promise<TeamBoardSnapshot | null> };
function teamBoardApi(): TeamBoardApi | undefined {
  return typeof window === 'undefined' ? undefined : (window as { neox?: TeamBoardApi }).neox;
}

/** 有人在跑 (含排队) 却这么久没收到推送的会话 */
export function staleLiveTeams(now: number): string[] {
  const out: string[] = [];
  for (const [sid, b] of boards) if (b && teamLiveCount(b) > 0 && now - b.updatedAt > TEAM_BOARD_STALE_MS) out.push(sid);
  return out;
}

/** 重读停在过去的看板; 读回来的更新 (updatedAt 更大) 才会替换, 读不到就留着等推送 */
export function refreshStaleTeamBoards(now = Date.now()): Promise<void> {
  const api = teamBoardApi();
  if (!api?.teamBoard) return Promise.resolve();
  const jobs = staleLiveTeams(now).filter((sid) => !loading.has(sid)).map((sid) => {
    loading.add(sid);
    return api.teamBoard!(sid, workDirs.get(sid))
      .then((b) => { if (b) setTeamBoard(sid, b); })
      .catch(() => { /* 读不到就等推送 */ })
      .finally(() => loading.delete(sid));
  });
  return Promise.all(jobs).then(() => undefined);
}

let freshnessTimer: ReturnType<typeof setInterval> | null = null;
function ensureFreshnessTimer(): void {
  if (freshnessTimer || typeof window === 'undefined') return;
  freshnessTimer = setInterval(() => { void refreshStaleTeamBoards(); }, 60_000);
}

/** 当前会话的看板; 第一次用到时去主进程读一次 */
export function useTeamBoard(sessionId: string | null | undefined, workDir?: string): TeamBoardSnapshot | null {
  const board = useSyncExternalStore(subscribe, () => getTeamBoard(sessionId), () => null);
  useEffect(() => {
    if (!sessionId) return;
    if (workDir || !workDirs.has(sessionId)) workDirs.set(sessionId, workDir);
    ensureFreshnessTimer();
    if (boards.has(sessionId) || loading.has(sessionId)) return;
    const api = teamBoardApi();
    if (!api?.teamBoard) return;
    loading.add(sessionId);
    void api.teamBoard(sessionId, workDir)
      .then((b) => { if (!boards.has(sessionId)) setTeamBoard(sessionId, b ?? null); })
      .catch(() => { /* 读不到就等推送 */ })
      .finally(() => loading.delete(sessionId));
  }, [sessionId, workDir]);
  return board;
}
