
import { cliLogger } from '@mevrel/kernel/platform/cliLogger.js';
import { getTurnPhase, onTurnPhaseChange, type TurnPhaseState } from '../turnPhase.js';

const PHASE_LABEL: Record<TurnPhaseState['phase'], string> = {
  preparing: '准备中',
  model: '等模型回复',
  tool: '工具执行',
  compacting: '整理上下文',
};

function describePhase(phase: TurnPhaseState | undefined): string {
  if (!phase) return 'unknown';
  return phase.detail ? `${PHASE_LABEL[phase.phase]} · ${phase.detail}` : PHASE_LABEL[phase.phase];
}

/* 阶段切换本身就是进展 */
onTurnPhaseChange((state, sessionId) => {
  if (state) noteTurnProgress(sessionId, `phase:${describePhase(state)}`);
});

/** 停滞分级 */
export type StallLevel = 'warn' | 'abort';

export interface TurnStallEvent {
  sessionId: string;
  level: StallLevel;
  /** 本轮静默了多久 */
  silentMs: number;
  /** 最后一个进展信号是什么 (用于文案和诊断) */
  lastSignal: string;
}

/** 宿主注入的动作实现 */
export interface TurnStallHandlers {
  /**
   * 这一轮是不是在等用户 (批准 / 回答)。等人不算停滞 —— 由 server 的运行态 (awaiting_*) 回答。
   *
   * 「有没有活在跑」不再靠探子进程猜, 读 turnPhase 的显式阶段: 工具在跑 / 压缩上下文
   * 是做事的一方自己登记的 (一个 8 分钟的 build 中途一个事件都没有, 但阶段一直是 tool)。
   */
  isWaitingOnUser?: (sessionId: string) => boolean;
  /** T1: 告诉 UI "这一轮停住了", 不打断执行 */
  onWarn?: (e: TurnStallEvent) => void;
  /** T3: 终止这一轮, 并把原因交代给用户 */
  onAbort?: (e: TurnStallEvent, reason: string) => Promise<void> | void;
}

let handlers: TurnStallHandlers = {};

/** 宿主 (server/main.ts) 启动时注入真正的动作实现 */
export function setTurnStallHandlers(h: TurnStallHandlers): void {
  handlers = h ?? {};
}

