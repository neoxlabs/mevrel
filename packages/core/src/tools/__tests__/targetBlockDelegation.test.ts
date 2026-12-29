import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';

const enqueued: string[] = [];
vi.mock('../../runtime/shell/backgroundTaskNotifier.js', () => ({
  getBackgroundTaskNotifier: () => ({
    enqueueMessageForSession: (_sid: string, msg: string) => { enqueued.push(msg); },
  }),
}));
vi.mock('../../runtime/agentThreadContext.js', () => ({
  getAgentThreadContext: () => ({ checkCanSpawnOrThrow: () => {} }),
}));
vi.mock('@mevrel/platform/platform/osNotifier.js', () => ({ sendOsNotification: vi.fn() }));

import {
  activateTargetFromCommand, planTargetTool, planBlockTool, checkTargetDoneTool,
  grantTargetConsent, runWithTargetSession, resetTargetMode, getCurrentTargetPlan,
  checkTargetBlockClaim, bindTargetBlock, noteTargetMemberFinished, noteTargetMemberStarted,
  targetBlockNoteFor, getTargetContinuationPrompt, adoptRunningMembersAsBlocks,
  activateTargetTool, rememberUserText,
} from '../targetModeTools.js';
import { MemoryTeamEventSink, TeamLedger, setTeamLedgerForTest } from '../../runtime/teamBoard/teamLedger.js';
import { BackgroundAgentManager } from '../../runtime/agent/backgroundAgent.js';
import { createAgentTool } from '../../runtime/agent/agentTool.js';
import { registerExternalExecutor, __resetExternalExecutorsForTest } from '../../runtime/agent/externalAgents.js';

const SID = 'test-session-target-team';
const call = <T>(fn: () => T): T => runWithTargetSession(SID, fn);
const parse = (s: string) => JSON.parse(s) as Record<string, any>;
const block = (id: string) => getCurrentTargetPlan(SID)!.sub_missions.find((b) => b.id === id)!;

let ledger: TeamLedger;
/** 成员开跑 (账本里 running) + 块绑到它名下 —— 等于 agent({ block }) 派出去 */
function dispatch(blockId: string, memberId: string): void {
  ledger.memberStart(SID, { memberId, description: `do ${blockId}` });
  expect(checkTargetBlockClaim(SID, blockId)).toEqual({ ok: true, bind: true });
  bindTargetBlock(SID, blockId, memberId);
}

beforeEach(async () => {
  enqueued.length = 0;
  ledger = new TeamLedger(new MemoryTeamEventSink());
  setTeamLedgerForTest(ledger);
  await call(() => resetTargetMode());
  grantTargetConsent(SID);
  call(() => activateTargetFromCommand('完成 #3015-#3020 六条需求'));
  await call(() => planTargetTool.function({
    target: '完成 #3015-#3020 六条需求',
    sub_missions: [
      { id: 'b1', description: '#3015 官网移动端适配', success_criteria: '390/768/1440 无横向溢出' },
      { id: 'b2', description: '#3016 功能演示板块', success_criteria: '三个场景可切换' },
      { id: 'b3', description: '#3017 品牌配置统一' },
      { id: 'b4', description: '#3018 演示数据' },
    ],
  }, undefined as any));
});

afterEach(() => {
  setTeamLedgerForTest(null);
  __resetExternalExecutorsForTest();
});

