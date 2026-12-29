/**
 * 收尾验证闸
 *
 * 采用 兼容格式 的 "跑到绿才停"。 这不是把 删掉的 VERIFY GATE 抄回来 ——
 * 那一版死于**用关键词猜任务意图**, 把只读/分析任务也逼着跑测试, 每次白烧 3 轮。
 *
 * 现在只认硬信号, 一个都不猜:
 *   · runMutationCount > 0  (runner 按成功的 mutation 工具计)
 *   · 项目真的有 testCommand
 *   · 本 run 还没跑过 run_tests / run_lint
 * 连续 2 次不听就 bailout 放行 —— 卡住用户比留个红更糟。
 *
 * 这里直接测 buildRunner 装出来的 gate 行为 (通过一个最小 runner stub 捕获注入的 gate)。
 * 末尾一组测的是 Jev 收尾判定闸 (其余闸都放行时, 拦「说了下一步就停」)。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/* 捕获 buildRunner 传给 StreamedRunner 的 options —— 不真起 runner */
const captured: { opts?: any } = {};
vi.mock('@mevrel/kernel/core/runner.js', () => ({
  StreamedRunner: class {
    constructor(opts: any) { captured.opts = opts; }
  },
  setMidRunCheck: () => {},
}));

/* 所有强制续跑（包括验证闸）受 agentRuntime.autoContinue 控制，默认关闭；
 * 测试显式开启它以验证闸行为，并保留默认值断言。 */
let cfg: any = { agentRuntime: { autoContinue: 'on' } };
vi.mock('@mevrel/platform/utils/config.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  loadConfig: () => cfg,
}));

/* Jev 不发真请求: 判定结果由用例指定 */
const judge = vi.fn();
/* 目标是否激活由用例控制 */
const targetState = { active: false };
vi.mock('../../tools/targetModeTools.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isTargetActive: () => targetState.active,
}));

vi.mock('../jev/jevTurnCompletion.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  judgeUnfinished: (...args: unknown[]) => judge(...args),
}));

const { buildRunner } = await import('../runtimeBuilder.js');

type GateCtx = {
  reason: 'no_tool_exit';
  iteration: number;
  consecutiveBlocks: number;
  runMutationCount: number;
  ranVerifyTool: boolean;
  task: string;
  finalText: string;
  changedFiles?: string[];
  counts?: ReadonlyMap<string, number>;
  countsSinceProgress?: ReadonlyMap<string, number>;
  totalToolCalls: number;
};
type Gate = (c: GateCtx) => Promise<{ shouldContinue: boolean; message?: string; kind?: string }>;

function makeWorkspace(withTests: boolean): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neox-verify-gate-'));
  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({ name: 'fixture', scripts: withTests ? { test: 'vitest run' } : { build: 'tsc' } }),
  );
  return dir;
}

function gateFor(workspacePath: string | undefined): Gate {
  captured.opts = undefined;
  buildRunner({
    llmProvider: {} as any,
    model: 'test-model',
    tools: [],
    memory: {} as any,
    config: {} as any,
    workspacePath,
  } as any);
  return captured.opts?.loopContinuationGate as Gate;
}

const ctx = (over: Partial<GateCtx> = {}): GateCtx => ({
  reason: 'no_tool_exit',
  iteration: 3,
  consecutiveBlocks: 0,
  runMutationCount: 2,
  ranVerifyTool: false,
  task: '',
  finalText: '',
  totalToolCalls: 0,
  ...over,
});

let wsWithTests: string;
let wsNoTests: string;
beforeEach(() => {
  wsWithTests = makeWorkspace(true);
  wsNoTests = makeWorkspace(false);
});

afterEach(() => {
  for (const root of [wsWithTests, wsNoTests]) fs.rmSync(root, { recursive: true, force: true });
});

