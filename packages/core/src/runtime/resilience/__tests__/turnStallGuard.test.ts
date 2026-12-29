import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import {
  armTurnStallGuard,
  disarmTurnStallGuard,
  noteTurnProgress,
  setTurnStallHandlers,
  getTurnStallSnapshot,
  isTurnGuarded,
  __resetTurnStallGuardForTest,
} from '../turnStallGuard.js';
import { setTurnPhase, clearTurnPhase } from '../../turnPhase.js';


const SID = 'sess-1';

/** 推进假时钟并把 setInterval 回调跑完 (看门狗 tick 是 15s 一次) */
async function advance(ms: number) {
  await vi.advanceTimersByTimeAsync(ms);
}

beforeEach(() => {
  vi.useFakeTimers();
  __resetTurnStallGuardForTest();
});

afterEach(() => {
  __resetTurnStallGuardForTest();
  vi.useRealTimers();
});

describe('turnStallGuard — 显式阶段说在做事时绝不打断 (不再探子进程猜)', () => {
  afterEach(() => { clearTurnPhase(SID); });

  it('阶段 = 工具在跑 (中途一个事件都没有) 不算停滞 — 长任务不被误杀', async () => {
    const onWarn = vi.fn();
    const onAbort = vi.fn();
    setTurnStallHandlers({ onWarn, onAbort });

    armTurnStallGuard(SID);
    setTurnPhase(SID, 'tool', 'execute_shell');
    await advance(20 * 60_000);

    expect(onWarn).not.toHaveBeenCalled();
    expect(onAbort).not.toHaveBeenCalled();
  });

  it('等用户批准 / 回答不算停滞', async () => {
    const onAbort = vi.fn();
    setTurnStallHandlers({ isWaitingOnUser: () => true, onAbort });

    armTurnStallGuard(SID);
    setTurnPhase(SID, 'model');
    await advance(30 * 60_000);
    expect(onAbort).not.toHaveBeenCalled();
  });

  it('卡在准备阶段: 结束时原因写明停在哪 (11-10 卡在文件快照上)', async () => {
    const onAbort = vi.fn();
    setTurnStallHandlers({ onAbort });

    armTurnStallGuard(SID);
    setTurnPhase(SID, 'preparing', '文件快照');
    await advance(11 * 60_000);
    expect(onAbort).toHaveBeenCalledTimes(1);
    expect(String(onAbort.mock.calls[0][1])).toContain('准备中 · 文件快照');
  });
});

describe('turnStallGuard — 真停滞: 只提示, 到点结束, 不续跑', () => {
  it('warn 先触发且只提示一次, 中途不做任何动作', async () => {
    const onWarn = vi.fn();
    const onAbort = vi.fn();
    setTurnStallHandlers({ onWarn, onAbort });

    armTurnStallGuard(SID);
    await advance(5 * 60_000);   // 过了 warn(90s), 未到 abort(600s)

    expect(onWarn).toHaveBeenCalledTimes(1);
    expect(onWarn.mock.calls[0][0].level).toBe('warn');
    expect(onAbort).not.toHaveBeenCalled();
  });

  it('到 T3 结束本轮并交代原因, 之后不再开火', async () => {
    const onAbort = vi.fn();
    setTurnStallHandlers({ onAbort });

    armTurnStallGuard(SID);
    await advance(11 * 60_000);
    expect(onAbort).toHaveBeenCalledTimes(1);
    expect(String(onAbort.mock.calls[0][1])).toContain('没有任何进展');
    expect(isTurnGuarded(SID)).toBe(false);

    await advance(30 * 60_000);
    expect(onAbort).toHaveBeenCalledTimes(1);
  });

  it('handler 里没有续跑入口 — 旧的 onRecover 传进来也不会被调用', async () => {
    const onRecover = vi.fn().mockResolvedValue(true);
    setTurnStallHandlers({ onRecover } as any);

    armTurnStallGuard(SID);
    await advance(30 * 60_000);
    expect(onRecover).not.toHaveBeenCalled();
  });
});

describe('turnStallGuard — 生命周期', () => {
  it('有进展就重置计时, 永远不该开火', async () => {
    const onWarn = vi.fn();
    const onAbort = vi.fn();
    setTurnStallHandlers({ onWarn, onAbort });

    armTurnStallGuard(SID);
    /* 每 60s 来一个事件, 持续 15 分钟 —— 一直在动, 不算停滞 */
    for (let i = 0; i < 15; i++) {
      await advance(60_000);
      noteTurnProgress(SID, 'text');
    }
    expect(onWarn).not.toHaveBeenCalled();
    expect(onAbort).not.toHaveBeenCalled();
  });

  it('disarm 之后不再开火 — 已结束的 turn 不该被误报', async () => {
    const onAbort = vi.fn();
    setTurnStallHandlers({ onAbort });

    armTurnStallGuard(SID);
    disarmTurnStallGuard(SID);
    await advance(30 * 60_000);

    expect(onAbort).not.toHaveBeenCalled();
    expect(isTurnGuarded(SID)).toBe(false);
  });

  it('重复 arm 视为新一轮, 计时归零', async () => {
    setTurnStallHandlers({});
    armTurnStallGuard(SID);
    await advance(100_000);
    armTurnStallGuard(SID);   // 新一轮
    const snap = getTurnStallSnapshot().find((s) => s.sessionId === SID);
    expect(snap?.silentMs ?? 999_999).toBeLessThan(5_000);
  });

  it('多个 session 互不干扰', async () => {
    const onAbort = vi.fn();
    setTurnStallHandlers({ onAbort });

    armTurnStallGuard('a');
    armTurnStallGuard('b');
    /* a 一直在动, b 停住 */
    for (let i = 0; i < 11; i++) {
      await advance(60_000);
      noteTurnProgress('a', 'text');
    }
    const ended = onAbort.mock.calls.map((c) => (c[0] as { sessionId: string }).sessionId);
    expect(ended).toContain('b');
    expect(ended).not.toContain('a');
  });

  it('没有注册 handler 时不炸', async () => {
    setTurnStallHandlers({});
    armTurnStallGuard(SID);
    await expect(advance(20 * 60_000)).resolves.not.toThrow();
  });
});
