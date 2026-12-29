import { describe, expect, it } from 'vitest';
import { popSessionTurns } from '../popSessionTurns';

const u = (t: string) => ({ type: 'message', data: { role: 'user', content: t } });
const a = (t: string) => ({ type: 'message', data: { role: 'assistant', content: t } });
const store = (items: unknown[]) => ({
  items: [...items],
  async popItem() { return this.items.pop() ?? null; },
  async addItems(xs: unknown[]) { this.items.push(...xs); },
});

describe('按轮撤销会话存储 (12-03)', () => {
  it('孤立的用户消息 (没输出就被停) 只撤它自己, 上一轮的回答不动', async () => {
    const s = store([u('q1'), a('a1'), u('被停的')]);
    expect(await popSessionTurns(s, 1)).toBe(1);
    expect(s.items).toEqual([u('q1'), a('a1')]);
  });
  it('带工具的一轮整轮撤干净', async () => {
    const s = store([u('q1'), a('a1'), u('q2'), { type: 'tool_call', data: {} }, { type: 'tool_result', data: {} }, a('a2')]);
    expect(await popSessionTurns(s, 1)).toBe(1);
    expect(s.items).toEqual([u('q1'), a('a1')]);
  });
  it('Anthropic 形状的工具结果不算一轮的开头', async () => {
    const toolRes = { type: 'message', data: { role: 'user', content: [{ type: 'tool_result', content: 'ok' }] } };
    const s = store([u('q1'), a('call'), toolRes, a('done')]);
    expect(await popSessionTurns(s, 1)).toBe(1);
    expect(s.items).toEqual([]);
  });
  it('没有用户消息就原样放回, 不留半截', async () => {
    const s = store([a('系统开场')]);
    expect(await popSessionTurns(s, 1)).toBe(0);
    expect(s.items).toEqual([a('系统开场')]);
  });
});