describe('收尾验证闸', () => {
  it('isolates Stop commands in concurrent workspaces and blocks before completion', async () => {
    fs.mkdirSync(path.join(wsNoTests, '.neox'), { recursive: true });
    fs.writeFileSync(path.join(wsNoTests, '.neox', 'settings.json'), JSON.stringify({
      hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo "blocked A" >&2; exit 2' }] }] },
    }));
    const a = gateFor(wsNoTests);
    const b = gateFor(wsWithTests);
    const [blocked, allowed] = await Promise.all([a(ctx({ runMutationCount: 0 })), b(ctx({ runMutationCount: 0 }))]);
    expect(blocked).toMatchObject({ shouldContinue: true, kind: 'stop_hook' });
    expect(blocked.message).toContain('blocked A');
    expect(allowed.shouldContinue).toBe(false);
  });

  it('改过代码 + 项目有测试 + 没跑过 → 照样放行, 不往回拽', async () => {
    const gate = gateFor(wsWithTests);
    for (const changedFiles of [['a.ts'], ['a.md', 'b.ts'], ['a.md']]) {
      const d = await gate({ ...ctx(), changedFiles, verification: 'none' });
      expect(d.shouldContinue).toBe(false);
      expect(d.kind).not.toBe('verify');
    }
  });

  it('纯只读 run (零 mutation) → 绝不拦 (旧 VERIFY GATE 正是死在这)', async () => {
    const gate = gateFor(wsWithTests);
    expect((await gate(ctx({ runMutationCount: 0 }))).shouldContinue).toBe(false);
  });

  it('已经跑过测试 → 不拦', async () => {
    const gate = gateFor(wsWithTests);
    expect((await gate(ctx({ ranVerifyTool: true }))).shouldContinue).toBe(false);
  });

  it('项目没有测试命令 → 不拦 (无从验证)', async () => {
    const gate = gateFor(wsNoTests);
    expect((await gate(ctx())).shouldContinue).toBe(false);
  });

  it('没有 workspacePath → 不拦 (不猜 cwd, 拿错目录比不拦更糟)', async () => {
    const gate = gateFor(undefined);
    expect((await gate(ctx())).shouldContinue).toBe(false);
  });

  it('默认配置 (autoContinue 未开) → 一律不拦, 强制续跑整类行为默认关', async () => {
    const prev = cfg;
    cfg = {};
    try {
      const gate = gateFor(wsWithTests);
      expect((await gate(ctx())).shouldContinue).toBe(false);
    } finally { cfg = prev; }
  });

  /* 12-12: 目标是用户自己打开的「一直跑」, 默认配置 (没设自动续跑) 下也要续; 用户明确关掉才停 */
  it('目标激活: 默认配置下续跑, 自动续跑明确关掉才停', async () => {
    const prev = cfg;
    targetState.active = true;
    try {
      cfg = {};
      expect((await gateFor(wsWithTests)(ctx())).kind).toBe('target');
      cfg = { agentRuntime: { autoContinue: 'off' } };
      expect((await gateFor(wsWithTests)(ctx())).shouldContinue).toBe(false);
    } finally { cfg = prev; targetState.active = false; }
  });

  /* 12-15: 目标里把块分给成员后, 剩下的都在等成员 —— 统筹结束这一轮是正当的 (waiting), 交付会叫醒它;
   * 不能被目标闸拽回来空转 / 自己把成员的活重做一遍 */
  it('目标激活 + 有成员在跑: 放行结束这一轮 (waiting), 不按目标闸续跑', async () => {
    const { BackgroundAgentManager } = await import('../agent/backgroundAgent.js');
    const mgr = new BackgroundAgentManager();
    targetState.active = true;
    try {
      mgr.register('Agent-1', 'b1', 'p', 'lead-sid');
      captured.opts = undefined;
      buildRunner({ llmProvider: {} as any, model: 'm', tools: [], memory: {} as any, config: {} as any, workspacePath: wsWithTests, sessionId: 'lead-sid' } as any);
      const gate = captured.opts?.loopContinuationGate as Gate;
      const d = await gate(ctx()) as { shouldContinue: boolean; waiting?: boolean; kind?: string };
      expect(d).toMatchObject({ shouldContinue: false, waiting: true });
      mgr.complete('Agent-1', 'done');
      expect((await gate(ctx())).kind).toBe('target');   /* 成员都收尾了, 目标闸照常 */
    } finally { targetState.active = false; mgr.abortAll?.(); }
  });

  it('测试失败的状态也只记账, 不拦收尾', async () => {
    const gate = gateFor(wsWithTests);
    expect((await gate({ ...ctx(), verification: 'failed' })).shouldContinue).toBe(false);
    expect((await gate({ ...ctx(), verification: 'stale', runMutationCount: 501 })).shouldContinue).toBe(false);
  });
});

describe('Jev 收尾判定闸', () => {
  const jevCfg = { experimental: { jev: { enabled: true, apiKey: 'k' } } };
  const stopped = ctx({ runMutationCount: 0, totalToolCalls: 3, task: '修一下路由', finalText: '接下来我去改 router.ts。' });
  const unfinished = { announced: 0.97, hold: 0.05, ms: 400 };

  beforeEach(() => {
    judge.mockReset();
    cfg = jevCfg;
  });

  it('只宣布了下一步就停 → 拦一次, kind=unfinished; 用户任务一并交给 Jev', async () => {
    judge.mockResolvedValue(unfinished);
    const d = await gateFor(wsNoTests)(stopped);
    expect(d).toMatchObject({ shouldContinue: true, kind: 'unfinished' });
    expect(judge.mock.calls[0].slice(1)).toEqual(['修一下路由', '接下来我去改 router.ts。']);
  });

  it('Jev 判是正常收尾 → 放行', async () => {
    judge.mockResolvedValue({ announced: 0.1, hold: 0.05, ms: 400 });
    expect((await gateFor(wsNoTests)(stopped)).shouldContinue).toBe(false);
  });

  it('用户只要计划 / 让它先停 → 宣布了下一步也放行', async () => {
    judge.mockResolvedValue({ announced: 0.97, hold: 0.9, ms: 400 });
    expect((await gateFor(wsNoTests)(stopped)).shouldContinue).toBe(false);
  });

  it('纯问答 / 长篇结果 / 问用户 / 没开 Jev → 一次都不问', async () => {
    const gate = gateFor(wsNoTests);
    await gate({ ...stopped, totalToolCalls: 0 });
    await gate({ ...stopped, finalText: '结果如下: '.padEnd(500, '啊') });
    await gate({ ...stopped, finalText: '方案 A 还是 B, 你选哪个?' });
    cfg = {};
    await gateFor(wsNoTests)(stopped);
    expect(judge).not.toHaveBeenCalled();
  });

  it('同一次退出已被拦过 (consecutiveBlocks>0) 不再拦; 未产生新进展时最多两次', async () => {
    judge.mockResolvedValue(unfinished);
    const gate = gateFor(wsNoTests);
    expect((await gate({ ...stopped, consecutiveBlocks: 1 })).shouldContinue).toBe(false);
    expect((await gate(stopped)).shouldContinue).toBe(true);
    expect((await gate(stopped)).shouldContinue).toBe(true);
    expect((await gate(stopped)).shouldContinue).toBe(false);
  });

  it('请求失败 → 放行', async () => {
    judge.mockResolvedValue(null);
    expect((await gateFor(wsNoTests)(stopped)).shouldContinue).toBe(false);
  });
});
