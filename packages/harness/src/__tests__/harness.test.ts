import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, writeFileSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  BUILTIN_HARNESS_ID,
  HermesAgentHarness,
  OpenCodeAgentHarness,
  PiAgentHarness,
  createHarnessRegistry,
  createHermesStreamJsonParser,
  createOpenCodeNdjsonParser,
  createPiNdjsonParser,
  wrapChatEngineAsHarness,
  type AgentHarness,
  type HarnessCapabilities,
  type HarnessEvent,
} from '../index.js';

const MOCK_CAPS: HarnessCapabilities = {
  streamingText: true,
  streamingReasoning: false,
  streamingFileEdits: false,
  midTurnInject: 'none',
  steer: false,
  pauseResume: false,
  toolApprovalCallback: false,
  askUserCallback: false,
  compaction: false,
  memoryReset: true,
  sessionResume: false,
  hostTools: false,
  providerRouting: 'harness',
};

function makeFakeHarness(id: string, kind: 'builtin' | 'external' = 'external'): AgentHarness {
  return {
    id,
    displayName: `Fake ${id}`,
    kind,
    capabilities: { ...MOCK_CAPS },
    async runTurn(input) {
      input.emit({ type: 'text', delta: `from:${id}:${input.prompt}` });
      return { text: `from:${id}:${input.prompt}` };
    },
  };
}

describe('HarnessRegistry resolution & hot-swap', () => {
  const prevEnv = { mevrel: process.env.MEVREL_HARNESS, neox: process.env.NEOX_AGENT_HARNESS };

  beforeEach(() => {
    delete process.env.MEVREL_HARNESS;
    delete process.env.NEOX_AGENT_HARNESS;
  });

  afterEach(() => {
    if (prevEnv.mevrel === undefined) delete process.env.MEVREL_HARNESS;
    else process.env.MEVREL_HARNESS = prevEnv.mevrel;
    if (prevEnv.neox === undefined) delete process.env.NEOX_AGENT_HARNESS;
    else process.env.NEOX_AGENT_HARNESS = prevEnv.neox;
  });

  it('resolves by strict precedence: request > session binding > resolver > default > builtin fallback', () => {
    const reg = createHarnessRegistry();
    reg.register(makeFakeHarness(BUILTIN_HARNESS_ID, 'builtin'));
    reg.register(makeFakeHarness('pi'));
    reg.register(makeFakeHarness('opencode'));
    reg.register(makeFakeHarness('hermes'));
    const codex = makeFakeHarness('codex');

    expect(reg.resolve('s1')?.id).toBe('mevrel');
    reg.setDefaultHarness('hermes');
    expect(reg.resolve('s1')?.id).toBe('hermes');

    const disposeResolver = reg.registerResolver((sid) => (sid === 's1' ? codex : null));
    expect(reg.resolve('s1')?.id).toBe('codex');
    expect(reg.resolve('s2')?.id).toBe('hermes');

    reg.bindSession('s1', 'opencode');
    expect(reg.resolve('s1')?.id).toBe('opencode');

    expect(reg.resolve('s1', { harnessId: 'mevrel' })?.id).toBe('mevrel');
    expect(reg.resolve('s1', { metadata: { harnessId: 'pi' } })?.id).toBe('pi');

    reg.clearSessionBinding('s1');
    disposeResolver();
    expect(reg.resolve('s1')?.id).toBe('hermes');
  });

  it('reads MEVREL_HARNESS env default and isolates throwing resolvers', () => {
    const reg = createHarnessRegistry();
    reg.register(makeFakeHarness(BUILTIN_HARNESS_ID, 'builtin'));
    reg.register(makeFakeHarness('hermes'));
    reg.registerResolver(() => { throw new Error('broken plugin'); });

    process.env.MEVREL_HARNESS = 'hermes';
    expect(reg.resolve('s9')?.id).toBe('hermes');
  });

  it('lists descriptors and probes availability via detectAll()', async () => {
    const reg = createHarnessRegistry();
    reg.register(makeFakeHarness(BUILTIN_HARNESS_ID, 'builtin'));
    reg.register({
      ...makeFakeHarness('pi'),
      async detect() { return { available: true, binary: '/usr/local/bin/pi', version: '1.5.2' }; },
    });
    reg.register({
      ...makeFakeHarness('broken'),
      async detect() { throw new Error('ENOENT'); },
    });

    expect(reg.list().map((d) => d.id)).toEqual(['mevrel', 'pi', 'broken']);
    const detected = await reg.detectAll();
    expect(detected.find((d) => d.id === 'mevrel')?.availability.available).toBe(true);
    expect(detected.find((d) => d.id === 'pi')?.availability.version).toBe('1.5.2');
    expect(detected.find((d) => d.id === 'broken')?.availability.available).toBe(false);
  });
});

