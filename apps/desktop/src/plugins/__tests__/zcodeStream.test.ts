/**
 * ZCode stream-json 解析 + 失败原因取 stderr 第一行报错 (11-27)
 *
 *   形状照 zcode.cjs 0.17.1 源码造 (mapSessionEvent / 收尾 result), 本机 CLI 没默认模型跑不出真录像。
 */
import { describe, expect, it } from 'vitest';
import { createStreamParser, type ParsedEvent } from '../externalAgent/streamParsers.js';
import { createStderrReason } from '../externalAgent/stderrReason.js';

const sid = 'sess_ce4a3eec-9619-41ab-a9d2-c2aa59bbddbe';
const ev = (type: string, payload: unknown, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ type, sessionId: sid, turnId: 'turn_1', eventId: 'e', seq: 1, timestamp: 0, traceId: 't', payload, ...extra });

function replay(lines: string[]) {
  const p = createStreamParser('zcode-stream-json');
  const all: ParsedEvent[] = [];
  let text = '';
  for (const l of lines) for (const e of p.feed(l)) {
    all.push(e);
    if (e.text) text = e.replacesText ? e.text : text + e.text;
  }
  return { all, text };
}

describe('zcode-stream-json', () => {
  it('会话 id / 实际模型 / 片段正文 / 工具步骤 / 用量 / 结束', () => {
    const { all, text } = replay([
      ev('session.created', {}),
      ev('session.updated', { messageCount: 1, providerId: 'account:bigmodel-start-plan', modelId: 'glm-5.4' }),
      ev('model.streaming', { kind: 'reasoning_delta', delta: '想一想' }),
      ev('model.streaming', { kind: 'text_delta', delta: '改好' }),
      ev('model.streaming', { kind: 'text_delta', delta: '了' }),
      ev('tool.updated', { kind: 'started', toolCallId: 'c1', toolName: 'Write', input: { file_path: 'a.js' } }),
      ev('tool.updated', { kind: 'result', toolCallId: 'c1', result: 'ok' }),
      ev('tool.updated', { kind: 'started', toolCallId: 'c2', toolName: 'Bash', input: { command: 'npm test' } }),
      ev('tool.updated', { kind: 'error', toolCallId: 'c2', error: { message: 'exit 1' } }),
      JSON.stringify({ type: 'result', sessionId: sid, response: '改好了', usage: { inputTokens: 1200, outputTokens: 80, reasoningTokens: 20, cacheReadTokens: 900 }, projection: { status: 'idle' } }),
    ]);
    expect(all.find((e) => e.resumeId)?.resumeId).toBe(sid);
    expect(all.find((e) => e.model)?.model).toBe('account:bigmodel-start-plan/glm-5.4');
    expect(text).toBe('改好了\n');
    const steps = all.filter((e) => e.step).map((e) => e.step!);
    expect(steps.map((s) => `${s.phase}:${s.name}`)).toEqual(['start:write_file', 'end:write_file', 'start:execute_shell', 'end:execute_shell']);
    expect(steps[0].targetPath).toBe('a.js');
    expect(steps[1].args?.file_path).toBe('a.js');
    expect(steps[3].success).toBe(false);
    expect(all.find((e) => e.usage)?.usage).toEqual({ input: 1200, output: 100, cacheRead: 900 });
    expect(all.some((e) => e.done && !e.error)).toBe(true);
  });

  it('turn.failed → 错误; 额度类是 fatal', () => {
    const { all } = replay([ev('turn.failed', { error: { message: '429 quota exceeded' } })]);
    const err = all.find((e) => e.error);
    expect(err?.error).toBe('429 quota exceeded');
    expect(err?.fatal).toBe(true);
  });

  it('非 JSON 行原样当文本', () => {
    expect(replay(['hello']).all[0]).toEqual({ line: 'hello' });
  });
});

describe('stderr 失败原因', () => {
  it('打包 CLI 甩源码时取第一行 Error, 并给 ZCode 没选模型一句能照做的话', () => {
    const r = createStderrReason();
    r.feed('Error: Select a model before sending a message (traceId: f230bd5e)\n/Applications/ZCode.app/.../zcode.cjs:2300\n');
    r.feed('    deps: ${_}}`,"params")};let i={keyword:"dependencies"'.repeat(50));
    const msg = r.reason('…function a({schema:d})…');
    expect(msg).toMatch(/^ZCode 命令行还没有默认模型/);
    expect(msg).toContain('Error: Select a model before sending a message');
    expect(msg).not.toContain('traceId');
  });

  it('跨块拼半行; 没有报错行就退回尾巴', () => {
    const r = createStderrReason();
    r.feed('progress 1\nErr');
    r.feed('or: boom\n');
    expect(r.reason('tail')).toBe('Error: boom');
    const q = createStderrReason();
    q.feed('just noise\n');
    expect(q.reason('x'.repeat(500) + 'END')).toHaveLength(400);
  });
});
