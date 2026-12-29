import { describe, it, expect, beforeEach } from 'vitest';
import { runWithSessionScope } from '@mevrel/kernel';
import { MemoryTeamEventSink, TeamLedger, setTeamLedgerForTest, summarizeCheckOutput } from '../teamLedger.js';
import { createTeamBoardTools, matchModel, sweepTeamStalls, teamWriteNote, STALL_MS, isTeamNotification } from '../teamBoardTools.js';
import { getBackgroundTaskNotifier, __resetBackgroundTaskNotifierForTest } from '../../shell/backgroundTaskNotifier.js';
import { registerExternalExecutor, __resetExternalExecutorsForTest } from '../../agent/externalAgents.js';
import { renderTeamSummary } from '../teamBoardText.js';
import { runInSubAgentSession } from '../../agent/subAgentContext.js';

const CATALOG = [
  { id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash' },
  { id: 'deepseek-v4.1-flash-promo', name: 'DeepSeek V4.1 Flash 特惠版' },
  { id: 'deepseek-v4.1-flash-eco', name: 'DeepSeek V4.1 Flash 经济版' },
  { id: 'glm-5.3-flash', name: 'GLM-5.3 Flash' },
  { id: 'mimo-v2.6-flash', name: 'MiMo V2.6 Flash' },
];

let ledger: TeamLedger;
let now = { t: 1_000_000 };
beforeEach(() => {
  now = { t: 1_000_000 };
  ledger = new TeamLedger(new MemoryTeamEventSink(), () => now.t);
  setTeamLedgerForTest(ledger);
});

describe('matchModel —— 用户怎么说就怎么认', () => {
  it('显示名 / 口语 / 特惠 / 经济', () => {
    expect(matchModel('GLM-5.3 Flash', CATALOG)).toBe('glm-5.3-flash');
    expect(matchModel('DeepSeek V4.1 Flash 特惠版', CATALOG)).toBe('deepseek-v4.1-flash-promo');
    expect(matchModel('deepseek v4.1 flash', CATALOG)).toBe('deepseek-v4.1-flash');
    expect(matchModel('DeepSeek V4.1 Flash 经济版', CATALOG)).toBe('deepseek-v4.1-flash-eco');
    expect(matchModel('mimo-v2.6-flash', CATALOG)).toBe('mimo-v2.6-flash');
    expect(matchModel('gpt-9-ultra', CATALOG)).toBeNull();
  });
});

describe('assign_roles / team_status', () => {
  const tools = () => createTeamBoardTools({ sessionId: 'lead-1', workDir: '/w', listModels: () => CATALOG });

  it('记分工; 再调一次只改那一个角色', async () => {
    const [assign] = tools();
    await assign.function({ roles: [{ role: '规划', model: 'GLM-5.3 Flash' }, { role: '写代码', model: 'DeepSeek V4.1 Flash 特惠版' }] });
    expect(ledger.roleModel('lead-1', '写代码')?.model).toBe('deepseek-v4.1-flash-promo');
    await assign.function({ roles: [{ role: '写代码', model: 'MiMo V2.6 Flash' }] });
    expect(ledger.view('lead-1').roles.map((r) => `${r.role}=${r.model}`)).toEqual(['规划=glm-5.3-flash', '写代码=mimo-v2.6-flash']);
  });

  it('对不上的模型: 一个都不记, 把候选列出来', async () => {
    const [assign] = tools();
    const out = String(await assign.function({ roles: [{ role: '规划', model: 'GLM-5.3 Flash' }, { role: '验收', model: 'gpt-9-ultra' }] }));
    expect(out).toContain('Could not match');
    expect(out).toContain('glm-5.3-flash');
    expect(ledger.view('lead-1').roles).toHaveLength(0);
  });

  it('team_status 没组队时说清楚', async () => {
    const [, status] = tools();
    expect(String(await status.function({}))).toContain('No team yet');
  });
});

describe('排队', () => {
  it('排队的出现在看板上, 开跑后消失; 重启后排队清空', () => {
    ledger.queued('lead-1', 'q1', '写测试', '写代码');
    expect(renderTeamSummary(ledger.view('lead-1'), now.t)).toContain('Queued 1');
    ledger.dequeued('lead-1', 'q1');
    expect(ledger.view('lead-1').queued.size).toBe(0);
  });
});

describe('成员看门狗', () => {
  it('8 分钟没有任何工具调用 → stalled + 叫醒统筹; 有动静就恢复', () => {
    ledger.memberStart('lead-1', { memberId: 'Agent-2', childSessionId: 'c2', role: '写代码', model: 'm' });
    const alerts: string[] = [];
    now.t += STALL_MS + 1000;
    sweepTeamStalls(now.t, now.t - 60_000, (_t, xml) => alerts.push(xml));
    expect(ledger.view('lead-1').members.get('Agent-2')!.status).toBe('stalled');
    expect(alerts[0]).toContain('Agent-2');
    ledger.touch('c2');
    expect(ledger.view('lead-1').members.get('Agent-2')!.status).toBe('running');
  });

  it('被判过卡住的成员后来交付了: 收尾成已交付, 不会永远挂着「卡住」', () => {
    ledger.memberStart('lead-1', { memberId: 'Agent-2', childSessionId: 'c2' });
    now.t += STALL_MS + 1000;
    sweepTeamStalls(now.t, now.t - 60_000, () => {});
    ledger.memberDone('lead-1', 'Agent-2', 'completed', 'done');
    expect(ledger.view('lead-1').members.get('Agent-2')!.status).toBe('completed');
  });

  it('机器睡过一觉 (两次扫描隔了很久): 不判卡死, 从醒来重新计时', () => {
    ledger.memberStart('lead-1', { memberId: 'Agent-2', childSessionId: 'c2' });
    const alerts: string[] = [];
    const lastSweep = now.t;
    now.t += 23 * 60_000; // 合盖 23 分钟
    sweepTeamStalls(now.t, lastSweep, (_t, xml) => alerts.push(xml));
    expect(alerts).toHaveLength(0);
    expect(ledger.view('lead-1').members.get('Agent-2')!.status).toBe('running');
  });

  it('普通工具调用 (读文件) 也算动静, 不会被误判', () => {
    ledger.memberStart('lead-1', { memberId: 'Agent-2', childSessionId: 'c2' });
    now.t += STALL_MS - 1000;
    ledger.observeToolEnd('c2', { name: 'readfile', targetPath: '/w/a.py' });
    now.t += 5000;
    const alerts: string[] = [];
    sweepTeamStalls(now.t, now.t - 60_000, (_t, xml) => alerts.push(xml));
    expect(alerts).toHaveLength(0);
  });
});

describe('分工: 本机外部 agent (插件登记的 Codex / DeepSeek Harness)', () => {
  it('「写代码交给 Codex, 验收让 dsh 来」照记, 并说清楚走 agent 派、别自己在 shell 里跑 (真机: 主 agent 自己 codex exec 同步干等)', async () => {
    __resetExternalExecutorsForTest();
    const ex = (id: string, name: string, aliases: string[]) => ({ id, name, aliases, available: () => true, run: async () => ({ ok: true, text: '' }) });
    registerExternalExecutor(ex('codex', 'Codex', ['codex']));
    registerExternalExecutor(ex('deepseek_harness', 'DeepSeek Harness', ['dsh']));
    const [assign] = createTeamBoardTools({ sessionId: 'lead-1', listModels: () => CATALOG });
    const out = String(await assign.function({ roles: [{ role: '写代码', model: 'Codex' }, { role: '验收', model: 'dsh' }] }));
    expect(ledger.view('lead-1').roles.map((r) => `${r.role}=${r.model}`)).toEqual(['写代码=codex', '验收=deepseek_harness']);
    expect(out).toContain('agent(role');
    expect(out).toContain('Do NOT run their CLI in the shell');
  });
});

describe('分工: 统筹用自己的模型', () => {
  it('没写模型 / 写「主代理」都记成统筹自己的模型, 不再整批拒掉', async () => {
    const [assign] = createTeamBoardTools({ sessionId: 'lead-1', listModels: () => CATALOG, leadModel: () => 'deepseek-v4.1-flash-promo' });
    const out = String(await assign.function({ roles: [{ role: '统筹', model: '主代理' }, { role: '验收' }, { role: '写代码', model: 'GLM-5.3 Flash' }] }));
    expect(out).not.toContain('ERROR');
    expect(ledger.view('lead-1').roles.map((r) => `${r.role}=${r.model}`)).toEqual([
      '统筹=deepseek-v4.1-flash-promo', '验收=deepseek-v4.1-flash-promo', '写代码=glm-5.3-flash',
    ]);
  });
});

describe('交付在统筹一轮没结束时就送到 / wait_agents', () => {
  const completion = (id: string) => ({ kind: 'agent' as const, command: `task-agent:${id}`, status: 'completed' as const });

  beforeEach(() => { __resetBackgroundTaskNotifierForTest(); });

  it('交互会话默认不给 wait_agents (默认异步: 结束这一轮等交付叫醒, 用户随时能插话)', () => {
    const names = createTeamBoardTools({ sessionId: 'lead-1', listModels: () => CATALOG }).map((t) => t.name);
    expect(names).not.toContain('wait_agents');
  });

  it('收件箱只挑团队的通知, 后台 shell 进程的留着', () => {
    const n = getBackgroundTaskNotifier();
    n.enqueueMessageForSession('lead-1', '<agent-completion>A</agent-completion>', { ...completion('A'), noAutoResume: true });
    n.enqueueMessageForSession('lead-1', '<background-task-notification/>', { kind: 'process', command: 'npm run dev', noAutoResume: true });
    const got = n.drainMatchingForSession('lead-1', isTeamNotification);
    expect(got.map((x) => x.xml)).toEqual(['<agent-completion>A</agent-completion>']);
    expect(n.hasNotificationsFor('lead-1')).toBe(true);
  });

  it('wait_agents: 没人在跑立刻返回; 有人在跑就等到交付, 带回原文', async () => {
    const [, , wait] = createTeamBoardTools({ sessionId: 'lead-1', listModels: () => CATALOG, offerWait: true });
    expect(String(await wait.function({}))).toContain('Nothing to wait for');
    ledger.memberStart('lead-1', { memberId: 'Agent-2', childSessionId: 'c2' });
    const p = wait.function({});
    setTimeout(() => getBackgroundTaskNotifier().enqueueMessageForSession('lead-1', '<agent-completion>B done</agent-completion>', { ...completion('B'), noAutoResume: true }), 20);
    expect(String(await p)).toContain('B done');
    expect(getBackgroundTaskNotifier().hasNotificationsFor('lead-1')).toBe(false);
  });

  it('wait_agents only confirms a live wait for a running member', async () => {
    ledger.memberStart('lead-1', { memberId: 'Agent-2', childSessionId: 'c2' });
    const [, , wait] = createTeamBoardTools({ sessionId: 'lead-1', listModels: () => CATALOG, offerWait: true });
    const raw = await wait.function({ timeout_minutes: 0.0001 });
    expect(JSON.parse(String(raw))).toMatchObject({ wait_outcome: 'timeout', running_members: 1 });
  });

  it('wait_agents: 被打断就回来', async () => {
    ledger.memberStart('lead-1', { memberId: 'Agent-2', childSessionId: 'c2' });
    const [, , wait] = createTeamBoardTools({ sessionId: 'lead-1', listModels: () => CATALOG, offerWait: true });
    const ac = new AbortController();
    const p = wait.function({}, { signal: ac.signal });
    ac.abort();
    expect(String(await p)).toContain('interrupted');
  });
});

describe('重启后 (11-15 用户: 用户都关了, 断了就断了 —— 不再开机叫醒统筹)', () => {
  it('上次在跑的成员照实记「中断」, 写过的文件和任务原话还在 (用户点「继续」时交接用)', () => {
    const sink = new MemoryTeamEventSink();
    const before = new TeamLedger(sink, () => 1_000, 0);
    before.memberStart('lead-9', { memberId: 'ledger-dev', childSessionId: 'c', role: '写代码', description: '写 ledger.py', task: '实现 ledger.py 15 个函数' });
    before.observeToolEnd('c', { name: 'write_file', targetPath: '/w/ledger.py' });

    /* 进程重启 */
    const after = new TeamLedger(sink, () => 5_000, 2_000);
    const m = after.view('lead-9').members.get('ledger-dev')!;
    expect(m.status).toBe('interrupted');
    expect(m.task).toContain('15 个函数');
    expect(m.files.has('/w/ledger.py')).toBe(true);
  });

  it('接着干: 同一个成员再开跑, 文件保留、轮次 +1、又算在跑', () => {
    ledger.memberStart('lead-1', { memberId: 'Agent-2', childSessionId: 'c2', task: '原任务' });
    ledger.observeToolEnd('c2', { name: 'write_file', targetPath: '/w/a.py' });
    ledger.memberDone('lead-1', 'Agent-2', 'completed', 'ok');
    ledger.memberStart('lead-1', { memberId: 'Agent-2', childSessionId: 'c2b' });
    const m = ledger.view('lead-1').members.get('Agent-2')!;
    expect(m.status).toBe('running');
    expect(m.rounds).toBe(2);
    expect(m.files.has('/w/a.py')).toBe(true);
    expect(m.task).toBe('原任务');
    expect(m.claim).toBeUndefined();
  });
});

describe('检查结果摘要', () => {
  it('取结论行, 不取工具附的装饰 (真机: 看板上显示 exit=0 | ━━━━)', () => {
    expect(summarizeCheckOutput('....\n============ 1 passed in 0.01s ============\npytest 9.2.0\n━━━━━━━━━━')).toBe('1 passed in 0.01s');
    expect(summarizeCheckOutput('.....   [100%]\nexit=0\n━━━━━━━━')).toBe('.....   [100%]');
    expect(summarizeCheckOutput('FAILED tests/test_a.py::test_x - assert 1 == 2\n==== 1 failed, 15 passed in 0.3s ====')).toBe('1 failed, 15 passed in 0.3s');
  });
});

describe('写文件轻提醒', () => {
  it('统筹写在跑成员正在改的文件: 附一句提醒; 成员自己写不提醒', () => {
    ledger.memberStart('lead-1', { memberId: 'Agent-2', childSessionId: 'c2', role: '写代码' });
    ledger.observeToolEnd('c2', { name: 'write_file', targetPath: '/w/todo.py' });
    const leadNote = runWithSessionScope({ sessionId: 'lead-1', workspaceRoot: '/w' }, () => teamWriteNote(['todo.py']));
    expect(leadNote).toContain('Agent-2 (写代码)');
    const selfNote = runWithSessionScope({ sessionId: 'lead-1', workspaceRoot: '/w' },
      () => runInSubAgentSession('Agent-2', () => teamWriteNote(['todo.py'])));
    expect(selfNote).toBe('');
  });

  it('没组队的会话: 永远不提醒', () => {
    expect(runWithSessionScope({ sessionId: 'solo', workspaceRoot: '/w' }, () => teamWriteNote(['a.py']))).toBe('');
  });
});
