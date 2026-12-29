import { describe, it, expect } from 'vitest';
import { memberTextToken } from '../externalAgentRegistry.js';

const run = (evs: Array<Parameters<typeof memberTextToken>[0]>) => {
  const s = { inDelta: false };
  let out = '';
  for (const ev of evs) { const r = memberTextToken(ev, s); out += (r.before ?? '') + (r.token ?? ''); }
  return out;
};

describe('外部成员说的话拼进成员时间线', () => {
  it('流式片段原样拼, 不在片段之间插空行', () => {
    expect(run([{ text: '已在 [math', textDelta: true }, { text: '.js](file:///a/math.js#L1-', textDelta: true }, { text: 'L3) 中添加 `div(a,', textDelta: true }, { text: ' b)`', textDelta: true }]))
      .toBe('已在 [math.js](file:///a/math.js#L1-L3) 中添加 `div(a, b)`');
  });
  it('片段之后来了工具步骤: 先收尾空一行', () => {
    expect(run([{ text: '我先看看', textDelta: true }, { step: { phase: 'start' } }, { text: '改好了', textDelta: true }])).toBe('我先看看\n\n改好了');
  });
  it('整段话 (Codex) 一段一段; 最终复述不重复', () => {
    expect(run([{ text: '第一段 ' }, { text: '第二段' }, { text: '第二段', replacesText: true }])).toBe('第一段\n\n第二段\n\n');
  });
});