describe('块交给成员', () => {
  it('几个成员各做一块: 多块同时进行中, 各记在自己名下', () => {
    dispatch('b1', 'Agent-1');
    dispatch('b2', 'Agent-2');
    expect(block('b1')).toMatchObject({ status: 'in_progress', owner: 'Agent-1' });
    expect(block('b2')).toMatchObject({ status: 'in_progress', owner: 'Agent-2' });
  });

  it('统筹自己开一块, 不动成员名下的块; 统筹手上仍只有一块', async () => {
    dispatch('b1', 'Agent-1');
    await call(() => planBlockTool.function({ op: 'start', id: 'b3' }, undefined as any));
    await call(() => planBlockTool.function({ op: 'start', id: 'b4' }, undefined as any));
    expect(block('b1')).toMatchObject({ status: 'in_progress', owner: 'Agent-1' });
    expect(block('b3').status).toBe('pending');
    expect(block('b4').status).toBe('in_progress');
    expect(block('b4').owner).toBeUndefined();
  });

  it('同一块不能派第二个人; 成员收尾后可以换人', () => {
    dispatch('b1', 'Agent-1');
    const again = checkTargetBlockClaim(SID, 'b1');
    expect(again.ok).toBe(false);
    expect((again as any).error).toMatch(/Agent-1/);
    ledger.memberDone(SID, 'Agent-1', 'failed', 'ECONN?');
    noteTargetMemberFinished(SID, 'Agent-1', 'failed');
    expect(checkTargetBlockClaim(SID, 'b1')).toEqual({ ok: true, bind: true });
  });

  it('不存在 / 已完成的块直接报错; 没开目标时 block 不起作用', async () => {
    expect(checkTargetBlockClaim(SID, 'b99').ok).toBe(false);
    await call(() => planBlockTool.function({ op: 'complete', id: 'b4', evidence: '演示数据已导入, 页面看到 12 条' }, undefined as any));
    expect(checkTargetBlockClaim(SID, 'b4').ok).toBe(false);
    expect(checkTargetBlockClaim('some-other-session', 'b1')).toEqual({ ok: true, bind: false });
  });
});

describe('交付 → 核验 → 完成 / 返工', () => {
  it('交付后待核验; 核验通过才完成', async () => {
    dispatch('b1', 'Agent-1');
    ledger.memberDone(SID, 'Agent-1', 'completed', '做完了');
    noteTargetMemberFinished(SID, 'Agent-1', 'completed');
    expect(block('b1')).toMatchObject({ status: 'review', owner: 'Agent-1' });
    const r = parse(await call(() => planBlockTool.function(
      { op: 'complete', id: 'b1', evidence: '我在 390/768/1440 三档截图核过, 无横向溢出' }, undefined as any)));
    expect(r.ok).toBe(true);
    expect(block('b1').status).toBe('completed');
    expect(block('b1').owner).toBe('Agent-1');   /* 留痕: 谁做的 */
  });

  it('核验不通过让成员返工: 它再开跑时块自动回到进行中', () => {
    dispatch('b2', 'Agent-2');
    ledger.memberDone(SID, 'Agent-2', 'completed');
    noteTargetMemberFinished(SID, 'Agent-2', 'completed');
    expect(block('b2').status).toBe('review');
    ledger.memberStart(SID, { memberId: 'Agent-2' });   /* send_message 返工 */
    noteTargetMemberStarted(SID, 'Agent-2');
    expect(block('b2')).toMatchObject({ status: 'in_progress', owner: 'Agent-2' });
  });

  it('成员失败 / 被停 / 外因暂停: 退回待办, 仍记在它名下', () => {
    dispatch('b1', 'Agent-1');
    dispatch('b2', 'Agent-2');
    dispatch('b3', 'Agent-3');
    noteTargetMemberFinished(SID, 'Agent-1', 'failed');
    noteTargetMemberFinished(SID, 'Agent-2', 'aborted');
    noteTargetMemberFinished(SID, 'Agent-3', 'paused');
    for (const [id, owner] of [['b1', 'Agent-1'], ['b2', 'Agent-2'], ['b3', 'Agent-3']]) {
      expect(block(id)).toMatchObject({ status: 'pending', owner });
    }
  });

  it('成员还在做: 统筹不能抢着 start / complete / drop', async () => {
    dispatch('b1', 'Agent-1');
    for (const args of [
      { op: 'start', id: 'b1' },
      { op: 'complete', id: 'b1', evidence: 'x' },
      { op: 'drop', id: 'b1', why: 'x' },
    ]) {
      const r = parse(await call(() => planBlockTool.function(args, undefined as any)));
      expect(r.error).toMatch(/Agent-1.*still running/);
    }
    expect(block('b1')).toMatchObject({ status: 'in_progress', owner: 'Agent-1' });
  });

  it('成员停了之后统筹可以亲自接手, 块不再记在原成员名下', async () => {
    dispatch('b1', 'Agent-1');
    ledger.memberDone(SID, 'Agent-1', 'failed');
    noteTargetMemberFinished(SID, 'Agent-1', 'failed');
    const r = parse(await call(() => planBlockTool.function({ op: 'start', id: 'b1' }, undefined as any)));
    expect(r.ok).toBe(true);
    expect(block('b1').status).toBe('in_progress');
    expect(block('b1').owner).toBeUndefined();
  });

  it('有块待核验或在成员手上时不许宣布达成, 并说明块在谁手上', async () => {
    dispatch('b1', 'Agent-1');
    dispatch('b2', 'Agent-2');
    noteTargetMemberFinished(SID, 'Agent-2', 'completed');
    for (const id of ['b3', 'b4']) {
      await call(() => planBlockTool.function({ op: 'complete', id, evidence: `${id} 亲自核过` }, undefined as any));
    }
    const r = parse(await call(() => checkTargetDoneTool.function({ done: true, reason: '都派出去了' }, undefined as any)));
    expect(r.ok).toBe(false);
    expect(r.openBlocks).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'b1', owner: 'Agent-1', status: 'in_progress' }),
      expect.objectContaining({ id: 'b2', owner: 'Agent-2', status: 'review' }),
    ]));
    expect(r.members).toMatch(/running members/);
  });

  it('重新 plan_target: 成员名下没完成的块原样接过来', async () => {
    dispatch('b1', 'Agent-1');
    await call(() => planTargetTool.function({
      target: '完成 #3015-#3020 六条需求',
      sub_missions: [
        { id: 'b1', description: '#3015 官网移动端适配 (含汉堡菜单)' },
        { id: 'b2', description: '#3016 功能演示板块' },
        { id: 'b5', description: '#3019 APP 工作台演示入口' },
      ],
    }, undefined as any));
    expect(block('b1')).toMatchObject({ status: 'in_progress', owner: 'Agent-1', description: '#3015 官网移动端适配 (含汉堡菜单)' });
    expect(block('b5').status).toBe('pending');
  });
});

