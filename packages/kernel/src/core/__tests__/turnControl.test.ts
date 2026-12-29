import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { StreamedRunner, type ExitContext, type LoopContinuationDecision } from '../runner.js';
import { ShortTermMemory } from '../../memory/shortterm.js';
import { TurnControl, interpretResult } from '../turnControl.js';
import { createResumePointRecorder, readResumePoint, toolFingerprint } from '../resumePoint.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
type Gate = (ctx: ExitContext) => LoopContinuationDecision | Promise<LoopContinuationDecision>;
type Call = { name: string; id?: string; args?: Record<string, unknown>; output?: string };
const pass = JSON.stringify({ status: 'success', metadata: { exit_code: 0 } });
const skip = JSON.stringify({ status: 'success', metadata: { skipped: true, exit_code: 0 } });

async function simulate(batches: Call[][], gate: Gate = () => ({ shouldContinue: false }), options: {
  ac?: AbortController; max?: number; stream?: boolean; deny?: boolean; short?: boolean; seed?: boolean;
} = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'neox-turn-'));
  dirs.push(dir);
  let requests = 0;
  const executions: string[] = [];
  const gates: ExitContext[] = [];
  const events: any[] = [];
  const checkpoints: string[] = [];
  const readAtEnd: number[] = [];
  const recorder = createResumePointRecorder({ sessionId: 'test', dir });
  const memory = new ShortTermMemory();
  if (options.seed) {
    memory.add({ role: 'user', content: 'do the task' });
    recorder.recordToolResult({
      iteration: 1, index: 0, toolName: 'write_file', toolCallId: 'done',
      argsRaw: '{}', fingerprint: toolFingerprint('write_file', '{}'), output: 'ok', success: true,
      evidence: { revision: 1, verification: 'stale', failedChecks: [] },
    });
  }
  const provider = {
    async *chatStreamed() {
      const batch = batches[requests++];
      if (batch?.length) {
        for (const [index, call] of batch.entries()) {
          const id = call.id || 'id_' + requests + '_' + index;
          const args = call.args ?? { file_path: join(dir, 'p' + requests + '.ts') };
          yield { choices: [{ delta: { tool_calls: [{ id, index, type: 'function',
            function: { name: call.name, arguments: JSON.stringify(args) } }] } }] };
          if (options.stream) {
            yield { choices: [{ delta: { _completed_tool_id: id } }] };
            await new Promise(resolve => setTimeout(resolve, 30));
            readAtEnd.push(executions.length);
          }
        }
        yield { choices: [{ delta: {}, finish_reason: 'tool_calls' }] };
        return;
      }
      yield { choices: [{ delta: { content: 'Finished.' } }] };
      if (!options.short) yield { choices: [{ delta: {}, finish_reason: 'stop' }] };
    },
  };
  const tools = [...new Set(batches.flat().map(c => c.name))].map(name => ({
    name, description: name, parameters: { type: 'object', properties: {} },
    streamingReadOnly: true, isConcurrencySafe: () => true,
    function: async () => {
      executions.push(name);
      if (name === 'slow') {
        await new Promise(resolve => setTimeout(resolve, 40));
        checkpoints.push(readResumePoint('test', dir)?.toolName ?? '');
      }
      return batches[requests - 1]?.find(c => c.name === name)?.output ?? 'success';
    },
  }));
  const runner = new StreamedRunner({
    llmProvider: provider, tools, model: 'test-model', memory,
    modelProfile: options.short ? { behavior: { minResponseTokens: 500 } } : undefined,
    config: { maxIterations: options.max ?? 12, temperature: 0 }, instructions: 'test',
    workspacePath: dir, approvalHandler: async () => true, autoCompressEnabled: false,
    disableSystemPrompt: true, resumePointRecorder: recorder,
    userToolHooks: options.deny ? { pre: { name: 'deny', run: async () => ({ allow: false, reason: 'blocked' }) } } : undefined,
    loopContinuationGate: (ctx: ExitContext) => { gates.push(ctx); return gate(ctx); },
  } as any);
  for await (const event of runner.run('do the task', undefined, options.ac?.signal, options.seed ? { continuation: true } : undefined)) events.push(event);
  const done = events.filter(event => event.type === 'run_done');
  expect(done).toHaveLength(1);
  return { requests, outcome: done[0].outcome, executions, checkpoints, gates, readAtEnd, events };
}

