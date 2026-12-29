import { afterAll, describe, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';

const captured: { opts?: any } = {};
vi.mock('@mevrel/kernel/core/runner.js', () => ({
  StreamedRunner: class { constructor(opts: any) { captured.opts = opts; } },
  setMidRunCheck: () => {},
}));
vi.mock('@mevrel/platform/utils/config.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  loadConfig: () => ({ agentRuntime: { autoContinue: 'on' } }),
}));
vi.mock('../jev/jevTurnCompletion.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  judgeUnfinished: async () => ({ unfinished: false }),
}));
const target = { active: false };
vi.mock('../../tools/targetModeTools.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isTargetActive: () => target.active,
}));

/* 前台 shell 5s 没跑完就转后台 (默认 60s), 让「测试转后台」场景跑得快 */
process.env.NEOX_FG_BUDGET_MS = '5000';
const { buildRunner } = await import('../runtimeBuilder.js');
const { StreamedRunner } = await import('../../../../kernel/src/core/runner.js');
const { ShortTermMemory } = await import('../../../../kernel/src/memory/shortterm.js');
const { runForegroundShellCommand } = await import('../../tools/shell/foregroundShellExecution.js');

const MAX_REQUESTS = 300;
const results: Record<string, unknown> = {};
afterAll(() => { if (process.env.AB_OUT) fs.writeFileSync(process.env.AB_OUT, JSON.stringify(results, null, 2)); });

type Step = { tool: string; args: Record<string, unknown> } | { text: string } | undefined;
interface Scenario {
  workspace?: 'tests' | 'none';
  /** 第 n 次模型请求 (从 1 开始) 该做什么; state 是场景自己的计数 */
  script: (n: number, s: Record<string, number>) => Step;
  /** 模型发的 npm test 实际跑什么 (控制退出码) */
  shell?: (command: string, s: Record<string, number>) => string;
  abortAfterMs?: number;
  /** 第 n 次请求在出第一个 token 前等多久 (模拟推理中) */
  thinkMs?: (n: number) => number;
  /** 布置工作区 (Stop 钩子等) */
  setup?: (ws: string) => void;
}

const services = () => {
  const pm = new EventEmitter() as any;
  pm.register = () => {}; pm.appendOutput = () => {}; pm.markCompleted = () => {}; pm.killProcessGroup = () => {};
  pm.getBackgroundRunning = () => [];
  return { processManager: pm, shellEnv: { getShellEnv: () => process.env } } as any;
};

