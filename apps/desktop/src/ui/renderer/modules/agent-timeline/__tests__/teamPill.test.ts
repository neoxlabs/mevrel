/**
 * I-12 输入框团队药丸 + V-19 状态不撒谎:
 *   药丸上的数字只算真在跑的; 跑完 / 失败 / 被停立刻不算; 推送断了 (runtime 没了) 的看板会去主进程重读。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { pillStack, memberElapsedMs, formatElapsed, isMemberLive } from '../teamPillModel';
import {
  setTeamBoard, getTeamBoard, staleLiveTeams, refreshStaleTeamBoards, teamLiveCount, TEAM_BOARD_STALE_MS,
  type TeamBoardMember, type TeamBoardSnapshot,
} from '../../../state/teamBoardStore';

const mem = (id: string, status: string, extra: Partial<TeamBoardMember> = {}): TeamBoardMember => ({
  id, status, model: 'codex', startedAt: 1_000, lastActivityAt: 1_000, files: [], fileCount: 0, ...extra,
});
const board = (members: TeamBoardMember[], extra: Partial<TeamBoardSnapshot> = {}): TeamBoardSnapshot => ({
  teamId: 't', roles: [], members, queued: [], updatedAt: 0, ...extra,
});

describe('药丸上的一摞 logo + 数字', () => {
  it('数字只算在跑 / 卡住的; 跑完、失败、被停、中断、暂停都不算', () => {
    const b = board([
      mem('a', 'running'), mem('b', 'stalled'), mem('c', 'completed'), mem('d', 'failed'),
      mem('e', 'aborted'), mem('f', 'interrupted'), mem('g', 'paused'),
    ]);
    expect(pillStack(b).live).toBe(2);
    for (const s of ['completed', 'failed', 'aborted', 'interrupted', 'paused']) expect(isMemberLive({ status: s })).toBe(false);
  });

  it('在跑的摞在最前 (新派的更前), 最多 3 个; 状态点跟着成员', () => {
    const b = board([
      mem('old-done', 'completed', { startedAt: 5_000, model: 'pi' }),
      mem('run-1', 'running', { startedAt: 2_000, model: 'codex' }),
      mem('run-2', 'running', { startedAt: 3_000, model: 'kimi_code' }),
      mem('err', 'failed', { startedAt: 4_000, model: 'opencode' }),
    ]);
    const s = pillStack(b);
    expect(s.items.map((i) => i.key)).toEqual(['run-2', 'run-1', 'old-done']);
    expect(s.items.map((i) => i.dot)).toEqual(['run', 'run', 'ok']);
  });

  it('跑完那一刻数字就变: 同一个成员从 running 到 completed, 数字 1 → 0', () => {
    expect(pillStack(board([mem('a', 'running')])).live).toBe(1);
    expect(pillStack(board([mem('a', 'completed', { endedAt: 9_000 })])).live).toBe(0);
  });

  it('还没派人时摆分工里的模型, 数字为 0; 排队单独记', () => {
    const s = pillStack(board([], { roles: [{ role: '写代码', model: 'codex' }], queued: [{ key: 'q', task: 'x' }] }));
    expect(s.items).toEqual([{ key: 'role:写代码', model: 'codex', dot: 'idle' }]);
    expect(s.live).toBe(0);
    expect(s.queued).toBe(1);
  });
});

describe('每个成员的用时', () => {
  it('在跑的算到现在, 收尾的算到收尾, 老记录没收尾时刻算到最后动静', () => {
    expect(memberElapsedMs(mem('a', 'running'), 61_000)).toBe(60_000);
    expect(memberElapsedMs(mem('a', 'completed', { endedAt: 31_000 }), 999_999)).toBe(30_000);
    expect(memberElapsedMs(mem('a', 'interrupted', { lastActivityAt: 11_000 }), 999_999)).toBe(10_000);
  });

  it('写得短: 秒 / 分 / 小时', () => {
    expect(formatElapsed(400, true)).toBe('1 秒');
    expect(formatElapsed(45_000, true)).toBe('45 秒');
    expect(formatElapsed(12 * 60_000, true)).toBe('12 分');
    expect(formatElapsed(65 * 60_000, true)).toBe('1 小时 5 分');
    expect(formatElapsed(120 * 60_000, false)).toBe('2h');
  });
});

describe('看板别停在过去 (推送断了就去主进程重读)', () => {
  const g = globalThis as { window?: unknown };
  afterEach(() => { delete g.window; });

  it('有人在跑却好几分钟没推送: 重读, 主进程标了中断就不再算在跑', async () => {
    const now = 10_000_000;
    setTeamBoard('s-stale', board([mem('Pi-1', 'running')], { updatedAt: now - TEAM_BOARD_STALE_MS - 1 }));
    setTeamBoard('s-fresh', board([mem('Codex-1', 'running')], { updatedAt: now - 30_000 }));
    setTeamBoard('s-done', board([mem('Kimi-1', 'completed')], { updatedAt: 0 }));
    expect(staleLiveTeams(now)).toContain('s-stale');
    expect(staleLiveTeams(now)).not.toContain('s-fresh');
    expect(staleLiveTeams(now)).not.toContain('s-done');

    const teamBoard = vi.fn(async (sid: string) => board([mem('Pi-1', 'interrupted', { endedAt: now - 200_000 })], { teamId: sid, updatedAt: now }));
    g.window = { neox: { teamBoard } };
    await refreshStaleTeamBoards(now);
    expect(teamBoard).toHaveBeenCalledTimes(1);
    expect(teamBoard.mock.calls[0][0]).toBe('s-stale');
    expect(teamLiveCount(getTeamBoard('s-stale'))).toBe(0);
    expect(staleLiveTeams(now)).not.toContain('s-stale');
  });

  it('重读不到 (主进程出错) 就原样留着, 不瞎改', async () => {
    const now = 20_000_000;
    setTeamBoard('s-err', board([mem('a', 'running')], { updatedAt: now - TEAM_BOARD_STALE_MS - 1 }));
    g.window = { neox: { teamBoard: vi.fn(async () => { throw new Error('boom'); }) } };
    await refreshStaleTeamBoards(now);
    expect(teamLiveCount(getTeamBoard('s-err'))).toBe(1);
  });
});