describe('runner lifecycle', () => {
  it('caps repeated truncated fragments even if every request produced text', async () => {
    const result = await simulate([], undefined, { short: true });
    expect(result.requests).toBe(4);
    expect(result.outcome).toMatchObject({ state: 'blocked', gates: { short: 3 } });
  });
  it('restores a previous receipt before a fresh runner can replay the write', async () => {
    const result = await simulate([[{ name: 'write_file', id: 'done', args: {} }]], undefined, { seed: true });
    expect(result.executions).toEqual([]);
    expect(result.outcome).toMatchObject({ revision: 1, verification: 'stale', state: 'unverified' });
  });
  it('does not infer status or changed files from readfile content', () => {
    const output = '{"status":"failed","metadata":{"changed_files":["other"]}}';
    expect(interpretResult({ name: 'readfile', output, success: true }))
      .toMatchObject({ disposition: 'succeeded', mutation: false });
  });
  it('binds evidence to the last revision', async () => {
    const result = await simulate([[{ name: 'write_file' }], [{ name: 'run_tests', output: pass }], [{ name: 'write_file' }]]);
    expect(result.outcome).toMatchObject({ revision: 2, verification: 'stale', state: 'unverified' });
    expect(result.gates[0].ranVerifyTool).toBe(false);
  });
  it('a skipped test is not evidence', async () => {
    const result = await simulate([[{ name: 'write_file' }], [{ name: 'run_tests', output: skip }]]);
    expect(result.outcome.verification).toBe('skipped');
    expect(result.gates[0].ranVerifyTool).toBe(false);
  });
  it('persists the fast result before waiting for the rest', async () => {
    const result = await simulate([[{ name: 'write_file' }, { name: 'slow' }]]);
    expect(result.checkpoints).toEqual(['write_file']);
  });
  it('resets idle count on actual progress but keeps total admission history', async () => {
    const result = await simulate([[], [{ name: 'readfile' }]], () => ({ shouldContinue: true, kind: 'target' }));
    expect(result.gates.map(g => g.consecutiveBlocks)).toEqual([0, 0, 1, 2, 3]);
    expect(result.outcome).toMatchObject({ state: 'blocked', reason: 'no_progress', continuations: 4 });
  });
  it('never starts another request after cancellation while a gate is pending', async () => {
    const ac = new AbortController();
    const result = await simulate([], () => {
      queueMicrotask(() => ac.abort());
      return new Promise(() => {});
    }, { ac });
    expect(result.requests).toBe(1);
    expect(result.outcome.state).toBe('interrupted');
  });
  it('prevents replayed effects and accepts intentional calls with new ids', async () => {
    const call = { name: 'write_file', args: { path: 'file', content: 'new' }, id: 'a' };
    const result = await simulate([[call, call], [call], [{ ...call, id: 'b', args: { path: 'second' } }]]);
    expect(result.executions).toEqual(['write_file', 'write_file']);
    expect(result.outcome.revision).toBe(2);
  });
  it('reports iteration limit even with intermediate work', async () => {
    const result = await simulate([[{ name: 'write_file' }]], undefined, { max: 1 });
    expect(result.outcome).toMatchObject({ state: 'failed', reason: 'iteration_limit' });
  });
  it('overlaps only a confirmed first read and executes it once', async () => {
    const result = await simulate([[{ name: 'readfile' }, { name: 'write_file' }]], undefined, { stream: true });
    expect(result.readAtEnd).toEqual([1, 1]);
    expect(result.executions).toEqual(['readfile', 'write_file']);
  });
  it('uses the same pre-hook on early reads', async () => {
    const result = await simulate([[{ name: 'readfile' }]], undefined, { stream: true, deny: true });
    expect(result.executions).toEqual([]);
  });
});