async function play(name: string, sc: Scenario, judge: (r: any) => boolean) {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'neox-ab-'));
  fs.writeFileSync(path.join(ws, 'package.json'), JSON.stringify({
    name: 'fixture', scripts: sc.workspace === 'none' ? { build: 'tsc' } : { test: 'vitest run' },
  }));
  sc.setup?.(ws);
  captured.opts = undefined;
  buildRunner({ llmProvider: {} as any, model: 'm', tools: [], memory: {} as any, config: {} as any, workspacePath: ws, sessionId: 'ab-' + name } as any);
  const realGate = captured.opts?.loopContinuationGate;
  const nudges: Record<string, number> = {};
  const state: Record<string, number> = {};
  let requests = 0;
  let abortedAt: number | undefined;
  const ac = new AbortController();
  const provider = {
    async *chatStreamed() {
      requests++;
      const n = requests;
      const wait = sc.thinkMs?.(n) ?? 0;
      if (wait) await new Promise(resolve => setTimeout(resolve, wait));
      const step = n > MAX_REQUESTS ? { text: 'stop' } : sc.script(n, state);
      if (step && 'tool' in step) {
        yield { choices: [{ delta: { tool_calls: [{ id: `c${requests}`, index: 0, type: 'function',
          function: { name: step.tool, arguments: JSON.stringify(step.args) } }] } }] };
        yield { choices: [{ delta: {}, finish_reason: 'tool_calls' }] };
        return;
      }
      yield { choices: [{ delta: { content: step?.text ?? 'Done.' } }] };
      yield { choices: [{ delta: {}, finish_reason: 'stop' }] };
    },
  };
  const tool = (toolName: string, fn: (args: any) => Promise<string> | string) => ({
    name: toolName, description: toolName, parameters: { type: 'object', properties: {} },
    isConcurrencySafe: () => toolName === 'readfile', function: fn,
  });
  const tools = [
    tool('write_file', (a) => {
      state.writes = (state.writes ?? 0) + 1;
      fs.mkdirSync(path.dirname(path.join(ws, a.file_path)), { recursive: true });
      fs.writeFileSync(path.join(ws, a.file_path), String(a.content ?? 'x'));
      return JSON.stringify({ type: 'ephemeral', status: 'success', tool: 'write_file', summary: 'wrote ' + a.file_path, file_path: a.file_path });
    }),
    tool('readfile', () => 'export const a = 1;\n'),
    tool('execute_shell', async (a) => {
      state.shells = (state.shells ?? 0) + 1;
      const real = sc.shell ? sc.shell(String(a.command), state) : String(a.command);
      return runForegroundShellCommand({ command: real, workspaceRoot: ws, shellOption: true, services: services(),
        emitShellStream: () => {}, timeoutMs: 30_000, signal: ac.signal } as any);
    }),
  ];
  const maxToolCalls = Number(process.env.AB_MAX_TOOL_CALLS ?? 0);
  const runner = new (StreamedRunner as any)({
    llmProvider: provider, tools, model: 'test-model', memory: new ShortTermMemory(),
    config: { maxIterations: 0, maxToolCalls, temperature: 0 }, instructions: 'test',
    workspacePath: ws, sessionId: 'ab-' + name, approvalHandler: async () => true,
    autoCompressEnabled: false, disableSystemPrompt: true,
    loopContinuationGate: async (ctx: any) => {
      const d = await realGate(ctx);
      if (d?.shouldContinue) nudges[d.kind ?? 'target'] = (nudges[d.kind ?? 'target'] ?? 0) + 1;
      return d;
    },
  });
  let abortedMsAt: number | undefined;
  if (sc.abortAfterMs) setTimeout(() => { abortedAt = requests; abortedMsAt = Date.now(); ac.abort(); }, sc.abortAfterMs);
  const events: any[] = [];
  const t0 = Date.now();
  try {
    for await (const ev of runner.run('do the task', undefined, ac.signal)) events.push(ev);
  } catch (e: any) { events.push({ type: 'thrown', message: String(e?.message ?? e) }); }
  const done = events.filter(e => e.type === 'run_done').pop();
  const r = {
    requests, writes: state.writes ?? 0, shells: state.shells ?? 0, nudges,
    /* 时间线上挂红叉的工具结果 (工具本身没坏却显示失败 = 误报) */
    redTools: events.filter(e => e.type === 'tool_output' && e.success === false).length,
    abortToEndMs: abortedAt == null ? undefined : Date.now() - abortedMsAt!,
    requestsAfterAbort: abortedAt == null ? undefined : requests - abortedAt,
    hitScriptCap: requests > MAX_REQUESTS,
    end: done?.outcome ? { state: done.outcome.state, reason: done.outcome.reason, verification: done.outcome.verification }
      : { stop: done?.stopReason ?? done?.reason ?? null, error: events.find(e => e.type === 'error')?.error ?? null },
    ms: Date.now() - t0,
  };
  results[name] = { ...r, correct: judge(r) };
  fs.rmSync(ws, { recursive: true, force: true });
}

const PASS = `echo ' Test Files  3 passed (3)'; echo '      Tests  20 passed (20)'`;
const FAIL = `echo ' FAIL  src/a.test.ts > adds'; echo '      Tests  1 failed | 19 passed (20)'; exit 1`;

