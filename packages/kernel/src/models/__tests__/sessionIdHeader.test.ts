import { describe, expect, it } from 'vitest';
import { OpenAIProvider } from '../openai.js';

const headersOf = (p: OpenAIProvider): Record<string, string> =>
  ((p as unknown as { client: { defaults: { headers: Record<string, string> } } }).client.defaults.headers);

describe('OpenAI 兼容客户端的会话头', () => {
  it('显式传入的 sessionId 原样进 header', () => {
    const p = new OpenAIProvider({ apiKey: 'k', baseUrl: 'https://x/v1', defaultModel: 'm', sessionId: 'sess-abc' } as never);
    const h = headersOf(p);
    expect(h.session_id).toBe('sess-abc');
    /* 两个名字都发 —— conversation_id 是 Codex 系网关认的那个叫法 */
    expect(h.conversation_id).toBe('sess-abc');
  });

  it('没传也要有值 —— 空字符串会被上游当成"没带", 照样 400', () => {
    const p = new OpenAIProvider({ apiKey: 'k', baseUrl: 'https://x/v1', defaultModel: 'm' } as never);
    const h = headersOf(p);
    expect(h.session_id).toBeTruthy();
    expect(h.session_id.length).toBeGreaterThan(8);
    expect(h.session_id).toBe(h.conversation_id);
  });

  it('不同实例的兜底 id 不同 —— 撞在一起会让上游把两个会话当成一个', () => {
    const a = new OpenAIProvider({ apiKey: 'k', baseUrl: 'https://x/v1', defaultModel: 'm' } as never);
    const b = new OpenAIProvider({ apiKey: 'k', baseUrl: 'https://x/v1', defaultModel: 'm' } as never);
    expect(headersOf(a).session_id).not.toBe(headersOf(b).session_id);
  });
});