function envMs(key: string, fallback: number): number {
  const raw = process.env[key];
  if (!raw) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

/* 阈值全部可调; 设 0 关闭对应级别 (NEOX_TURN_STALL_WARN_MS=0 就不再发 UI 提示)。 */
const WARN_MS = () => envMs('NEOX_TURN_STALL_WARN_MS', 90_000);
const ABORT_MS = () => envMs('NEOX_TURN_STALL_ABORT_MS', 600_000);
/** 检查频率 — 不需要精确, 15s 一次足够, 也不会给空闲进程添负担 */
const TICK_MS = 15_000;

interface Watch {
  sessionId: string;
  armedAt: number;
  lastProgressAt: number;
  lastSignal: string;
  firedWarn: boolean;
  timer: ReturnType<typeof setInterval>;
}

const watches = new Map<string, Watch>();

/**
 * 这一轮开始 — 挂上看门狗。
 * 重复 arm 同一个 session 视为"新一轮", 重置全部计数。
 */
export function armTurnStallGuard(sessionId: string): void {
  if (!sessionId) return;
  disarmTurnStallGuard(sessionId);

  const now = Date.now();
  const timer = setInterval(() => { void tick(sessionId); }, TICK_MS);
  /* unref: 看门狗绝不能成为进程退不出去的理由 */
  (timer as { unref?: () => void }).unref?.();

  watches.set(sessionId, {
    sessionId,
    armedAt: now,
    lastProgressAt: now,
    lastSignal: 'turn started',
    firedWarn: false,
    timer,
  });
}

/** 这一轮结束 (正常收尾 / abort / 出错) — 一定要拆, 幂等 */
export function disarmTurnStallGuard(sessionId: string): void {
  const w = watches.get(sessionId);
  if (!w) return;
  clearInterval(w.timer);
  watches.delete(sessionId);
}

/**
 * 记一次进展 —— 任何来自这一轮的活动都算, 包括:
 * 文本 token / thinking / 工具开始 / 工具返回 / 状态事件 / 后台任务通知送达。
 * 只要还在动, 看门狗就永远不该开火。
 */
export function noteTurnProgress(sessionId: string, signal: string): void {
  const w = watches.get(sessionId);
  if (!w) return;
  w.lastProgressAt = Date.now();
  w.lastSignal = signal;
  /* 动起来了就把 warn 重新武装 — 下次再停住还要再提示一次 */
  w.firedWarn = false;
}

/** 当前是否有 turn 被监视 (诊断/测试用) */
export function isTurnGuarded(sessionId: string): boolean {
  return watches.has(sessionId);
}

/** 诊断快照 — 排查时能一眼看到每个 session 静默了多久 */
export function getTurnStallSnapshot(): Array<{
  sessionId: string; silentMs: number; lastSignal: string;
}> {
  const now = Date.now();
  return [...watches.values()].map((w) => ({
    sessionId: w.sessionId,
    silentMs: now - w.lastProgressAt,
    lastSignal: w.lastSignal,
  }));
}

async function tick(sessionId: string): Promise<void> {
  const w = watches.get(sessionId);
  if (!w) return;

  const warnMs = WARN_MS();
  const abortMs = ABORT_MS();

  /* 显式阶段说在做事 (工具在跑 / 压缩上下文) 或在等用户 → 不是停滞, 计时从现在算 */
  const phase = getTurnPhase(sessionId);
  let waitingOnUser = false;
  try { waitingOnUser = handlers.isWaitingOnUser?.(sessionId) === true; } catch { /* 查不到按没在等 */ }
  if (waitingOnUser || phase?.phase === 'tool' || phase?.phase === 'compacting') {
    w.lastProgressAt = Date.now();
    w.lastSignal = waitingOnUser ? 'waiting on user' : describePhase(phase);
    w.firedWarn = false;
    return;
  }

  const silentMs = Date.now() - w.lastProgressAt;
  const base = { sessionId, silentMs, lastSignal: phase ? describePhase(phase) : w.lastSignal };

  /* ── T3: 结束这一轮 ── */
  if (abortMs > 0 && silentMs >= abortMs) {
    const e: TurnStallEvent = { ...base, level: 'abort' };
    const reason =
      `这一轮已经 ${Math.round(silentMs / 60_000)} 分钟没有任何进展 ` +
      `(停在: ${base.lastSignal})。` +
      `已经停止本轮，你可以重新发送消息继续 —— 上下文都还在。`;
    cliLogger.error('TURN_STALL', `[abort] session=${sessionId} silent=${silentMs}ms at="${base.lastSignal}"`);
    disarmTurnStallGuard(sessionId);
    try { await handlers.onAbort?.(e, reason); } catch (err) {
      cliLogger.warn('TURN_STALL', `onAbort handler threw: ${(err as Error)?.message}`);
    }
    return;
  }

  /* ── T1: 提示 ── */
  if (warnMs > 0 && silentMs >= warnMs && !w.firedWarn) {
    w.firedWarn = true;
    const e: TurnStallEvent = { ...base, level: 'warn' };
    cliLogger.info('TURN_STALL',
      `[warn] session=${sessionId} silent=${silentMs}ms at="${base.lastSignal}"`);
    try { handlers.onWarn?.(e); } catch { /* 提示失败不影响后续分级 */ }
  }
}

/** 测试用 — 清掉所有看门狗和 handler */
export function __resetTurnStallGuardForTest(): void {
  for (const w of watches.values()) clearInterval(w.timer);
  watches.clear();
  handlers = {};
}
