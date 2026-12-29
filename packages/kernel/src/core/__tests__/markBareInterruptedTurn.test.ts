import { describe, expect, it } from 'vitest';
import { BARE_INTERRUPT_MARKER, markBareInterruptedTurn } from '../runnerErrorUtils.js';

const mem = (roles: string[]) => {
  const msgs: Array<{ role: string; content?: string }> = roles.map((role) => ({ role }));
  return { msgs, getMessagesForLLM: () => msgs, add: (m: { role: 'assistant'; content: string }) => { msgs.push(m); } };
};

describe('没输出就被停的一轮补助手标记 (12-03)', () => {
  it('最后一条是用户请求 → 补一条, 模型下一轮不再去答它', () => {
    const m = mem(['user', 'assistant', 'user']);
    expect(markBareInterruptedTurn(m)).toBe(true);
    expect(m.msgs.at(-1)).toEqual({ role: 'assistant', content: BARE_INTERRUPT_MARKER });
  });
  it('已存了部分回复 / 停在工具之后 → 不动', () => {
    const a = mem(['user', 'assistant']);
    expect(markBareInterruptedTurn(a)).toBe(false);
    const t = mem(['user', 'assistant', 'tool']);
    expect(markBareInterruptedTurn(t)).toBe(false);
    expect(t.msgs).toHaveLength(3);
  });
});
