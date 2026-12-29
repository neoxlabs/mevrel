// 假的 ACP Agent (V-02 测试用): stdin 读 JSON-RPC (一行一帧), 按协议 v1 回 initialize / session/new,
// session/prompt 时推几条 session/update, 中间问两次权限 (副本里 / 副本外)、替它写一次读一次文件, 最后回 stopReason。
// 收到的东西写进 FAKE_ACP_REPORT (JSON) 供测试断言。不联网、不调模型。
//
// FAKE_ACP_MODE:
//   work      (默认) 上面那一整套
//   hang      说一句话后干等, 收到 session/cancel 回 stopReason=cancelled
//   stubborn  说一句话后干等, 不理 session/cancel、SIGTERM、stdin 关闭 (测「点停也得真停」)
//   auth      session/new 回 auth_required (-32000)
//   early     不理 session/prompt, 握手后 20ms 退出 0 (没答完)
import { writeFileSync } from 'node:fs';
import * as path from 'node:path';
import { createInterface } from 'node:readline';

if (process.argv.includes('--version')) {
  process.stdout.write('fake-acp 0.1.0\n');
  process.exit(0);
}

const mode = process.env.FAKE_ACP_MODE ?? 'work';
const reportPath = process.env.FAKE_ACP_REPORT;
const report = { argv: process.argv.slice(2), methods: [], init: null, cwd: null, prompt: null, permissions: [], fs: [], cancelled: false };
const save = () => { if (reportPath) writeFileSync(reportPath, JSON.stringify(report, null, 2)); };
save();

const send = (frame) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...frame })}\n`);
const waiting = new Map();
let nextId = 1000;
const request = (method, params) => new Promise((resolve) => {
  const id = nextId++;
  waiting.set(id, resolve);
  send({ id, method, params });
});
const sessionId = 'fake-session-1';
const update = (u) => send({ method: 'session/update', params: { sessionId, update: u } });
const say = (text) => update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });
let onCancel = () => {};

async function work(frame) {
  const cwd = report.cwd;
  const hello = path.join(cwd, 'hello.txt');
  const outside = process.env.FAKE_ACP_OUTSIDE;
  say('开始干活');
  say('\n');
  update({ sessionUpdate: 'plan', entries: [{ content: '写文件', priority: 'high', status: 'in_progress' }, { content: '读回来', priority: 'medium', status: 'pending' }] });

  update({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Write hello.txt', kind: 'edit', status: 'pending', locations: [{ path: hello }] });
  const p1 = await request('session/request_permission', {
    sessionId,
    toolCall: { toolCallId: 't1', title: 'Write hello.txt', kind: 'edit', locations: [{ path: hello }] },
    options: [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }, { optionId: 'always', name: 'Always', kind: 'allow_always' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }],
  });
  report.permissions.push({ tool: 't1', ...p1 });
  if (p1.result?.outcome?.optionId === 'yes') {
    const w = await request('fs/write_text_file', { sessionId, path: hello, content: 'hi from acp\n' });
    report.fs.push({ op: 'write-inside', ...w });
  }
  update({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed', content: [{ type: 'diff', path: hello, oldText: null, newText: 'hi from acp\n' }] });

  update({ sessionUpdate: 'tool_call', toolCallId: 't2', title: 'Write outside', kind: 'edit', status: 'pending', locations: [{ path: outside }] });
  const p2 = await request('session/request_permission', {
    sessionId,
    toolCall: { toolCallId: 't2', title: 'Write outside', kind: 'edit', locations: [{ path: outside }] },
    options: [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }],
  });
  report.permissions.push({ tool: 't2', ...p2 });
  update({ sessionUpdate: 'tool_call_update', toolCallId: 't2', status: 'failed', content: [{ type: 'content', content: { type: 'text', text: 'rejected' } }] });

  /* 不问权限直接让客户端写副本外: 客户端自己也得拦 */
  const w2 = await request('fs/write_text_file', { sessionId, path: outside, content: 'should not land\n' });
  report.fs.push({ op: 'write-outside', ...w2 });
  const r = await request('fs/read_text_file', { sessionId, path: hello });
  report.fs.push({ op: 'read-inside', ...r });
  save();

  update({ sessionUpdate: 'tool_call', toolCallId: 't3', title: 'npm test', kind: 'execute', status: 'completed', rawInput: { command: 'npm test' } });
  update({ sessionUpdate: 'plan', entries: [{ content: '写文件', priority: 'high', status: 'completed' }, { content: '读回来', priority: 'medium', status: 'completed' }] });
  say('写好了。');
  send({ id: frame.id, result: { stopReason: 'end_turn', usage: { totalTokens: 150, inputTokens: 120, outputTokens: 30, cachedReadTokens: 20 } } });
}

async function hang(frame, honourCancel) {
  say('干到一半\n');
  await new Promise((resolve) => { onCancel = resolve; });
  report.cancelled = true;
  save();
  if (honourCancel) send({ id: frame.id, result: { stopReason: 'cancelled' } });
}

createInterface({ input: process.stdin }).on('line', (line) => {
  let frame;
  try { frame = JSON.parse(line); } catch { return; }
  if (frame.method === undefined) {
    const resolve = waiting.get(frame.id);
    waiting.delete(frame.id);
    resolve?.({ result: frame.result, error: frame.error });
    return;
  }
  report.methods.push(frame.method);
  save();
  const reply = (result) => send({ id: frame.id, result });
  switch (frame.method) {
    case 'initialize':
      report.init = frame.params;
      save();
      reply({ protocolVersion: 1, agentCapabilities: { loadSession: false, promptCapabilities: {} }, authMethods: [] });
      if (mode === 'early') setTimeout(() => process.exit(0), 20);
      return;
    case 'session/new':
      report.cwd = frame.params.cwd;
      save();
      if (mode === 'auth') return send({ id: frame.id, error: { code: -32000, message: 'Authentication required' } });
      return reply({ sessionId });
    case 'session/prompt':
      report.prompt = frame.params.prompt;
      save();
      if (mode === 'hang') return void hang(frame, true);
      if (mode === 'stubborn') return void hang(frame, false);
      if (mode === 'early') return;
      return void work(frame);
    case 'session/cancel':
      onCancel();
      return;
    default:
      if (frame.id !== undefined) send({ id: frame.id, error: { code: -32601, message: 'Method not found' } });
  }
});
/* stubborn 连 SIGTERM 和 stdin 关闭都不理, 只有 SIGKILL 停得掉 */
if (mode === 'stubborn') process.on('SIGTERM', () => { report.sawSigterm = true; save(); });
process.stdin.on('end', () => { save(); if (mode !== 'stubborn') process.exit(0); });
setTimeout(() => process.exit(3), 30_000).unref();
