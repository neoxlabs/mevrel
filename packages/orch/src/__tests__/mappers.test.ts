import { describe, expect, it } from 'vitest';
import { mapCodexNotification, newCodexTurnState } from '../engines/codex/mapCodex.js';
import { mapAcpUpdate, newAcpTurnState } from '../engines/acp/mapAcp.js';
import { mapClaudeMessage, newClaudeTurnState } from '../engines/claude/mapClaude.js';
import { parseUnifiedDiff } from '../engines/unifiedDiff.js';
import { createMemoryBindingStore } from '../bindings.js';
import { createOrchResolver } from '../resolver.js';

describe('Codex app-server → 时间线', () => {
  it('逐字正文 + 命令 + 改文件 + 结束', () => {
    const st = newCodexTurnState();
    const run = (m: string, p: any) => mapCodexNotification(m, p, st);
    expect(run('turn/started', { turn: { id: 't1' } })).toEqual([]);
    expect(run('item/agentMessage/delta', { itemId: 'a1', delta: '收' })).toEqual([{ type: 'text', delta: '收' }]);
    run('item/agentMessage/delta', { itemId: 'a1', delta: '到' });
    /* 已经逐字发过的 agentMessage, completed 不再整段补发 */
    expect(run('item/completed', { item: { type: 'agentMessage', id: 'a1', text: '收到' } })).toEqual([]);
    const start = run('item/started', { item: { type: 'commandExecution', id: 'c1', command: "/bin/zsh -lc 'pnpm test'" } });
    expect(start[0]).toMatchObject({ type: 'tool_call_start', name: 'execute_shell', args: { command: 'pnpm test' } });
    const end = run('item/completed', { item: { type: 'commandExecution', id: 'c1', command: 'pnpm test', exitCode: 0, aggregatedOutput: 'ok', status: 'completed', durationMs: 900 } });
    expect(end[0]).toMatchObject({ type: 'tool_call_end', success: true, output: 'ok', duration: 900 });
    const fc = run('item/completed', { item: { type: 'fileChange', id: 'f1', status: 'completed', changes: [{ path: 'a.ts', kind: { type: 'update', move_path: null }, diff: '@@ -1,2 +1,2 @@\n-a\n+b\n c\n' }] } });
    expect(fc[0]).toMatchObject({ type: 'edit_file_stream', filePath: 'a.ts', oldString: 'a\nc', newString: 'b\nc', startLine: 1 });
    expect(fc[1]).toMatchObject({ type: 'tool_call_end', name: 'edit_file', success: true });
    run('turn/completed', { turn: { id: 't1', status: 'completed' } });
    expect(st).toMatchObject({ done: true, status: 'completed', text: '收到', toolCalls: 2 });
  });

  it('失败轮: 重连提示不算失败, 最后一条错误带出来', () => {
    const st = newCodexTurnState();
    expect(mapCodexNotification('error', { error: { message: 'Reconnecting... 1/5' } }, st)[0]).toMatchObject({ type: 'status' });
    mapCodexNotification('error', { error: { message: 'stream disconnected' } }, st);
    mapCodexNotification('turn/completed', { turn: { status: 'failed' } }, st);
    expect(st).toMatchObject({ status: 'failed', error: 'stream disconnected' });
  });
});

describe('ACP → 时间线', () => {
  it('正文 / 思考 / 工具 / diff', () => {
    const st = newAcpTurnState();
    expect(mapAcpUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '好' } }, st)).toEqual([{ type: 'text', delta: '好' }]);
    expect(mapAcpUpdate({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '想' } }, st)).toEqual([{ type: 'reasoning', delta: '想' }]);
    const s = mapAcpUpdate({ sessionUpdate: 'tool_call', toolCallId: 'x', title: 'Edit a.ts', kind: 'edit', status: 'pending', locations: [{ path: '/p/a.ts' }] }, st);
    expect(s[0]).toMatchObject({ type: 'tool_call_start', name: 'edit_file', args: { file_path: '/p/a.ts' } });
    expect(mapAcpUpdate({ sessionUpdate: 'tool_call_update', toolCallId: 'x', status: 'in_progress' }, st)).toEqual([]);
    const e = mapAcpUpdate({ sessionUpdate: 'tool_call_update', toolCallId: 'x', status: 'completed', content: [{ type: 'diff', path: '/p/a.ts', oldText: 'a', newText: 'b' }] }, st);
    expect(e[0]).toMatchObject({ type: 'edit_file_stream', filePath: '/p/a.ts', oldString: 'a', newString: 'b' });
    expect(e[1]).toMatchObject({ type: 'tool_call_end', name: 'edit_file', success: true });
    expect(st.toolCalls).toBe(1);
  });
});

describe('Claude SDK → 时间线', () => {
  it('init / 逐字 / 工具 / 结果', () => {
    const st = newClaudeTurnState();
    mapClaudeMessage({ type: 'system', subtype: 'init', session_id: 's-1', model: 'opus' }, st);
    expect(st.sessionId).toBe('s-1');
    expect(mapClaudeMessage({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: '改' } } }, st)).toEqual([{ type: 'text', delta: '改' }]);
    /* 整条 assistant 里的正文已逐字发过, 不重复; 工具调用照发 */
    const a = mapClaudeMessage({ type: 'assistant', message: { content: [{ type: 'text', text: '改' }, { type: 'tool_use', id: 'u1', name: 'Bash', input: { command: 'ls' } }] } }, st);
    expect(a).toEqual([expect.objectContaining({ type: 'tool_call_start', name: 'execute_shell', args: expect.objectContaining({ command: 'ls' }) })]);
    const u = mapClaudeMessage({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'u1', content: 'a.ts', is_error: false }] } }, st);
    expect(u[0]).toMatchObject({ type: 'tool_call_end', name: 'execute_shell', success: true, output: 'a.ts' });
    const r = mapClaudeMessage({ type: 'result', subtype: 'success', result: '改', usage: { input_tokens: 10, output_tokens: 5 } }, st);
    expect(r[0]).toMatchObject({ type: 'token_usage', totalTokens: 15 });
    expect(st.result).toMatchObject({ ok: true });
  });
});

describe('统一 diff', () => {
  it('多个 hunk + 增删计数', () => {
    const d = parseUnifiedDiff('--- a\n+++ b\n@@ -1 +1 @@\n-x\n+y\n@@ -10,2 +10,3 @@\n k\n+n1\n+n2\n');
    expect(d.hunks).toHaveLength(2);
    expect(d.hunks[1]).toMatchObject({ startLine: 10, oldString: 'k', newString: 'k\nn1\nn2' });
    expect(d).toMatchObject({ additions: 3, removals: 1 });
  });
});

describe('resolver', () => {
  it('没绑定、没指明 → 不接管; 指明后写绑定并复用实例; 切终端后重建', () => {
    const bindings = createMemoryBindingStore();
    const r = createOrchResolver({ bindings });
    expect(r.resolve('s1', { metadata: {} })).toBeNull();
    const e1 = r.resolve('s1', { metadata: { orchAgent: 'codex' }, workspacePath: '/w' });
    expect(e1?.id).toBe('codex');
    expect(bindings.get('s1')).toMatchObject({ agent: 'codex', cwd: '/w' });
    expect(r.resolve('s1', {})).toBe(e1);
    bindings.patch('s1', { terminalAt: Date.now() + 1000 });
    expect(r.resolve('s1', {})).not.toBe(e1);
    expect(r.resolve('s2', { metadata: { orchAgent: 'nope' } })).toBeNull();
  });
});