describe('给统筹看的文字', () => {
  it('交付通知里带验收标准和核验办法; 没按块派的成员没有这段', () => {
    dispatch('b1', 'Agent-1');
    noteTargetMemberFinished(SID, 'Agent-1', 'completed');
    const note = targetBlockNoteFor(SID, 'Agent-1');
    expect(note).toContain('<target-block id="b1" state="delivered">');
    expect(note).toContain('390/768/1440 无横向溢出');
    expect(note).toMatch(/plan_block complete\(b1/);
    expect(note).toMatch(/send_message/);
    expect(targetBlockNoteFor(SID, 'Agent-9')).toBe('');
  });

  it('用户停掉的成员: 不让统筹自作主张重派', () => {
    dispatch('b2', 'Agent-2');
    noteTargetMemberFinished(SID, 'Agent-2', 'aborted');
    const note = targetBlockNoteFor(SID, 'Agent-2', { stoppedByUser: true });
    expect(note).toContain('state="back-to-pending"');
    expect(note).not.toMatch(/agent\(\{ block/);
  });

  it('续跑提示列出谁在做哪块、哪块等核验', () => {
    dispatch('b1', 'Agent-1');
    dispatch('b2', 'Agent-2');
    noteTargetMemberFinished(SID, 'Agent-2', 'completed');
    const p = getTargetContinuationPrompt(3, SID)!;
    expect(p).toMatch(/b1 @Agent-1/);
    expect(p).toMatch(/b2 @Agent-2/);
    expect(p).toMatch(/核验|verify/i);
  });

  it('plan_block 摘要里列出成员名下的块', async () => {
    dispatch('b1', 'Agent-1');
    const r = parse(await call(() => planBlockTool.function({ op: 'start', id: 'b3' }, undefined as any)));
    expect(r.current.id).toBe('b3');
    expect(r.delegated).toEqual([{ id: 'b1', owner: 'Agent-1', state: 'working' }]);
  });
});

describe('目标里没拆块就派了成员: 一人一块自动记 (12-15 真跑三次都是这样)', () => {
  beforeEach(async () => {
    /* 换成刚激活、一块都没拆的目标 */
    await call(() => resetTargetMode());
    grantTargetConsent(SID);
    call(() => activateTargetFromCommand('用 3 个 Agent 并行完成三条需求'));
  });

  it('干活的成员记成 m1/m2, 查资料的成员不记', () => {
    ledger.memberStart(SID, { memberId: 'Agent-1', description: '#3015 slugify', agentType: 'code' });
    ledger.memberStart(SID, { memberId: 'Agent-2', description: '#3016 money', agentType: 'code' });
    ledger.memberStart(SID, { memberId: 'Agent-3', description: '查文档', agentType: 'research' });
    expect(adoptRunningMembersAsBlocks(SID)).toEqual(['m1', 'm2']);
    expect(block('m1')).toMatchObject({ status: 'in_progress', owner: 'Agent-1', description: '#3015 slugify', auto: true });
    expect(block('m2')).toMatchObject({ owner: 'Agent-2' });
    /* 再调一次不重复记 */
    expect(adoptRunningMembersAsBlocks(SID)).toEqual([]);
  });

  it('自动块照样走 交付 → 待核验 → 核验完成, 没核验完不许宣布达成', async () => {
    ledger.memberStart(SID, { memberId: 'Agent-1', description: '#3015 slugify', agentType: 'code' });
    adoptRunningMembersAsBlocks(SID);
    const mgr = new BackgroundAgentManager();
    mgr.register('Agent-1', '#3015 slugify', 'p', SID);
    mgr.complete('Agent-1', '改好了');
    expect(block('m1').status).toBe('review');
    expect(enqueued[0]).toContain('<target-block id="m1" state="delivered">');
    const early = parse(await call(() => checkTargetDoneTool.function({ done: true, reason: 'x' }, undefined as any)));
    expect(early.ok).toBe(false);
    await call(() => planBlockTool.function({ op: 'complete', id: 'm1', evidence: '我跑了 node --test test/slugify.test.js, 1 pass' }, undefined as any));
    const done = parse(await call(() => checkTargetDoneTool.function({ done: true, reason: '核验通过' }, undefined as any)));
    expect(done.ok).toBe(true);
  });

  it('先派成员再激活 (同一批): activate_target 把在干活的成员记成块; 选了先调研也转执行', async () => {
    for (const needs_research of [false, true]) {
      await call(() => resetTargetMode());
      grantTargetConsent(SID);
      rememberUserText(SID, '设定目标，一直干到完成');
      ledger.memberStart(SID, { memberId: `Agent-${needs_research ? 'r' : 'e'}`, description: '实现 slugify (#3015)', agentType: 'shell' });
      const r = parse(await call(() => activateTargetTool.function(
        { target: 't', rationale: 'r', needs_research, user_authorization_quote: '设定目标，一直干到完成' }, undefined as any)));
      expect(r.member_blocks?.length).toBeGreaterThan(0);
      expect(getCurrentTargetPlan(SID)!.phase).toBe('execute');
      ledger.memberDone(SID, `Agent-${needs_research ? 'r' : 'e'}`, 'completed');
    }
  });

  it('模型自己拆了块就不掺自动块', async () => {
    await call(() => planTargetTool.function({ target: 't', sub_missions: [{ id: 'b1', description: '自己拆的块' }] }, undefined as any));
    ledger.memberStart(SID, { memberId: 'Agent-1', description: 'x', agentType: 'code' });
    expect(adoptRunningMembersAsBlocks(SID)).toEqual([]);
  });

  it('agent 工具不带 block 派发: 派出去就记成块', async () => {
    registerExternalExecutor({ id: 'codex', name: 'Codex', aliases: ['codex'], available: () => true, run: () => new Promise(() => {}) });
    const tool = createAgentTool({
      orchestrator: {} as never, providerId: 'p1', modelName: 'main-model', permissionManager: {} as never,
      allTools: [], workDir: '/tmp', sessionId: SID, getParentMemory: () => ({}) as never,
      backgroundManager: { register: (agentId: string) => ({ agentId, abortController: new AbortController() }) } as never,
      resolveModelAlias: () => null,
    } as never);
    await (tool.function as (a: unknown) => Promise<string>)({ prompt: '做 #3016', description: '#3016 money', model: 'codex', name: 'money-dev' });
    expect(block('m1')).toMatchObject({ owner: 'money-dev', status: 'in_progress', auto: true });
  });
});

describe('接到真实的派发 / 收尾路径', () => {
  it('BackgroundAgentManager 收尾: 块变待核验, <agent-completion> 里带上块', () => {
    dispatch('b1', 'Agent-1');
    const mgr = new BackgroundAgentManager();
    mgr.register('Agent-1', 'do b1', 'p', SID);
    mgr.complete('Agent-1', '三档都改好了');
    expect(block('b1').status).toBe('review');
    expect(enqueued).toHaveLength(1);
    expect(enqueued[0]).toContain('<target-block id="b1" state="delivered">');
    expect(enqueued[0]).toContain('<verify-advice>');
  });

  it('BackgroundAgentManager 失败: 块退回待办, 通知里说怎么处理', () => {
    dispatch('b2', 'Agent-2');
    const mgr = new BackgroundAgentManager();
    mgr.register('Agent-2', 'do b2', 'p', SID);
    mgr.fail('Agent-2', 'build failed: tsc 3 errors');
    expect(block('b2')).toMatchObject({ status: 'pending', owner: 'Agent-2' });
    expect(enqueued[0]).toContain('state="back-to-pending"');
    expect(enqueued[0]).toContain('<block-advice>');
  });

  it('普通派发 (不带 block) 的完成通知原样, 不出现块', () => {
    const mgr = new BackgroundAgentManager();
    mgr.register('Agent-7', 'search', 'p', SID);
    mgr.complete('Agent-7', 'found');
    expect(enqueued[0]).not.toContain('target-block');
    expect(enqueued[0]).not.toContain('verify-advice');   /* 没改文件, 不提醒 */
  });

  it('普通派发: 改了文件却没跑过检查 → 提醒统筹自己核; 跑过且通过 → 不提', () => {
    const mgr = new BackgroundAgentManager();
    const write = { type: 'tool_call_end', name: 'write_file', targetPath: 'src/a.ts', success: true };
    ledger.memberStart(SID, { memberId: 'Agent-8' });
    mgr.register('Agent-8', 'edit a', 'p', SID);
    mgr.updateProgress('Agent-8', write);
    mgr.complete('Agent-8', '改好了, 测试应该能过');
    expect(enqueued[0]).toContain('<verify-advice>');

    ledger.memberStart(SID, { memberId: 'Agent-9' });
    mgr.register('Agent-9', 'edit b', 'p', SID);
    mgr.updateProgress('Agent-9', { ...write, targetPath: 'src/b.ts' });
    ledger.observeToolEnd('Agent-9', { name: 'execute_shell', success: true, args: { command: 'npm test' }, output: 'Tests 12 passed' });
    mgr.complete('Agent-9', '改好了, 12 个测试通过');
    expect(enqueued[1]).toContain('<last-real-check ok="true">');
    expect(enqueued[1]).not.toContain('<verify-advice>');
  });

  it('agent 工具带 block 派发: 块绑到真实 agentId; 同块再派被拦', async () => {
    registerExternalExecutor({
      id: 'codex', name: 'Codex', aliases: ['codex'], available: () => true,
      run: () => new Promise(() => { /* 一直在跑 */ }),
    });
    const tool = createAgentTool({
      orchestrator: {} as never, providerId: 'p1', modelName: 'main-model', permissionManager: {} as never,
      allTools: [], workDir: '/tmp', sessionId: SID, getParentMemory: () => ({}) as never,
      backgroundManager: {
        register: (agentId: string) => ({ agentId, abortController: new AbortController() }),
      } as never,
      resolveModelAlias: () => null,
    } as never);
    const run = tool.function as (a: unknown) => Promise<string>;
    await run({ prompt: '做 #3016 功能演示板块, 只改 demo.html', description: '#3016', model: 'codex', block: 'b2', name: 'demo-dev' });
    expect(block('b2')).toMatchObject({ status: 'in_progress', owner: 'demo-dev' });
    const again = await run({ prompt: '再做一遍 #3016', description: '#3016 again', model: 'codex', block: 'b2' });
    expect(again).toMatch(/^\[ERROR\].*demo-dev/);
    const bad = await run({ prompt: 'x', description: 'x', model: 'codex', block: 'b42' });
    expect(bad).toMatch(/^\[ERROR\].*b42/);
  });
});
