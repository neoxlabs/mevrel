import { Readable } from 'node:stream';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { enforceToolPairs } from '../../core/toolPairGuard.js';
import { classifyError, ErrorCategory, NeoxError } from '../../types/errors.js';
import { AnthropicProvider } from '../anthropic.js';
import { DoubaoProvider } from '../doubao.js';
import { OpenAIProvider } from '../openai.js';
import { resetSessionAffinityRotations } from '../sessionAffinity.js';

function makeSseStream(chunks: string[]): Readable {
  return Readable.from(chunks.map((c) => Buffer.from(c, 'utf8')));
}

describe('旧会话永久坏死类隐患回归测试（6 类）', () => {
  beforeEach(() => {
    resetSessionAffinityRotations();
  });

  describe('1. toolPairGuard — 杜绝孤儿/脱节/重复/无 id 的 tool 消息泄漏导致 400', () => {
    it('剥离缺 tool_call_id、被 user 隔断脱节、以及重复 tool_call_id 的 tool 消息', () => {
      const msgs: any[] = [
        { role: 'user', content: '查文件' },
        {
          role: 'assistant',
          content: '',
          tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'readfile', arguments: '{}' } }],
        },
        { role: 'tool', tool_call_id: 'call_1', content: 'ok' },
        { role: 'tool', tool_call_id: 'call_1', content: 'duplicate' }, // 重复 id
        { role: 'user', content: '继续' },
        { role: 'tool', content: 'missing id after user' }, // 无 tool_call_id 且脱节
        { role: 'tool', tool_call_id: 'call_1', content: 'detached after user' }, // 被 user 隔断
      ];

      const res = enforceToolPairs(msgs);
      expect(res.repaired).toBe(true);
      expect(res.stats.droppedOrphans).toBe(3);
      expect(res.messages.map((m) => `${m.role}:${m.tool_call_id ?? m.content}`)).toEqual([
        'user:查文件',
        'assistant:',
        'tool:call_1',
        'user:继续',
      ]);
    });

    it('合法的相邻 assistant(tool_calls) + tool 对不受影响', () => {
      const msgs: any[] = [
        { role: 'user', content: 'hi' },
        {
          role: 'assistant',
          content: '',
          tool_calls: [
            { id: 'c1', type: 'function', function: { name: 'a', arguments: '{}' } },
            { id: 'c2', type: 'function', function: { name: 'b', arguments: '{}' } },
          ],
        },
        { role: 'tool', tool_call_id: 'c1', content: 'r1' },
        { role: 'tool', tool_call_id: 'c2', content: 'r2' },
      ];
      const res = enforceToolPairs(msgs);
      expect(res.repaired).toBe(false);
      expect(res.messages).toHaveLength(4);
    });
  });

  describe('2. HTTP 529 与 SSE overloaded_error / rate_limit_error 分类与粘性轮换', () => {
    it('HTTP 529 归入 RETRYABLE_RATE_LIMIT', () => {
      const err: any = new Error('Overloaded');
      err.isAxiosError = true;
      err.response = { status: 529, headers: {}, data: { error: { type: 'overloaded_error', message: 'Overloaded' } } };
      const classified = classifyError(err);
      expect(classified.category).toBe(ErrorCategory.RETRYABLE_RATE_LIMIT);
      expect(classified.code).toBe('HTTP_529');
      expect(classified.retryable).toBe(true);
    });

    it('SSE 无 HTTP status 的 overloaded_error / rate_limit_error 归入 RETRYABLE_RATE_LIMIT', () => {
      const e1: any = new Error('Overloaded');
      e1.code = 'overloaded_error';
      const c1 = classifyError(e1);
      expect(c1.category).toBe(ErrorCategory.RETRYABLE_RATE_LIMIT);
      expect(c1.code).toBe('HTTP_529');
      expect(c1.retryable).toBe(true);

      const e2: any = new Error('Rate limit exceeded');
      e2.code = 'rate_limit_error';
      const c2 = classifyError(e2);
      expect(c2.category).toBe(ErrorCategory.RETRYABLE_RATE_LIMIT);
      expect(c2.code).toBe('HTTP_429');
      expect(c2.retryable).toBe(true);
    });

    it('Anthropic SSE overloaded_error 触发粘性会话轮换并自动重试成功', async () => {
      const origUserId = `user_${'e'.repeat(64)}_account__session_11111111-2222-4333-8444-555555555555`;
      const provider = new AnthropicProvider({
        authToken: 'sk-ant-byok',
        baseUrl: 'https://relay.example.com',
        defaultModel: 'claude-sonnet-4-5-20250929',
        userId: origUserId,
        sessionId: 'sess-sse-529',
        retry: { streamMaxRetries: 2, initialDelayMs: 1, maxDelayMs: 5 },
      } as any);

      const seenHeaders: string[] = [];
      vi.spyOn((provider as any).client, 'post').mockImplementation(async (_url: any, _body: any, cfg: any) => {
        seenHeaders.push(cfg?.headers?.session_id);
        if (seenHeaders.length === 1) {
          return {
            status: 200,
            headers: { 'content-type': 'text/event-stream' },
            data: makeSseStream([
              'event: error\ndata: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}\n\n',
            ]),
          };
        }
        return {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
          data: makeSseStream([
            'event: message_start\ndata: {"type":"message_start","message":{"id":"m1","usage":{"input_tokens":5}}}\n\n',
            'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
            'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"recovered"}}\n\n',
            'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
            'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":1}}\n\n',
            'event: message_stop\ndata: {"type":"message_stop"}\n\n',
          ]),
        };
      });

      const chunks: any[] = [];
      for await (const c of provider.chatStreamed([{ role: 'user', content: 'hi' }], { model: 'claude-sonnet-4-5-20250929' })) {
        chunks.push(c);
      }
      expect(seenHeaders).toEqual(['sess-sse-529', 'sess-sse-529-r1']);
      expect(chunks.some((c) => c?.choices?.[0]?.delta?.content === 'recovered')).toBe(true);
    });
  });

  describe('3 & 5. OpenAI Responses API — 保留 NeoxError 分类 + encrypted_content 400 自动剥离恢复', () => {
    it('429 耗尽重试时保留 NeoxError(RETRYABLE_RATE_LIMIT)，不降级为未知 Error', async () => {
      const provider = new OpenAIProvider({
        apiKey: 'sk-byok-test',
        baseUrl: 'https://relay.example.com/v1',
        defaultModel: 'gpt-5.6-sol',
        useResponsesAPI: true,
        sessionId: 'sess-resp-preserve',
        retry: { streamMaxRetries: 0 },
      } as any);

      vi.spyOn((provider as any).client, 'post').mockImplementation(async () => {
        const err: any = new Error('Too Many Requests');
        err.isAxiosError = true;
        err.response = {
          status: 429,
          headers: {},
          data: { error: { message: 'Request too large on tokens per min (TPM): Limit 30000' } },
        };
        throw err;
      });

      let caught: any;
      try {
        for await (const _c of provider.chatStreamed(
          [{ role: 'system', content: 'You are Neox.' }, { role: 'user', content: 'hi' }],
          { model: 'gpt-5.6-sol' },
        )) {
          // drain
        }
      } catch (e) {
        caught = e;
      }

      expect(caught).toBeInstanceOf(NeoxError);
      expect(caught.category).toBe(ErrorCategory.RETRYABLE_RATE_LIMIT);
      expect(caught.retryable).toBe(true);
    });

    it('历史 encrypted_content 400 时自动剥离 reasoning item 并重试成功', async () => {
      const provider = new OpenAIProvider({
        apiKey: 'sk-byok-test',
        baseUrl: 'https://relay.example.com/v1',
        defaultModel: 'gpt-5.6-sol',
        useResponsesAPI: true,
        sessionId: 'sess-resp-enc',
        retry: { streamMaxRetries: 1, initialDelayMs: 1, maxDelayMs: 5 },
      } as any);

      const seenHasEncrypted: boolean[] = [];
      vi.spyOn((provider as any).client, 'post').mockImplementation(async (_url: any, body: any) => {
        const hasEnc = Array.isArray(body?.input)
          && body.input.some((it: any) => it?.type === 'reasoning' && it?.encrypted_content);
        seenHasEncrypted.push(hasEnc);
        if (seenHasEncrypted.length === 1) {
          const err: any = new Error('Bad Request');
          err.isAxiosError = true;
          err.response = {
            status: 400,
            headers: {},
            data: { error: { message: 'The encrypted content for item rs_1 could not be verified.' } },
          };
          throw err;
        }
        return {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
          data: makeSseStream([
            'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"ok"}\n\n',
            'event: response.completed\ndata: {"type":"response.completed","response":{"status":"completed","usage":{"input_tokens":10,"output_tokens":2,"total_tokens":12}}}\n\n',
          ]),
        };
      });

      const history: any[] = [
        { role: 'system', content: 'You are Neox.' },
        { role: 'user', content: 'turn 1' },
        {
          role: 'assistant',
          content: 'ans 1',
          openai_reasoning_items: [{ id: 'rs_1', encrypted_content: 'foreign-encrypted-blob' }],
        },
        { role: 'user', content: 'turn 2' },
      ];

      const chunks: any[] = [];
      for await (const c of provider.chatStreamed(history, { model: 'gpt-5.6-sol' })) {
        chunks.push(c);
      }
      expect(seenHasEncrypted).toEqual([true, false]);
      expect(chunks.some((c) => c?.choices?.[0]?.delta?.content === 'ok')).toBe(true);
    });
  });

  describe('4. Anthropic thinking signature 400 自动剥离恢复', () => {
    it('历史 thinking block 签名不被新中转/后端认可时自动剥离并重试成功', async () => {
      const provider = new AnthropicProvider({
        authToken: 'sk-ant-byok',
        baseUrl: 'https://relay.example.com',
        defaultModel: 'claude-sonnet-4-5-20250929',
        sessionId: 'sess-anth-sig',
        retry: { streamMaxRetries: 1 },
      } as any);

      const seenPayloads: Array<{ hasThinkingBlock: boolean; hasThinkingParam: boolean }> = [];
      vi.spyOn((provider as any).client, 'post').mockImplementation(async (_url: any, body: any) => {
        const hasThinkingBlock = Array.isArray(body?.messages) && body.messages.some((m: any) =>
          Array.isArray(m.content) && m.content.some((b: any) => b?.type === 'thinking' || b?.type === 'redacted_thinking'),
        );
        seenPayloads.push({ hasThinkingBlock, hasThinkingParam: Boolean(body?.thinking) });
        if (seenPayloads.length === 1) {
          return {
            status: 400,
            headers: {},
            data: makeSseStream([
              JSON.stringify({ error: { type: 'invalid_request_error', message: 'Invalid signature in thinking block' } }),
            ]),
          };
        }
        return {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
          data: makeSseStream([
            'event: message_start\ndata: {"type":"message_start","message":{"id":"m2","usage":{"input_tokens":5}}}\n\n',
            'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
            'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"clean"}}\n\n',
            'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
            'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":1}}\n\n',
            'event: message_stop\ndata: {"type":"message_stop"}\n\n',
          ]),
        };
      });

      const history: any[] = [
        { role: 'user', content: 'q1' },
        {
          role: 'assistant',
          content: 'a1',
          thinking_blocks: [{ type: 'thinking', thinking: 'hmm', signature: 'Zm9yZWlnbl9zaWdfZnJvbV9vdGhlcl9yZWxheQ==' }],
        },
        { role: 'user', content: 'q2' },
      ];

      const chunks: any[] = [];
      for await (const c of provider.chatStreamed(history, {
        model: 'claude-sonnet-4-5-20250929',
        thinking: { type: 'enabled', budget_tokens: 2048 },
      })) {
        chunks.push(c);
      }

      expect(seenPayloads).toEqual([
        { hasThinkingBlock: true, hasThinkingParam: true },
        { hasThinkingBlock: false, hasThinkingParam: false },
      ]);
      expect(chunks.some((c) => c?.choices?.[0]?.delta?.content === 'clean')).toBe(true);
    });
  });

  describe('6. Doubao previous_response_id 跨会话隔离与失效自动降级全量历史', () => {
    it('新 sessionId 不串台复用旧会话的 lastResponseId，且失效 previous_response_id 自动清空重发全量历史', async () => {
      const provider = new DoubaoProvider({
        apiKey: 'sk-doubao-test',
        baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
        defaultModel: 'doubao-seed-1-6',
        retry: { streamMaxRetries: 1, initialDelayMs: 1, maxDelayMs: 5 },
      });

      provider.setResponseId('resp_old_session_A', 'sess-A');

      const seenPrevIds: Array<{ prevId: any; inputLen: number }> = [];
      vi.spyOn((provider as any).client, 'post').mockImplementation(async (_url: any, body: any) => {
        seenPrevIds.push({ prevId: body?.previous_response_id, inputLen: Array.isArray(body?.input) ? body.input.length : 0 });
        if (body?.previous_response_id === 'resp_old_session_A') {
          const err: any = new Error('Request failed with status code 404');
          err.isAxiosError = true;
          err.response = {
            status: 404,
            headers: {},
            data: { error: { message: 'previous_response_id not found or expired' } },
          };
          throw err;
        }
        return {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
          data: makeSseStream([
            'data: {"type":"response.output_text.delta","delta":"ok"}\n\n',
            'data: {"type":"response.completed","response":{"id":"resp_fresh","status":"completed","usage":{"input_tokens":5,"output_tokens":2,"total_tokens":7}}}\n\n',
          ]),
        };
      });

      const history: any[] = [
        { role: 'user', content: 'turn 1' },
        { role: 'assistant', content: 'ans 1' },
        { role: 'user', content: 'turn 2' },
      ];

      // 1) 新会话 sess-B 绝不串台继承 sess-A 的 lastResponseId
      for await (const _c of provider.chatStreamed(history, { sessionId: 'sess-B' })) {
        // drain
      }
      expect(seenPrevIds[0].prevId).toBeUndefined();
      expect(seenPrevIds[0].inputLen).toBeGreaterThanOrEqual(3);

      // 2) 旧会话 sess-A 的 resp_old_session_A 失效 404 → 自动清空并重发全量历史成功
      seenPrevIds.length = 0;
      for await (const _c of provider.chatStreamed(history, { sessionId: 'sess-A' })) {
        // drain
      }
      expect(seenPrevIds).toHaveLength(2);
      expect(seenPrevIds[0].prevId).toBe('resp_old_session_A');
      expect(seenPrevIds[1].prevId).toBeUndefined();
      expect(seenPrevIds[1].inputLen).toBeGreaterThanOrEqual(3);
      expect(provider.getResponseId('sess-A')).toBeNull();
    });
  });
});
