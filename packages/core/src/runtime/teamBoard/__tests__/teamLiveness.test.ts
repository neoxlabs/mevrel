import { describe, it, expect, afterEach } from 'vitest';
import { MemoryTeamEventSink, TeamLedger, setTeamLedgerForTest } from '../teamLedger.js';
import { TEAM_GONE_MS, TEAM_ALIVE_EVERY_MS, memberLastSeenIn, queueLastSeenIn } from '../teamLiveness.js';
import { sweepTeamStalls } from '../teamBoardTools.js';
import { toTeamBoardSnapshot } from '../teamBoardSnapshot.js';

const T = 'lead-v19';

function setup() {
  const sink = new MemoryTeamEventSink();
  const now = { t: 10_000 };
  /* bootAt = 0: 同一个进程里 (没重启), 只看报平安 */
  const owner = new TeamLedger(sink, () => now.t, 0);
  setTeamLedgerForTest(owner);
  const reader = () => new TeamLedger(sink, () => now.t, 0);
  return { sink, now, owner, reader };
}

afterEach(() => setTeamLedgerForTest(null));

describe('成员还活着吗 (报平安)', () => {
  it('派它的 runtime 一直在报平安: 别人重放也算在跑, 不管跑了多久', () => {
    const { now, owner, reader } = setup();
    owner.memberStart(T, { memberId: 'Codex-1', childSessionId: 'c1', model: 'codex' });
    let last = now.t;
    for (let i = 0; i < 20; i++) {
      now.t += TEAM_ALIVE_EVERY_MS;
      sweepTeamStalls(now.t, last, () => {});
      last = now.t;
    }
    expect(reader().view(T).members.get('Codex-1')!.status).not.toBe('interrupted');
    const snap = toTeamBoardSnapshot(reader().view(T));
    expect(snap.members[0].status).toMatch(/running|stalled/);
  });

  it('runtime 没了 (不再报平安, 也没收尾): 几分钟后主进程重放标「中断」, 排队拿掉', () => {
    const { now, owner, reader } = setup();
    owner.memberStart(T, { memberId: 'Pi-1', childSessionId: 'p1', model: 'pi' });
    owner.queued(T, 'q1', '写测试');
    sweepTeamStalls(now.t, now.t - TEAM_ALIVE_EVERY_MS, () => {});
    /* 刚没的那一两分钟还算在跑 (容忍丢两次平安) */
    now.t += TEAM_GONE_MS - 1_000;
    expect(reader().view(T).members.get('Pi-1')!.status).toBe('running');
    now.t += 2_000;
    const v = reader().view(T);
    expect(v.members.get('Pi-1')).toMatchObject({ status: 'interrupted', endedAt: 10_000 });
    expect(v.queued.size).toBe(0);
    expect(toTeamBoardSnapshot(v).members[0].status).toBe('interrupted');
  });

  it('刚派出、还没来得及报平安的不算没了', () => {
    const { now, owner, reader } = setup();
    owner.memberStart(T, { memberId: 'Agent-1', childSessionId: 'a1' });
    now.t += TEAM_ALIVE_EVERY_MS;
    expect(reader().view(T).members.get('Agent-1')!.status).toBe('running');
  });

  it('换上来的新 runtime: 看门狗把前一个 runtime 留下的「在跑」标中断并推给界面; 自己派的照常', () => {
    const { sink, now, owner } = setup();
    owner.memberStart(T, { memberId: 'Old-1', childSessionId: 'o1' });
    /* 旧 runtime 没了; 新 runtime 接手同一个会话, 又派了一个 */
    const fresh = new TeamLedger(sink, () => now.t, 0);
    setTeamLedgerForTest(fresh);
    fresh.memberStart(T, { memberId: 'New-1', childSessionId: 'n1' });
    const pushed: string[] = [];
    fresh.subscribe((teamId) => pushed.push(teamId));
    let last = now.t;
    for (let i = 0; i < 4; i++) {
      now.t += TEAM_ALIVE_EVERY_MS;
      sweepTeamStalls(now.t, last, () => {});
      last = now.t;
    }
    const v = fresh.view(T);
    expect(v.members.get('Old-1')!.status).toBe('interrupted');
    expect(v.members.get('New-1')!.status).toBe('running');
    expect(pushed).toContain(T);
  });

  it('别的 runtime 还活着 (平安只在库里, 内存视图是旧的): 复核账本后不误判', () => {
    const { sink, now, owner } = setup();
    owner.memberStart(T, { memberId: 'Live-1', childSessionId: 'l1' });
    const other = new TeamLedger(sink, () => now.t, 0);
    other.view(T); // 先加载, 之后 owner 的平安只进库、不进它的内存
    for (let i = 0; i < 5; i++) {
      now.t += TEAM_ALIVE_EVERY_MS;
      owner.heartbeat();
    }
    other.dropGone();
    expect(other.view(T).members.get('Live-1')!.status).toBe('running');
  });

  it('机器睡过一觉: 醒来先报平安, 不把睡着的时间算成 runtime 没了', () => {
    const { now, owner, reader } = setup();
    owner.memberStart(T, { memberId: 'Agent-2', childSessionId: 'a2' });
    const lastSweep = now.t;
    now.t += 30 * 60_000;
    sweepTeamStalls(now.t, lastSweep, () => {});
    expect(owner.view(T).members.get('Agent-2')!.status).toBe('running');
    expect(reader().view(T).members.get('Agent-2')!.status).toBe('running');
  });

  it('跑完的不受影响; 报平安的事件不会凭空造出成员', () => {
    const { now, owner, reader } = setup();
    owner.memberStart(T, { memberId: 'Done-1', childSessionId: 'd1' });
    owner.memberDone(T, 'Done-1', 'completed', 'ok');
    owner.heartbeat();
    now.t += TEAM_GONE_MS * 5;
    const v = reader().view(T);
    expect(v.members.get('Done-1')!.status).toBe('completed');
    expect(v.members.size).toBe(1);
  });

  it('从原始事件里找最后一次露面', () => {
    const evs = [
      { teamId: T, memberId: 'A', kind: 'member_start' as const, at: 1, data: {} },
      { teamId: T, memberId: 'lead', kind: 'queued' as const, at: 2, data: { key: 'q' } },
      { teamId: T, memberId: 'lead', kind: 'alive' as const, at: 9, data: { members: ['A'], queued: ['q'] } },
      { teamId: T, memberId: 'lead', kind: 'alive' as const, at: 12, data: { members: ['B'] } },
    ];
    expect(memberLastSeenIn(evs, 'A')).toBe(9);
    expect(queueLastSeenIn(evs, 'q')).toBe(9);
    expect(memberLastSeenIn(evs, 'C')).toBe(0);
  });
});
