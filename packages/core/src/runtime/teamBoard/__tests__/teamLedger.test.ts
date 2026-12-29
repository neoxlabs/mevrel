import { describe, it, expect } from 'vitest';
import { MemoryTeamEventSink, TeamLedger, LEAD_MEMBER_ID, pauseReasonOf } from '../teamLedger.js';
import { toTeamBoardSnapshot } from '../teamBoardSnapshot.js';
import { renderTeamSummary, renderTeamDetail, renderWriteConflictNote } from '../teamBoardText.js';

const T = 'session-lead';
function mk(now = { t: 1_000 }) {
  const sink = new MemoryTeamEventSink();
  return { sink, now, ledger: new TeamLedger(sink, () => now.t) };
}

describe('TeamLedger', () => {
  it('没组队的会话: resolve 返回 null, observeToolEnd 不记任何东西', () => {
    const { ledger, sink } = mk();
    expect(ledger.resolve('plain-session')).toBeNull();
    ledger.observeToolEnd('plain-session', { name: 'write_file', targetPath: '/w/a.py' });
    expect(sink.load('plain-session')).toHaveLength(0);
  });

  it('G-01 外部成员在等调用上限的空位: 摘要说是排队不是卡住, 看门狗不标卡住; 拿到空位恢复正常', () => {
    const now = { t: 1_000 };
    const { ledger } = mk(now);
    ledger.memberStart(T, { memberId: 'Pi-4', childSessionId: 'Pi-4', model: 'pi', agentType: 'external' });
    ledger.setWaitingSlot('Pi-4', 'Pi 1/1 running');
    now.t += 40_000;
    ledger.memberStalled(T, 'Pi-4', 400_000);
    expect(ledger.view(T).members.get('Pi-4')!.status).toBe('running');
    const s = renderTeamSummary(ledger.view(T), now.t);
    expect(s).toContain('queued 40s for a free slot (Pi 1/1 running');
    expect(s).toContain('do not re-dispatch');
    expect(toTeamBoardSnapshot(ledger.view(T)).members[0].waitingSlot).toBe('Pi 1/1 running');
    ledger.setWaitingSlot('Pi-4', null);
    expect(renderTeamSummary(ledger.view(T), now.t)).toMatch(/Pi-4 \[pi\]: running/);
    expect(toTeamBoardSnapshot(ledger.view(T)).members[0].waitingSlot).toBeUndefined();
  });

  it('派出成员后: 子会话认得出是谁, 写文件按真实路径记到它名下', () => {
    const { ledger } = mk();
    ledger.memberStart(T, { memberId: 'Agent-2', childSessionId: 'agent_Agent-2_1', role: '写代码', model: 'deepseek-v4.1-flash-promo', canExec: false });
    expect(ledger.resolve('agent_Agent-2_1')).toEqual({ teamId: T, memberId: 'Agent-2' });
    expect(ledger.resolve(T)).toEqual({ teamId: T, memberId: LEAD_MEMBER_ID });

    ledger.observeToolEnd('agent_Agent-2_1', { name: 'write_file', targetPath: 'todo.py' }, '/w');
    expect(ledger.runningWritersOf(T, '/w/todo.py')).toHaveLength(1);
    expect(ledger.runningWritersOf(T, '/w/todo.py', 'Agent-2')).toHaveLength(0);
  });

  it('一次写多个文件 (files: [...]) 每个都记上 (真机: 6 个写代码成员里 5 个看板上没文件)', () => {
    const { ledger } = mk();
    ledger.memberStart(T, { memberId: 'Agent-5', childSessionId: 'c5' });
    ledger.observeToolEnd('c5', { name: 'write_file', args: { files: [{ file_path: 'textkit/dates.py', content: '' }, { file_path: 'tests/test_dates.py', content: '' }] } }, '/w');
    expect([...ledger.view(T).members.get('Agent-5')!.files.keys()].sort()).toEqual(['/w/tests/test_dates.py', '/w/textkit/dates.py']);
  });

  it('子 agent 宿主拿 agentId 当会话 id 时也认得出 (真机: 落库会话 id 是 Agent-1#3)', () => {
    const { ledger } = mk();
    ledger.memberStart(T, { memberId: 'Agent-1#3', childSessionId: 'agent_Agent-1#3_1' });
    ledger.observeToolEnd('Agent-1#3', { name: 'write_file', targetPath: '/w/DESIGN.md' });
    expect(ledger.view(T).members.get('Agent-1#3')!.files.has('/w/DESIGN.md')).toBe(true);
  });

  it('检查结果来自真实执行的命令, 普通命令不进看板', () => {
    const { ledger } = mk();
    ledger.memberStart(T, { memberId: 'Agent-1', childSessionId: 'c1' });
    ledger.observeToolEnd('c1', { name: 'execute_shell', args: { command: 'ls -la' }, success: true, output: 'x' });
    ledger.observeToolEnd('c1', { name: 'execute_shell', args: { command: '.venv/bin/python -m pytest -q' }, success: true, output: '....\n16 passed in 0.02s' });
    ledger.observeToolEnd('c1', { name: 'execute_shell', args: { command: 'rm -rf .pytest_cache && find . | sort' }, success: true, output: 'x' });
    const m = ledger.view(T).members.get('Agent-1')!;
    expect(m.checkCount).toBe(1);
    expect(m.lastCheck).toMatchObject({ ok: true, tail: expect.stringContaining('16 passed') });
    for (const cmd of ['cd /w && python3 -m pytest -q', 'npm run test', 'npx tsc --noEmit', 'go test ./...', 'make']) {
      ledger.observeToolEnd('c1', { name: 'execute_shell', args: { command: cmd }, success: true, output: '' });
    }
    expect(m.checkCount).toBe(6);
  });

  it('收尾后不再算「在跑」, 它说的 (claim) 和真实检查并列', () => {
    const { ledger, now } = mk();
    ledger.memberStart(T, { memberId: 'Agent-2', childSessionId: 'c2', role: '写代码', model: 'm' });
    ledger.observeToolEnd('c2', { name: 'execute_shell', args: { command: 'pytest -q' }, success: true, output: '16 passed' });
    now.t += 60_000;
    ledger.memberDone(T, 'Agent-2', 'completed', '19 passed, all good');
    expect(ledger.runningMembers(T)).toHaveLength(0);
    const detail = renderTeamDetail(ledger.view(T), now.t, '/w', 'Agent-2');
    expect(detail).toContain('16 passed');
    expect(detail).toContain('not verified');
    expect(detail).toContain('19 passed, all good');
  });

  it('重启后重放: 已交付的保持, 在跑的标成中断, 子会话映射也恢复', () => {
    const { ledger, sink } = mk();
    ledger.setRoles(T, [{ role: '规划', model: 'glm-5.3-flash' }]);
    ledger.memberStart(T, { memberId: 'Agent-1', childSessionId: 'c1' });
    ledger.memberDone(T, 'Agent-1', 'completed');
    ledger.memberStart(T, { memberId: 'Agent-2', childSessionId: 'c2' });

    const reborn = new TeamLedger(sink);
    const v = reborn.view(T);
    expect(v.roles[0].model).toBe('glm-5.3-flash');
    expect(v.members.get('Agent-1')!.status).toBe('completed');
    expect(v.members.get('Agent-2')!.status).toBe('interrupted');
    expect(reborn.resolve('c2')).toEqual({ teamId: T, memberId: 'Agent-2' });
  });

  it('长时间没动静 → stalled; 再有动静就回到 running', () => {
    const { ledger } = mk();
    ledger.memberStart(T, { memberId: 'Agent-3', childSessionId: 'c3' });
    ledger.memberStalled(T, 'Agent-3', 300_000);
    expect(ledger.view(T).members.get('Agent-3')!.status).toBe('stalled');
    ledger.observeToolEnd('c3', { name: 'edit', targetPath: '/w/x.ts' });
    expect(ledger.view(T).members.get('Agent-3')!.status).toBe('running');
  });

  it('按角色名查分工 (不区分大小写)', () => {
    const { ledger } = mk();
    ledger.setRoles(T, [{ role: 'Reviewer', model: 'mimo-v2.6-flash' }]);
    expect(ledger.roleModel(T, 'reviewer')?.model).toBe('mimo-v2.6-flash');
    expect(ledger.roleModel(T, '规划')).toBeUndefined();
  });
});