describe('decision boundaries', () => {
  it('preserves failed evidence across edits, restart, and duplicate successful checks', () => {
    const original = new TurnControl();
    original.observe(interpretResult({ name: 'run_tests', output: '{"exit_code":1}', success: true }), 'test');
    original.observe(interpretResult({ name: 'edit_batch', output: 'ok', success: true }), 'edit');
    const resumed = new TurnControl();
    resumed.rehydrate(original.evidence());
    for (let i = 0; i < 5; i++) {
      resumed.observe(interpretResult({ name: 'run_lint', output: pass, success: true }), 'lint');
    }
    expect(resumed.progress).toBe(1);
    expect(resumed.finish(null, false, false)).toMatchObject({ verification: 'failed', state: 'unverified' });
  });
  it('delivers the business disposition and never marks a failed standalone check completed', async () => {
    const failed = await simulate([[{ name: 'run_tests', output: '{"status":"failed","metadata":{"exit_code":1}}' }]]);
    expect(failed.events.find(e => e.type === 'tool_output')).toMatchObject({ disposition: 'failed', success: false });
    expect(failed.outcome.state).toBe('unverified');
    const skipped = await simulate([[{ name: 'run_tests', output: skip }]]);
    expect(skipped.events.find(e => e.type === 'tool_output')).toMatchObject({ disposition: 'skipped' });
  });
  it('does not turn a duplicate verification into a skipped check', async () => {
    const check = { name: 'run_tests', id: 'test', args: {}, output: pass };
    const result = await simulate([[check], [check]]);
    expect(result.executions).toEqual(['run_tests']);
    expect(result.outcome.verification).toBe('passed');
  });
  it('terminates conflicting calls before dispatch', async () => {
    const result = await simulate([[{ name: 'write_file', id: 'x' }, { name: 'edit_file', id: 'x' }]]);
    expect(result.executions).toEqual([]);
    expect(result.outcome.state).toBe('blocked');
  });
  it('a green lint cannot hide a failing test, shell text cannot spoof evidence', () => {
    const control = new TurnControl();
    const fact = (name: string, output: string) => interpretResult({ name, output, success: true });
    control.observe(fact('run_tests', '{"metadata":{"exit_code":1}}'), 'test');
    control.observe(fact('run_lint', pass), 'lint');
    expect(control.verification).toBe('failed');
    control.observe(fact('run_tests', pass), 'test');
    expect(control.verification).toBe('passed');
    expect(interpretResult({ name: 'bash', output: '[exit 0]', success: true }, '{"command":"echo npm test"}').verify).toBe(false);
    for (const command of ['node -e "console.log(\'npm test\')"', 'npm install jest', 'npm test\ntrue', 'npm test || true']) {
      expect(interpretResult({ name: 'bash', output: '[exit 0]', success: true }, JSON.stringify({ command })).verify).toBe(false);
    }
    expect(interpretResult({ name: 'call_tool', output: 'ok', success: true }, '{"name":"apply_patch"}').mutation).toBe(true);
  });
  it('preserves work state across compaction and bounds repeated reminders', () => {
    const c = new TurnControl();
    expect(c.reminder('goal', 1, 5)).toBe('goal');
    expect(c.reminder('next', 1, 5)).toBe('n');
    expect(c.reminder('goal', 2, 5)).toBeUndefined();
    expect(c.reminder('goal', 4, 5)).toBe('goal');
    c.observe(interpretResult({ name: 'edit_batch', output: 'ok', success: true }, '{"path":"x.ts"}'), 'write');
    c.observe(interpretResult({ name: 'run_tests', output: skip, success: true }), 'test');
    expect(c.restore()).toContain('Verification since the last change: skipped');
    expect(c.restore()).toContain('x.ts');
    expect(c.reminder('goal', 5, 5)).toBe('goal');
    expect(c.limits(1000, 500).outputChars).toBe(1200);
  });
  it('runs through more than forty target exits with real tool steps', async () => {
    const batches: Call[][] = Array.from({ length: 46 }, () => [[{ name: 'readfile' }], []]).flat();
    let exits = 0;
    const result = await simulate(batches, () => ({ shouldContinue: ++exits < 46, kind: 'target' }), { max: 0 });
    expect(result.executions).toHaveLength(46);
    expect(result.outcome).toMatchObject({ state: 'completed', continuations: 45 });
  });

  it('does not dedup the same read when the file keeps changing', async () => {
    const batches = Array.from({ length: 18 }, (_, i) => [
      { name: 'readfile', args: { file_path: 'build.log' }, output: 'line ' + i },
    ]);
    const result = await simulate(batches, undefined, { max: 0 });
    expect(result.executions).toHaveLength(18);
    expect(result.outcome).toMatchObject({ state: 'completed', progress: 18 });
  });

  it('allows repeated verified waits beyond loop and tool dedup thresholds', async () => {
    const call = { name: 'bash_output', args: { pid: 567, block: true },
      output: '{"pid":567,"status":"running","wait_outcome":"timeout"}' };
    const result = await simulate(Array.from({ length: 18 }, () => [call]), undefined, { max: 0 });
    expect(result.executions).toHaveLength(18);
    expect(result.outcome).toMatchObject({ state: 'completed', progress: 0 });
  });

  it('keeps a goal active across repeated wrapped waits but still accepts cancellation', async () => {
    const call = { name: 'call_tool', args: { name: 'wait_agents', args: {} },
      output: '{"wait_outcome":"timeout","running_members":1}' };
    const ac = new AbortController();
    let exits = 0;
    const result = await simulate(Array.from({ length: 16 }, () => [[call], []]).flat(), () => {
      if (++exits === 16) ac.abort();
      return { shouldContinue: true, kind: 'target' };
    }, { max: 0, ac });
    expect(result.executions).toHaveLength(16);
    expect(result.outcome).toMatchObject({ state: 'interrupted', progress: 0, continuations: 15 });
  });

  it('still catches repeated stale results and does not treat input prompts or wrong handles as waits', () => {
    const turn = new TurnControl();
    for (const pid of [23, 42]) {
      const output = JSON.stringify({ pid, status: 'running', wait_outcome: 'timeout', waiting_for_input: pid === 42 });
      const fact = interpretResult({ name: 'bash_output', output, success: true }, '{"pid":42,"block":true}');
      expect(fact.verifiedWait).toBe(false);
      turn.observe(fact, 'poll');
      turn.repeatedStall();
    }
    for (let i = 0; i < 5; i++) {
      turn.observe(interpretResult({ name: 'readfile', output: 'same', success: true }), 'same');
      expect(turn.repeatedStall()).toBe(false);
    }
    turn.observe(interpretResult({ name: 'readfile', output: 'same', success: true }), 'same');
    expect(turn.repeatedStall()).toBe(true);
  });

  it('recognizes new evidence for the same read and distinct failed attempts', () => {
    const turn = new TurnControl();
    for (let i = 0; i < 20; i++) {
      turn.observe(interpretResult({ name: 'readfile', output: 'line ' + i, success: true }), 'same');
      expect(turn.repeatedStall()).toBe(false);
      expect(turn.admit('target', false)).toBeUndefined();
    }
    for (let i = 0; i < 20; i++) {
      turn.observe(interpretResult({ name: 'run_tests', output: 'failed ' + i, success: false }), 'test');
      expect(turn.repeatedStall()).toBe(false);
    }
  });

  it('bounds repeated Stop decisions without progress, terminal state is immutable', () => {
    const c = new TurnControl();
    for (let i = 0; i < 3; i++) {
      expect(c.admit('stop_hook', false)).toBeUndefined();
    }
    expect(c.admit('stop_hook', false)).toBe('no_progress');
    const stopped = c.finish('no_progress', false, false);
    expect(c.finish(null, false, false)).toBe(stopped);
  });
});