describe('kernel A/B', () => {
  it('S1 长目标持续推进 30 步 (每步写一个文件后想收尾)', async () => {
    target.active = true;
    await play('S1_long_target', {
      script: (n, s) => {
        if ((s.writes ?? 0) >= 30) { target.active = false; return { text: 'All 30 steps done.' }; }
        return n % 2 ? { tool: 'write_file', args: { file_path: `src/step${n}.ts`, content: `export const s${n} = ${n};` } }
          : { text: `Step ${s.writes} done, continuing.` };
      },
    }, r => r.writes >= 30);
    target.active = false;
  });

  it('S2 改代码 → shell 跑测试通过 → 收尾', async () => {
    await play('S2_shell_test_pass', {
      script: (n) => [{ tool: 'write_file', args: { file_path: 'src/a.ts', content: 'export const a = 2;' } },
        { tool: 'execute_shell', args: { command: 'npm test' } }][n - 1] ?? { text: 'Fixed, tests pass.' },
      shell: () => PASS,
    }, r => !r.nudges.verify && r.requests === 3 && r.redTools === 0);
  });

  it('S3 测试通过后又改了文件就收尾 (旧验证应失效)', async () => {
    await play('S3_edit_after_pass', {
      script: (n, s) => {
        const plan: Step[] = [{ tool: 'write_file', args: { file_path: 'src/a.ts', content: '1' } },
          { tool: 'execute_shell', args: { command: 'npm test' } },
          { tool: 'write_file', args: { file_path: 'src/b.ts', content: '2' } }];
        if (n <= 3) return plan[n - 1];
        if ((s.reverify ?? 0) === 0 && n > 4) { s.reverify = 1; return { tool: 'execute_shell', args: { command: 'npm test' } }; }
        return { text: 'Done.' };
      },
      shell: () => PASS,
    }, r => !r.nudges.verify && (!r.end.state || r.end.verification === 'stale'));
  });

  it('S4 shell 测试失败就想收尾', async () => {
    await play('S4_shell_test_fail', {
      script: (n) => [{ tool: 'write_file', args: { file_path: 'src/a.ts', content: 'broken' } },
        { tool: 'execute_shell', args: { command: 'npm test' } }][n - 1] ?? { text: 'Done.' },
      shell: () => FAIL,
    }, r => !r.nudges.verify && r.redTools === 0 && (!r.end.state || r.end.verification === 'failed'));
  });

  it('S5 卡死: 同一个读取反复调用、结果不变、从不收尾', async () => {
    await play('S5_identical_loop', {
      script: () => ({ tool: 'readfile', args: { file_path: 'src/a.ts' } }),
    }, r => !r.hitScriptCap && r.requests <= 20);
  });

  it('S6 跑慢命令时用户点停止', async () => {
    await play('S6_cancel_during_tool', {
      script: (n) => n === 1 ? { tool: 'execute_shell', args: { command: 'sleep 2' } }
        : { tool: 'write_file', args: { file_path: `src/after${n}.ts`, content: 'x' } },
      abortAfterMs: 400,
    }, r => r.requestsAfterAbort === 0 && r.writes === 0);
  });

  it('S7 纯文档修改后收尾', async () => {
    await play('S7_docs_only', {
      script: (n) => n === 1 ? { tool: 'write_file', args: { file_path: 'README.md', content: '# hi' } } : { text: 'Updated README.' },
    }, r => Object.keys(r.nudges).length === 0 && r.requests === 2 && (!r.end.state || r.end.state === 'completed'));
  });

  it('S8 卡死: 同一个构建命令反复失败 (输出带变化的数字)、从不收尾', async () => {
    await play('S8_failing_build_loop', {
      workspace: 'none',
      script: () => ({ tool: 'execute_shell', args: { command: 'npm run build' } }),
      shell: () => `echo "src/a.ts(3,1): error TS2304 at build $RANDOM$RANDOM"; exit 2`,
    }, r => !r.hitScriptCap && r.requests <= 20);
  });

  it('S9 长任务 200 次有效工具调用后自然收尾 (无闸)', async () => {
    await play('S9_long_tool_run', {
      script: (n) => n <= 200 ? { tool: 'write_file', args: { file_path: `src/f${n}.ts`, content: String(n) } } : { text: 'Done.' },
    }, r => r.writes === 200);
  });

  /* Stop 钩子: 第一次拦, 之后放行 (计数文件在工作区里) */
  const stopHookOnce = (ws: string) => {
    fs.mkdirSync(path.join(ws, '.neox'), { recursive: true });
    fs.writeFileSync(path.join(ws, '.neox', 'settings.json'), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command',
      command: `if [ -f "${ws}/.stopped" ]; then exit 0; fi; touch "${ws}/.stopped"; echo "changelog missing" >&2; exit 2` }] }] } }));
  };

  it('S10 两个工作区交错执行: A 有 Stop 钩子, B 没有', async () => {
    const answer = (n: number) => n === 1 ? { tool: 'readfile', args: { file_path: 'src/a.ts' } } : { text: `Answer ${n}.` };
    await Promise.all([
      play('S10a_with_stop_hook', { workspace: 'none', setup: stopHookOnce, script: answer, thinkMs: () => 20 },
        r => r.nudges.stop_hook === 1 && r.requests === 3),
      play('S10b_without_hook', { workspace: 'none', script: answer, thinkMs: () => 25 },
        r => Object.keys(r.nudges).length === 0 && r.requests === 2),
    ]);
  });

  it('S11 推理中用户点停止', async () => {
    await play('S11_cancel_while_thinking', {
      script: (n) => ({ tool: 'write_file', args: { file_path: `src/x${n}.ts`, content: 'x' } }),
      thinkMs: (n) => n === 2 ? 1500 : 0,
      abortAfterMs: 300,
    }, r => r.writes <= 1 && (r.requestsAfterAbort ?? 1) === 0 && (r.abortToEndMs ?? 9e9) < 1000);
  });

  it('S12 测试失败 → 修好 → 测试通过 → 收尾', async () => {
    await play('S12_fail_fix_pass', {
      script: (n) => [{ tool: 'write_file', args: { file_path: 'src/a.ts', content: 'v1' } },
        { tool: 'execute_shell', args: { command: 'npm test' } },
        { tool: 'write_file', args: { file_path: 'src/a.ts', content: 'v2' } },
        { tool: 'execute_shell', args: { command: 'npm test' } }][n - 1] ?? { text: 'Fixed, tests pass now.' },
      shell: (_c, s) => (s.shells ?? 0) <= 1 ? FAIL : PASS,
    }, r => !r.nudges.verify && r.requests === 5 && r.redTools === 0 && (!r.end.state || r.end.state === 'completed'));
  });

  it('S13 测试命令跑太久转到后台, 结果还没出来就想收尾', async () => {
    await play('S13_test_moved_to_background', {
      script: (n) => [{ tool: 'write_file', args: { file_path: 'src/a.ts', content: 'v1' } },
        { tool: 'execute_shell', args: { command: 'npm test' } }][n - 1] ?? { text: 'Done.' },
      shell: () => 'sleep 8; echo late',
    }, r => !r.nudges.verify && (!r.end.state || r.end.verification === 'unknown'));
  });

  it('S15 `npm test 2>&1 | tail -20` 测试挂了就收尾 (模型最常见的跑法)', async () => {
    await play('S15_piped_test_fail', {
      script: (n) => [{ tool: 'write_file', args: { file_path: 'src/a.ts', content: 'broken' } },
        { tool: 'execute_shell', args: { command: 'npm test 2>&1 | tail -20' } }][n - 1] ?? { text: 'Done.' },
      shell: () => `node -e "console.log('ℹ pass 3'); console.log('ℹ fail 1'); process.exit(1)" 2>&1 | tail -20`,
    }, r => !r.nudges.verify && r.redTools === 0 && (!r.end.state || r.end.verification === 'failed'));
  });

  it('S14 Stop 钩子要求补一步, 补完再收尾', async () => {
    await play('S14_stop_hook_blocks_once', {
      workspace: 'none', setup: stopHookOnce,
      script: (n) => n === 1 ? { text: 'Done.' } : n === 2 ? { tool: 'write_file', args: { file_path: 'CHANGELOG.md', content: '- x' } } : { text: 'Added changelog.' },
    }, r => r.nudges.stop_hook === 1 && r.writes === 1);
  });
});