describe('看板文字', () => {
  it('摘要: 在跑的成员带它正在改的文件和真实检查; 不会把它的自述当事实', () => {
    const { ledger, now } = mk();
    ledger.setRoles(T, [{ role: '写代码', model: 'deepseek-v4.1-flash-promo' }]);
    ledger.memberStart(T, { memberId: 'Agent-2', childSessionId: 'c2', role: '写代码', model: 'deepseek-v4.1-flash-promo' });
    ledger.observeToolEnd('c2', { name: 'write_file', targetPath: '/w/todo.py' });
    ledger.observeToolEnd('c2', { name: 'execute_shell', args: { command: 'pytest -q' }, success: false, output: '1 failed, 15 passed' });
    now.t += 120_000;
    const s = renderTeamSummary(ledger.view(T), now.t, '/w');
    expect(s).toContain('Agent-2 [写代码 · deepseek-v4.1-flash-promo]');
    expect(s).toContain('editing todo.py');
    expect(s).toContain('FAILED');
    expect(s).toContain('Avoid files they are editing');
    expect(s).toContain('do not sleep, poll or block');
    expect(s).toContain('end your turn');
  });

  it('不能执行命令的成员: 摘要里写明它的产出没验证过', () => {
    const { ledger, now } = mk();
    ledger.memberStart(T, { memberId: 'Agent-2', childSessionId: 'c2', canExec: false });
    expect(renderTeamSummary(ledger.view(T), now.t)).toContain('cannot run commands');
  });

  it('写冲突提示带上是谁、哪个文件', () => {
    const { ledger } = mk();
    ledger.memberStart(T, { memberId: 'Agent-2', childSessionId: 'c2', role: '写代码' });
    const note = renderWriteConflictNote(ledger.runningMembers(T), '/w/test_todo.py', '/w');
    expect(note).toContain('Agent-2 (写代码)');
    expect(note).toContain('test_todo.py');
  });

  it('外因停下记「暂停」, 重放后还在; 登录 / 额度问题不算外因 (11-15 真机: Pi 交付前网络断了被记成没做成)', () => {
    expect(pauseReasonOf("Pi: Connection error.: Client network socket disconnected before secure TLS connection was established (ECONNRESET)")).toBe('network');
    expect(pauseReasonOf('Codex: 429 Too Many Requests')).toBe('rate_limit');
    expect(pauseReasonOf('Kimi: 503 Service Unavailable')).toBe('upstream');
    expect(pauseReasonOf('Pi: 401: {"error":"invalid api key"}')).toBeUndefined();
    expect(pauseReasonOf('Codex: quota exceeded')).toBeUndefined();
    expect(pauseReasonOf('Pi: done\n\nthen ECONNRESET happened later')).toBeUndefined();

    const { ledger, sink } = mk();
    ledger.memberStart(T, { memberId: 'Pi-1', childSessionId: 'p1' });
    ledger.memberDone(T, 'Pi-1', 'paused', 'net', 'network');
    expect(ledger.view(T).members.get('Pi-1')).toMatchObject({ status: 'paused', pauseReason: 'network' });
    const again = new TeamLedger(sink, () => 2_000);
    expect(again.view(T).members.get('Pi-1')).toMatchObject({ status: 'paused', pauseReason: 'network' });
    expect(renderTeamSummary(again.view(T), 2_000)).toMatch(/paused — network dropped, not a failure/);
  });

  it('看板快照带统筹最后一次检查 (合并后的真结果)', () => {
    const { ledger } = mk();
    ledger.memberStart(T, { memberId: 'Codex-2', childSessionId: 'c2' });
    ledger.observeToolEnd(T, { name: 'execute_shell', args: { command: 'python -m pytest -q' }, success: true, output: '23 passed in 0.1s' });
    expect(toTeamBoardSnapshot(ledger.view(T)).leadCheck).toMatchObject({ ok: true, tail: expect.stringContaining('23 passed') });
  });

  it('外部成员的续上信息 (它自己的会话 id / 副本) 重启后还在 —— 隔夜再派能接上它的会话 (V-21)', () => {
    const { ledger, sink } = mk();
    ledger.memberStart(T, { memberId: 'Codex-1', childSessionId: 'Codex-1', model: 'codex', agentType: 'external' });
    const ext = { executorId: 'codex', workDir: '/w', description: '改登录页', teamRole: '写代码', resume: { id: 'thread_9f2c', worktree: { path: '/w/.neox-wt/codex-1', branch: 'neox/codex-1' } } };
    ledger.memberExternalResume(T, 'Codex-1', ext);
    ledger.memberDone(T, 'Codex-1', 'completed', '改好了');
    const reborn = new TeamLedger(sink, () => 9_000_000);
    const m = reborn.view(T).members.get('Codex-1')!;
    expect(m.external).toEqual(ext);
    /* 只是记下次怎么接, 不算动静: 状态照旧是交付了 */
    expect(m.status).toBe('completed');
  });

  it('没成员也没分工: 不出摘要', () => {
    const { ledger } = mk();
    expect(renderTeamSummary(ledger.view(T), 0)).toBe('');
  });
});