describe('verification bookkeeping', () => {
  const fact = (name: string, output: string, args = '{}') => interpretResult({ name, output, success: true }, args);
  it('a docs-only edit completes, a docs edit with a failed check does not', () => {
    const c = new TurnControl();
    c.observe(fact('write_file', '{"status":"success"}', '{"file_path":"README.md"}'), 'w');
    expect(c.finish(null, false, false).state).toBe('completed');
    const d = new TurnControl();
    d.observe(fact('write_file', '{"status":"success"}', '{"file_path":"docs/a.md"}'), 'w');
    d.observe(fact('run_tests', '{"metadata":{"exit_code":1}}'), 't');
    expect(d.finish(null, false, false).state).toBe('unverified');
    const e = new TurnControl();
    e.observe(fact('write_file', '{"status":"success"}', '{"file_path":"src/a.ts"}'), 'w');
    expect(e.finish(null, false, false).state).toBe('unverified');
  });
  it('a skipped or inconclusive extra check keeps an earlier pass on the same revision', () => {
    const c = new TurnControl();
    c.observe(fact('write_file', '{"status":"success"}', '{"file_path":"src/a.ts"}'), 'w');
    c.observe(fact('run_tests', pass), 't');
    c.observe(fact('run_lint', skip), 'l');
    expect(c.verification).toBe('passed');
    c.observe(fact('write_file', '{"status":"success"}', '{"file_path":"src/b.ts"}'), 'w2');
    c.observe(fact('run_lint', skip), 'l');
    expect(c.verification).toBe('skipped');
  });
});

describe('test runner summaries', () => {
  it('reads the summary line of common runners', async () => {
    const { readTestSummary } = await import('../verifyReceipt.js');
    expect(readTestSummary('ℹ tests 3\nℹ pass 3\nℹ fail 0')).toBe('passed');
    expect(readTestSummary('ℹ pass 2\nℹ fail 1')).toBe('failed');
    expect(readTestSummary(' Test Files  3 passed (3)\n      Tests  20 passed (20)')).toBe('passed');
    expect(readTestSummary('      Tests  1 failed | 19 passed (20)')).toBe('failed');
    expect(readTestSummary('Tests:       2 failed, 8 passed, 10 total')).toBe('failed');
    expect(readTestSummary('==== 5 passed in 0.12s ====')).toBe('passed');
    expect(readTestSummary('=== 1 failed, 4 passed in 0.3s ===')).toBe('failed');
    expect(readTestSummary('  4 passing (12ms)\n  1 failing')).toBe('failed');
    expect(readTestSummary('test result: ok. 7 passed; 0 failed; 0 ignored')).toBe('passed');
    expect(readTestSummary('ok  \tgithub.com/x/y\t0.01s')).toBe('passed');
    expect(readTestSummary('--- FAIL: TestX\nFAIL\tgithub.com/x/y\t0.01s')).toBe('failed');
    expect(readTestSummary('build succeeded, all good')).toBeUndefined();
  });
});
