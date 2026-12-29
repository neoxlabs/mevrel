import { describe, it, expect, beforeEach } from 'vitest';
import {
  BUILTIN_HARNESS_ID,
  __resetChatEnginesForTest,
  bindSessionHarness,
  registerAgentHarness,
  resolveActiveHarness,
} from '../../../runtime/chatEngines.js';
import { createMevrelBuiltinHarness } from '../../../runtime/mevrelHarness.js';
import {
  createHarnessBridgeHandlers,
  dispatchExternalHarnessCompact,
  dispatchExternalHarnessInject,
  dispatchExternalHarnessRemovePending,
  dispatchExternalHarnessSteer,
  notifyExternalHarnessAbort,
  notifyExternalHarnessSessionCleared,
  runHarnessTurn,
} from '../chatEngineDispatch.js';
import type { AgentHarness, HarnessCapabilities } from '@mevrel/harness';

const EXT_CAPS: HarnessCapabilities = {
  streamingText: true,
  streamingReasoning: true,
  streamingFileEdits: true,
  midTurnInject: 'next-step',
  steer: true,
  pauseResume: false,
  toolApprovalCallback: true,
  askUserCallback: false,
  compaction: true,
  memoryReset: true,
  sessionResume: true,
  hostTools: false,
  providerRouting: 'harness',
};

describe('chatEngineDispatch — unified AgentHarness turn & control-plane lifecycle', () => {
  beforeEach(() => {
    __resetChatEnginesForTest();
    registerAgentHarness(createMevrelBuiltinHarness({ getSingleRuntime: () => null }));
  });

  it('streams text, tool_call, approval callback, and synthesizes run_result', async () => {
    const published: any[] = [];
    const approvals: string[] = [];
    const mockHarness: AgentHarness = {
      id: 'pi',
      displayName: 'Pi Mock',
      kind: 'external',
      capabilities: { ...EXT_CAPS },
      async runTurn(input) {
        input.emit({ type: 'reasoning', delta: 'planning' });
        const approved = await input.requestApproval?.({
          toolName: 'execute_shell',
          args: { command: 'npm test' },
          category: 'execute',
        });
        approvals.push(String(approved?.approved));
        input.emit({ type: 'tool_call_start', name: 'execute_shell', toolId: 't1', args: { command: 'npm test' } });
        input.emit({ type: 'tool_call_end', name: 'execute_shell', toolId: 't1', success: true, output: 'ok' });
        input.emit({ type: 'text', delta: 'All green' });
        return { text: 'All green', totalTokens: 88, toolCalls: 1 };
      },
    };

    await runHarnessTurn({
      harness: mockHarness,
      sessionId: 'sess-e2e-1',
      prompt: 'run tests',
      workspacePath: '/tmp',
      signal: new AbortController().signal,
      publishRawEvent: (ev) => published.push(ev),
      requestApproval: async () => ({ approved: true, remember: false }),
    });

    expect(approvals).toEqual(['true']);
    expect(published.some((e) => e.type === 'reasoning' && e.delta === 'planning')).toBe(true);
    expect(published.some((e) => e.type === 'tool_call_start' && e.name === 'execute_shell')).toBe(true);
    expect(published.some((e) => e.type === 'text' && e.delta === 'All green')).toBe(true);
    const resultEv = published.find((e) => e.type === 'run_result');
    expect(resultEv).toMatchObject({
      type: 'run_result',
      output: 'All green',
      totalTokens: 88,
      toolCalls: 1,
      failed: false,
      interrupted: false,
      sourceLabel: 'pi',
    });
  });

  it('forwards inject, steer, removePending, compact, abort, and clear to active external harness', async () => {
    const ops: string[] = [];
    registerAgentHarness({
      id: 'pi',
      displayName: 'Pi Control Mock',
      kind: 'external',
      capabilities: { ...EXT_CAPS },
      async runTurn() { return { text: 'ok' }; },
      injectMessage(sid, msg) { ops.push(`inject:${sid}:${msg.when}:${msg.message}`); return 2; },
      steer(sid) { ops.push(`steer:${sid}`); return true; },
      removeLastPendingMessage(sid) { ops.push(`remove:${sid}`); return 'popped'; },
      async compact(sid, opts) { ops.push(`compact:${sid}:${opts?.modelOverride ?? ''}`); },
      abort(sid) { ops.push(`abort:${sid}`); },
      clear(sid, opts) { ops.push(`clear:${sid}:archive=${opts?.archiveMemory}`); },
    });

    // Built-in mevrel returns null / false so server/main.ts falls through to singleRuntime
    expect(resolveActiveHarness('s-builtin', {})?.id).toBe(BUILTIN_HARNESS_ID);
    expect(dispatchExternalHarnessInject('s-builtin', 'hi')).toBeNull();
    expect(dispatchExternalHarnessSteer('s-builtin')).toBeNull();
    expect(dispatchExternalHarnessRemovePending('s-builtin')).toBeUndefined();
    expect(await dispatchExternalHarnessCompact('s-builtin')).toBe(false);

    // Bind session to pi → all control-plane calls route cleanly to Pi
    bindSessionHarness('s-pi', 'pi');
    expect(dispatchExternalHarnessInject('s-pi', 'focus', undefined, 'next-step')).toBe(2);
    expect(dispatchExternalHarnessSteer('s-pi')).toBe(true);
    expect(dispatchExternalHarnessRemovePending('s-pi')).toBe('popped');
    expect(await dispatchExternalHarnessCompact('s-pi', 'm1')).toBe(true);
    notifyExternalHarnessAbort('s-pi');
    notifyExternalHarnessSessionCleared('s-pi', false);
    notifyExternalHarnessSessionCleared('s-pi', true);

    expect(ops).toEqual([
      'inject:s-pi:next-step:focus',
      'steer:s-pi',
      'remove:s-pi',
      'compact:s-pi:m1',
      'abort:s-pi',
      'clear:s-pi:archive=false',
      'clear:s-pi:archive=true',
    ]);
  });

  it('exposes listHarnesses / getDefaultHarness / setDefaultHarness / setSessionHarness on bridge handlers', () => {
    const handlers = createHarnessBridgeHandlers();
    expect(handlers.getDefaultHarness()).toBe('mevrel');
    expect(handlers.listHarnesses().map((h) => h.id)).toEqual(expect.arrayContaining(['mevrel', 'pi', 'opencode', 'hermes']));

    handlers.setDefaultHarness('opencode');
    expect(handlers.getDefaultHarness()).toBe('opencode');

    handlers.setSessionHarness('s-h', 'hermes');
    expect(handlers.getSessionHarness('s-h')).toBe('hermes');

    handlers.setSessionHarness('s-h', null);
    expect(handlers.getSessionHarness('s-h')).toBe('opencode');
  });
});