describe('PiAgentHarness RPC & JSON modes', () => {
  it('parses Pi streaming deltas, tools, retry recovery, and usage', () => {
    const parser = createPiNdjsonParser();
    const events: HarnessEvent[] = [];
    const lines = [
      JSON.stringify({ type: 'session', id: 'pi-sess-42' }),
      JSON.stringify({ type: 'message_start' }),
      JSON.stringify({ type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta: 'checking...' } }),
      JSON.stringify({ type: 'tool_execution_start', toolCallId: 'tc-1', toolName: 'bash', args: { command: 'ls' } }),
      JSON.stringify({ type: 'tool_execution_end', toolCallId: 'tc-1', toolName: 'bash', isError: false, result: { content: [{ type: 'text', text: 'index.ts' }] } }),
      JSON.stringify({ type: 'message_end', message: { role: 'assistant', stopReason: 'error', errorMessage: 'ECONNRESET' } }),
      JSON.stringify({ type: 'message_start' }),
      JSON.stringify({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'Hello ' } }),
      JSON.stringify({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'from Pi!' } }),
      JSON.stringify({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'Hello from Pi!' }], usage: { input: 120, output: 30, cacheRead: 40 } } }),
      JSON.stringify({ type: 'agent_settled', aborted: false }),
    ];
    for (const l of lines) events.push(...parser.feed(l));

    expect(events.some((e) => e.type === 'reasoning' && e.delta === 'checking...')).toBe(true);
    expect(events.some((e) => e.type === 'tool_call_start' && e.name === 'execute_shell')).toBe(true);
    expect(events.some((e) => e.type === 'token_usage' && e.inputTokens === 120)).toBe(true);

    const st = parser.getState();
    expect(st.externalSessionId).toBe('pi-sess-42');
    expect(st.text).toBe('Hello from Pi!');
    expect(st.failedError).toBeUndefined();
    expect(st.toolCalls).toBe(1);
    expect(st.totalTokens).toBe(150);
  });

  it('runs persistent pi --mode rpc with prompt, steer, compact, new_session, abort, and listModels', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mevrel-pi-rpc-'));
    const bin = join(dir, 'fake-pi-rpc');
    writeFileSync(
      bin,
      `#!/usr/bin/env node
const readline = require('readline');
const args = process.argv.slice(2);
if (args.includes('--version')) { console.log('1.5.2-mock'); process.exit(0); }
const rl = readline.createInterface({ input: process.stdin });
let sessionId = 'pi-rpc-1';
let steered = [];
let compacted = 0;
let slowTimer = null;
const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
rl.on('line', (line) => {
  const cmd = JSON.parse(line);
  if (cmd.type === 'get_state') {
    send({ id: cmd.id, type: 'response', command: 'get_state', success: true, data: { sessionId, isStreaming: false } });
  } else if (cmd.type === 'get_available_models') {
    send({ id: cmd.id, type: 'response', command: 'get_available_models', success: true, data: { models: [{ provider: 'anthropic', id: 'claude-sonnet-5-5', name: 'Sonnet 5.5', contextWindow: 200000, reasoning: true }] } });
  } else if (cmd.type === 'set_model' || cmd.type === 'set_thinking_level') {
    send({ id: cmd.id, type: 'response', command: cmd.type, success: true, data: {} });
  } else if (cmd.type === 'steer' || cmd.type === 'follow_up') {
    steered.push(cmd.type + ':' + cmd.message);
    if (cmd.id) send({ id: cmd.id, type: 'response', command: cmd.type, success: true, data: { disposition: 'queued' } });
  } else if (cmd.type === 'compact') {
    compacted++;
    send({ id: cmd.id, type: 'response', command: 'compact', success: true, data: { tokensBefore: 1000 } });
  } else if (cmd.type === 'new_session') {
    sessionId = 'pi-rpc-2';
    send({ id: cmd.id, type: 'response', command: 'new_session', success: true, data: { cancelled: false } });
  } else if (cmd.type === 'abort') {
    if (slowTimer) { clearTimeout(slowTimer); slowTimer = null; }
    if (cmd.id) send({ id: cmd.id, type: 'response', command: 'abort', success: true });
    send({ type: 'agent_settled', aborted: true });
  } else if (cmd.type === 'prompt') {
    send({ id: cmd.id, type: 'response', command: 'prompt', success: true, data: { disposition: 'started' } });
    if (cmd.message === 'WAIT_STEER') {
      slowTimer = setTimeout(() => {
        const reply = 'steered=' + steered.join(',') + ';compacted=' + compacted;
        send({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: reply } });
        send({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: reply }], usage: { input: 20, output: 10 } } });
        send({ type: 'agent_settled', aborted: false });
      }, 120);
    } else if (cmd.message === 'HANG') {
      slowTimer = setTimeout(() => {}, 10000);
    } else {
      const reply = 'rpc:' + sessionId + ':' + cmd.message;
      send({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: reply } });
      send({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: reply }], usage: { input: 10, output: 5 } } });
      send({ type: 'agent_settled', aborted: false });
    }
  }
});
`,
    );
    chmodSync(bin, 0o755);

    try {
      const harness = new PiAgentHarness({ binary: bin, transport: 'rpc' });
      expect((await harness.detect()).version).toBe('1.5.2-mock');

      const models = await harness.listModels({ cwd: dir });
      expect(models).toHaveLength(1);
      expect(models[0]?.id).toBe('anthropic/claude-sonnet-5-5');

      const r1 = await harness.runTurn({
        sessionId: 's-rpc',
        prompt: 'hello',
        cwd: dir,
        modelName: 'anthropic/claude-sonnet-5-5',
        effortLevel: 'high',
        signal: new AbortController().signal,
        emit: () => {},
      });
      expect(r1.text).toBe('rpc:pi-rpc-1:hello');
      expect(r1.externalSessionId).toBe('pi-rpc-1');

      // Compact + mid-turn steer
      await harness.compact('s-rpc');
      const turn2Promise = harness.runTurn({
        sessionId: 's-rpc',
        prompt: 'WAIT_STEER',
        cwd: dir,
        signal: new AbortController().signal,
        emit: () => {},
      });
      await new Promise((r) => setTimeout(r, 30));
      const pos = harness.injectMessage('s-rpc', { message: 'focus-tests', when: 'next-step' });
      expect(pos).toBe(1);
      const r2 = await turn2Promise;
      expect(r2.text).toBe('steered=steer:focus-tests;compacted=1');

      // Abort mid-turn without killing process
      const ac = new AbortController();
      setTimeout(() => ac.abort(), 50);
      const r3 = await harness.runTurn({
        sessionId: 's-rpc',
        prompt: 'HANG',
        cwd: dir,
        signal: ac.signal,
        emit: () => {},
      });
      expect(r3.interrupted).toBe(true);

      // Clear → new_session
      await harness.clear('s-rpc');
      const r4 = await harness.runTurn({
        sessionId: 's-rpc',
        prompt: 'fresh',
        cwd: dir,
        signal: new AbortController().signal,
        emit: () => {},
      });
      expect(r4.text).toBe('rpc:pi-rpc-2:fresh');

      harness.dispose();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('OpenCodeAgentHarness ACP & JSON modes', () => {
  it('parses OpenCode run --format json stream cleanly', () => {
    const parser = createOpenCodeNdjsonParser();
    const events: HarnessEvent[] = [];
    const lines = [
      JSON.stringify({ type: 'step_start', sessionID: 'oc-77' }),
      JSON.stringify({ type: 'reasoning', sessionID: 'oc-77', part: { text: 'plan...' } }),
      JSON.stringify({
        type: 'tool_use',
        sessionID: 'oc-77',
        part: { callID: 'c1', tool: 'edit', state: { status: 'completed', title: 'update app.ts', input: { filePath: 'src/app.ts' }, output: 'ok' } },
      }),
      JSON.stringify({ type: 'text', sessionID: 'oc-77', part: { text: 'Patched src/app.ts' } }),
      JSON.stringify({ type: 'step_finish', sessionID: 'oc-77', part: { reason: 'stop', tokens: { input: 200, output: 50, cache: { read: 80, write: 10 } } } }),
    ];
    for (const l of lines) events.push(...parser.feed(l));

    expect(events.some((e) => e.type === 'tool_call_start' && e.name === 'edit' && e.targetPath === 'src/app.ts')).toBe(true);
    expect(parser.getState().externalSessionId).toBe('oc-77');
    expect(parser.getState().totalTokens).toBe(260);
  });

  it('speaks persistent ACP (initialize, session/new, request_permission, diff, cancel) and lists models', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mevrel-oc-acp-'));
    const bin = join(dir, 'fake-opencode-acp');
    writeFileSync(
      bin,
      `#!/usr/bin/env node
const readline = require('readline');
const args = process.argv.slice(2);
if (args.includes('--version')) { console.log('1.18.32-mock'); process.exit(0); }
if (args[0] === 'models') { console.log('opencode/deepseek-v4.1-flash-free\\nopencode-go/claude-sonnet-5-5'); process.exit(0); }
const rl = readline.createInterface({ input: process.stdin });
const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
let pendingPerm = null;
let promptReqId = null;
rl.on('line', (line) => {
  const m = JSON.parse(line);
  if (m.id !== undefined && m.method === undefined) {
    if (pendingPerm) {
      const fn = pendingPerm; pendingPerm = null; fn(m.result);
    }
    return;
  }
  if (m.method === 'initialize') {
    send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });
  } else if (m.method === 'session/new') {
    send({ jsonrpc: '2.0', id: m.id, result: { sessionId: 'oc-acp-1' } });
  } else if (m.method === 'session/cancel') {
    if (promptReqId !== null) {
      const id = promptReqId; promptReqId = null;
      send({ jsonrpc: '2.0', id, result: { stopReason: 'cancelled' } });
    }
  } else if (m.method === 'session/prompt') {
    const text = m.params.prompt[0].text;
    if (text === 'ASK_PERM') {
      send({ jsonrpc: '2.0', id: 99, method: 'session/request_permission', params: { sessionId: 'oc-acp-1', toolCall: { kind: 'edit', title: 'edit foo.ts', rawInput: { file_path: 'foo.ts' } }, options: [{ optionId: 'allow1', kind: 'allow_once' }, { optionId: 'deny1', kind: 'reject_once' }] } });
      pendingPerm = (res) => {
        const picked = res?.outcome?.optionId;
        send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'oc-acp-1', update: { sessionUpdate: 'tool_call', toolCallId: 't1', kind: 'edit', title: 'edit foo.ts', status: 'in_progress', rawInput: { file_path: 'foo.ts' } } } });
        send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'oc-acp-1', update: { sessionUpdate: 'tool_call_update', toolCallId: 't1', kind: 'edit', status: 'completed', content: [{ type: 'diff', path: 'foo.ts', oldText: 'a', newText: 'b' }] } } });
        send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'oc-acp-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'perm=' + picked } } } });
        send({ jsonrpc: '2.0', id: m.id, result: { stopReason: 'end_turn' } });
      };
    } else if (text === 'HANG') {
      promptReqId = m.id;
    }
  }
});
`,
    );
    chmodSync(bin, 0o755);

    try {
      const harness = new OpenCodeAgentHarness({ binary: bin, transport: 'acp' });
      const models = await harness.listModels({ cwd: dir });
      expect(models.map((m) => m.id)).toEqual(['opencode/deepseek-v4.1-flash-free', 'opencode-go/claude-sonnet-5-5']);

      const events: HarnessEvent[] = [];
      const approvalCalls: string[] = [];
      const r1 = await harness.runTurn({
        sessionId: 's-oc',
        prompt: 'ASK_PERM',
        cwd: dir,
        signal: new AbortController().signal,
        emit: (e) => events.push(e),
        requestApproval: async (req) => {
          approvalCalls.push(`${req.toolName}:${req.category}`);
          return { approved: true };
        },
      });
      expect(r1.text).toBe('perm=allow1');
      expect(approvalCalls).toEqual(['edit_file:write']);
      expect(events.some((e) => e.type === 'edit_file_stream' && e.path === 'foo.ts')).toBe(true);

      const ac = new AbortController();
      setTimeout(() => ac.abort(), 50);
      const r2 = await harness.runTurn({
        sessionId: 's-oc',
        prompt: 'HANG',
        cwd: dir,
        signal: ac.signal,
        emit: () => {},
      });
      expect(r2.interrupted).toBe(true);
      harness.dispose();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('HermesAgentHarness ACP + stream-json fallback', () => {
  it('parses Hermes stream-json events (init, reasoning, tool_use/tool_result, usage, result)', () => {
    const parser = createHermesStreamJsonParser();
    const events: HarnessEvent[] = [];
    const lines = [
      JSON.stringify({ type: 'init', session_id: 'hermes-s-1' }),
      JSON.stringify({ type: 'thinking_delta', delta: 'analyzing repo' }),
      JSON.stringify({ type: 'tool_use', id: 'tu-1', name: 'terminal', input: { command: 'git status' } }),
      JSON.stringify({ type: 'tool_result', tool_use_id: 'tu-1', output: 'clean', is_error: false }),
      JSON.stringify({ type: 'text_delta', delta: 'Repo is clean.' }),
      JSON.stringify({ type: 'result', session_id: 'hermes-s-1', usage: { input_tokens: 90, output_tokens: 15, cache_read_tokens: 30 } }),
    ];
    for (const l of lines) events.push(...parser.feed(l));

    expect(events.some((e) => e.type === 'reasoning' && e.delta === 'analyzing repo')).toBe(true);
    expect(events.some((e) => e.type === 'tool_call_start' && e.name === 'execute_shell')).toBe(true);
    expect(events.some((e) => e.type === 'tool_call_end' && e.name === 'execute_shell' && e.success === true)).toBe(true);
    expect(events.some((e) => e.type === 'token_usage' && e.inputTokens === 90 && e.outputTokens === 15)).toBe(true);
    expect(parser.getState().externalSessionId).toBe('hermes-s-1');
    expect(parser.getState().text).toBe('Repo is clean.');
  });

  it('auto-falls back from hermes acp to hermes chat -q --format stream-json when acp is unsupported', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mevrel-hermes-'));
    const bin = join(dir, 'fake-hermes');
    writeFileSync(
      bin,
      `#!/usr/bin/env node
const args = process.argv.slice(2);
if (args.includes('--version')) { console.log('hermes 0.8.0-mock'); process.exit(0); }
if (args[0] === 'acp') { console.error('error: unknown command acp'); process.exit(2); }
const rIdx = args.indexOf('--resume');
const prev = rIdx >= 0 ? args[rIdx + 1] : 'new';
const qIdx = args.indexOf('-q');
const prompt = qIdx >= 0 ? args[qIdx + 1] : '';
console.log(JSON.stringify({ type: 'init', session_id: 'hermes-live-7' }));
console.log(JSON.stringify({ type: 'text_delta', delta: 'hermes:' + prev + ':' + prompt }));
console.log(JSON.stringify({ type: 'result', session_id: 'hermes-live-7', usage: { input_tokens: 12, output_tokens: 4 } }));
`,
    );
    chmodSync(bin, 0o755);

    try {
      const harness = new HermesAgentHarness({ binary: bin, transport: 'auto' });
      expect((await harness.detect()).version).toBe('hermes 0.8.0-mock');

      const r1 = await harness.runTurn({
        sessionId: 's-h',
        prompt: 'hi',
        cwd: dir,
        signal: new AbortController().signal,
        emit: () => {},
      });
      expect(r1.failed).toBe(false);
      expect(r1.text).toBe('hermes:new:hi');
      expect(r1.externalSessionId).toBe('hermes-live-7');

      const r2 = await harness.runTurn({
        sessionId: 's-h',
        prompt: 'follow',
        cwd: dir,
        signal: new AbortController().signal,
        emit: () => {},
      });
      expect(r2.text).toBe('hermes:hermes-live-7:follow');
      harness.dispose();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Legacy ChatEngine compatibility adapter', () => {
  it('wraps legacy ChatEngine into AgentHarness and forwards approvals', async () => {
    const approvals: string[] = [];
    const wrapped = wrapChatEngineAsHarness({
      id: 'codex',
      async runTurn(turn) {
        const res = await turn.requestApproval?.({ toolName: 'execute_shell', args: { command: 'rm -rf tmp' } });
        approvals.push(String(res?.approved));
        turn.emit({ type: 'text', delta: 'done' });
        return { text: 'done', toolCalls: 1 };
      },
    });

    const events: HarnessEvent[] = [];
    const out = await wrapped.runTurn({
      sessionId: 's-codex',
      prompt: 'test',
      signal: new AbortController().signal,
      emit: (e) => events.push(e),
      requestApproval: async () => ({ approved: true, remember: false }),
    });
    expect(out.text).toBe('done');
    expect(approvals).toEqual(['true']);
    expect(events.some((e) => e.type === 'text' && e.delta === 'done')).toBe(true);
  });
});
