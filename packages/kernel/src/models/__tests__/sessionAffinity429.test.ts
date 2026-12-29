import { Readable } from 'node:stream';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ErrorCategory } from '../../types/errors.js';
import { OpenAIProvider } from '../openai.js';
import { AnthropicProvider } from '../anthropic.js';
import { KimiProvider } from '../kimi.js';
import {
  computeRecoveryCompactTarget,
  effectiveAnthropicUserId,
  effectiveSessionAffinityId,
  extractTpmLimitFromMessage,
  isPromptOrTpmTooLongError,
  isTpmRateLimitError,
  resetSessionAffinityRotations,
  rotateSessionAffinity,
} from '../sessionAffinity.js';

function makeSseStream(chunks: string[]): Readable {
  return Readable.from(chunks.map((c) => Buffer.from(c, 'utf8')));
}

function make429Error(message = 'Too Many Requests'): any {
  const err: any = new Error(message);
  err.isAxiosError = true;
  err.response = {
    status: 429,
    headers: { 'retry-after': '0' },
    data: { error: { message, type: 'rate_limit_error' } },
  };
  return err;
}

describe('429 会话粘性轮换与 TPM 压缩恢复', () => {
  beforeEach(() => {
    resetSessionAffinityRotations();
  });

  it('正常请求 (epoch=0) 原样保持 sessionId 与 Anthropic user_id，零缓存回归', () => {
    const baseUserId = `user_${'a'.repeat(64)}_account__session_11111111-2222-4333-8444-555555555555`;
    expect(effectiveSessionAffinityId('sess-clean')).toBe('sess-clean');
    expect(effectiveAnthropicUserId(baseUserId, 'sess-clean')).toBe(baseUserId);
  });

  it('429 轮换后：同一 epoch 内稳定（重建新节点缓存），再次 429 继续递增', () => {
    const baseUserId = `user_${'b'.repeat(64)}_account__session_11111111-2222-4333-8444-555555555555`;

    rotateSessionAffinity('sess-sticky');
    const r1 = effectiveSessionAffinityId('sess-sticky');
    const u1a = effectiveAnthropicUserId(baseUserId, 'sess-sticky');
    const u1b = effectiveAnthropicUserId(baseUserId, 'sess-sticky');
    expect(r1).toBe('sess-sticky-r1');
    expect(u1a).toBe(u1b);
    expect(u1a).not.toBe(baseUserId);
    expect(u1a).toMatch(/^user_[0-9a-f]{64}_account__session_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(u1a.length).toBe(123);

    rotateSessionAffinity('sess-sticky');
    const u2 = effectiveAnthropicUserId(baseUserId, 'sess-sticky');
    expect(effectiveSessionAffinityId('sess-sticky')).toBe('sess-sticky-r2');
    expect(u2).not.toBe(u1a);
    expect(u2.length).toBe(123);
  });

  it('Anthropic 官方短格式 user_id 轮换后保持 <=64 字符且格式合法', () => {
    const shortId = `user_${'c'.repeat(32)}_session_deadbeef`;
    rotateSessionAffinity('sess-official');
    const rotated = effectiveAnthropicUserId(shortId, 'sess-official');
    expect(rotated).not.toBe(shortId);
    expect(rotated).toMatch(/^user_[0-9a-f]{32}_session_[0-9a-f]{8}$/);
    expect(rotated.length).toBeLessThanOrEqual(64);
  });

  it('OpenAI Chat Completions 遇 429 重试时立刻轮换 session_id / conversation_id / prompt_cache_key / user', async () => {
    const provider = new OpenAIProvider({
      apiKey: 'sk-byok-test',
      baseUrl: 'https://relay.example.com/v1',
      defaultModel: 'gpt-5.6-sol',
      sessionId: 'sess-openai-429',
      retry: { streamMaxRetries: 2, initialDelayMs: 1, maxDelayMs: 5 },
    } as any);

    const seen: Array<{ headers: any; promptCacheKey: any; user: any }> = [];
    const postSpy = vi.spyOn((provider as any).client, 'post').mockImplementation(async (_url: any, body: any, cfg: any) => {
      seen.push({
        headers: { ...(cfg?.headers ?? {}) },
        promptCacheKey: body?.prompt_cache_key,
        user: body?.user,
      });
      if (seen.length === 1) {
        const err = make429Error('Upstream account rate limited');
        err.response.headers['retry-after'] = '0.001';
        throw err;
      }
      return {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
        data: makeSseStream([
          'data: {"choices":[{"delta":{"content":"ok"},"finish_reason":null}]}\n\n',
          'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n',
          'data: [DONE]\n\n',
        ]),
      };
    });

    const events: any[] = [];
    for await (const chunk of provider.chatStreamed([{ role: 'user', content: 'hi' }], { model: 'gpt-5.6-sol' })) {
      events.push(chunk);
    }

    expect(postSpy).toHaveBeenCalledTimes(2);
    expect(seen[0]).toEqual({
      headers: expect.objectContaining({ session_id: 'sess-openai-429', conversation_id: 'sess-openai-429' }),
      promptCacheKey: 'sess-openai-429',
      user: 'sess-openai-429',
    });
    expect(seen[1]).toEqual({
      headers: expect.objectContaining({ session_id: 'sess-openai-429-r1', conversation_id: 'sess-openai-429-r1' }),
      promptCacheKey: 'sess-openai-429-r1',
      user: 'sess-openai-429-r1',
    });
    expect(events.some((e) => e.type === 'stream_retry' && e.isRateLimit === true)).toBe(true);

    // 同一旧会话重建新 provider 实例时，延续已轮换的 -r1，不会再掉回被限流的旧粘性节点
    const rebuilt = new OpenAIProvider({
      apiKey: 'sk-byok-test',
      baseUrl: 'https://relay.example.com/v1',
      defaultModel: 'gpt-5.6-sol',
      sessionId: 'sess-openai-429',
    } as any);
    const rebuiltHeaders = (rebuilt as any).client.defaults.headers;
    expect(rebuiltHeaders.session_id).toBe('sess-openai-429-r1');
    expect(rebuiltHeaders.conversation_id).toBe('sess-openai-429-r1');
  });

  it('Anthropic 代理流式遇 429 重试时立刻轮换 headers.session_id 与 payload.metadata.user_id', async () => {
    const origUserId = `user_${'d'.repeat(64)}_account__session_aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee`;
    const provider = new AnthropicProvider({
      authToken: 'sk-ant-byok',
      baseUrl: 'https://relay.example.com',
      defaultModel: 'claude-sonnet-4-5-20250929',
      userId: origUserId,
      retry: { streamMaxRetries: 2, initialDelayMs: 1, maxDelayMs: 5 },
      sessionId: 'sess-anth-429',
    } as any);

    const seen: Array<{ sessionHeader: any; metadataUserId: any }> = [];
    const postSpy = vi.spyOn((provider as any).client, 'post').mockImplementation(async (_url: any, body: any, cfg: any) => {
      seen.push({
        sessionHeader: cfg?.headers?.session_id,
        metadataUserId: body?.metadata?.user_id,
      });
      if (seen.length === 1) {
        return {
          status: 429,
          headers: { 'retry-after': '0.001' },
          data: makeSseStream([JSON.stringify({ error: { type: 'rate_limit_error', message: 'rate limited' } })]),
        };
      }
      return {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
        data: makeSseStream([
          'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_1","usage":{"input_tokens":10}}}\n\n',
          'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
          'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"hi"}}\n\n',
          'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
          'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":2}}\n\n',
          'event: message_stop\ndata: {"type":"message_stop"}\n\n',
        ]),
      };
    });

    const chunks: any[] = [];
    for await (const chunk of provider.chatStreamed([{ role: 'user', content: 'hello' }], { model: 'claude-sonnet-4-5-20250929' })) {
      chunks.push(chunk);
    }

    expect(postSpy).toHaveBeenCalledTimes(2);
    expect(seen[0].sessionHeader).toBe('sess-anth-429');
    expect(seen[0].metadataUserId).toBe(origUserId);
    expect(seen[1].sessionHeader).toBe('sess-anth-429-r1');
    expect(seen[1].metadataUserId).not.toBe(origUserId);
    expect(seen[1].metadataUserId).toMatch(/^user_d{64}_account__session_[0-9a-f-]+$/);
    expect(chunks.some((c) => c?.choices?.[0]?.delta?.content === 'hi')).toBe(true);
  });

  it('Kimi 遇 429 重试时立刻轮换 payload.user 与 payload.prompt_cache_key', async () => {
    const provider = new KimiProvider({
      apiKey: 'sk-kimi-byok',
      baseUrl: 'https://api.moonshot.cn/v1',
      defaultModel: 'kimi-k2.5',
      sessionId: 'sess-kimi-429',
      retry: { streamMaxRetries: 2, initialDelayMs: 1, maxDelayMs: 5 },
    });

    const seen: Array<{ user: any; promptCacheKey: any }> = [];
    const axiosClient = (provider as any).client.client;
    vi.spyOn(axiosClient, 'post').mockImplementation(async (_url: any, body: any) => {
      seen.push({ user: body?.user, promptCacheKey: body?.prompt_cache_key });
      if (seen.length === 1) {
        const err = make429Error('rate limited');
        err.response.headers['retry-after'] = '0.001';
        throw err;
      }
      return {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
        data: makeSseStream([
          'data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n',
          'data: [DONE]\n\n',
        ]),
      };
    });

    for await (const _chunk of provider.chatStreamed([{ role: 'user', content: 'hi' }], {})) {
      // drain
    }

    expect(seen).toEqual([
      { user: 'sess-kimi-429', promptCacheKey: 'sess-kimi-429' },
      { user: 'sess-kimi-429-r1', promptCacheKey: 'sess-kimi-429-r1' },
    ]);
  });

  it('OpenAI Responses API 遇 429 重试时立刻轮换 session_id / conversation_id / prompt_cache_key', async () => {
    const provider = new OpenAIProvider({
      apiKey: 'sk-byok-test',
      baseUrl: 'https://relay.example.com/v1',
      defaultModel: 'gpt-5.6-sol',
      useResponsesAPI: true,
      sessionId: 'sess-resp-429',
      retry: { streamMaxRetries: 2, initialDelayMs: 1, maxDelayMs: 5 },
    } as any);

    const seen: Array<{ sessionId: any; conversationId: any; promptCacheKey: any }> = [];
    vi.spyOn((provider as any).client, 'post').mockImplementation(async (_url: any, body: any, cfg: any) => {
      seen.push({
        sessionId: cfg?.headers?.session_id,
        conversationId: cfg?.headers?.conversation_id,
        promptCacheKey: body?.prompt_cache_key,
      });
      if (seen.length === 1) {
        const err = make429Error('rate limited');
        err.response.headers['retry-after'] = '0.001';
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

    for await (const _chunk of provider.chatStreamed(
      [{ role: 'system', content: 'You are Neox.' }, { role: 'user', content: 'hi' }],
      { model: 'gpt-5.6-sol' },
    )) {
      // drain
    }

    expect(seen).toEqual([
      { sessionId: 'sess-resp-429', conversationId: 'sess-resp-429', promptCacheKey: 'sess-resp-429' },
      { sessionId: 'sess-resp-429-r1', conversationId: 'sess-resp-429-r1', promptCacheKey: 'sess-resp-429-r1' },
    ]);
  });

  it('TPM 429 识别与压缩目标计算：只对明确超 TPM 的 429 压缩，不误伤普通 RPM 429', () => {
    const openaiTpm = {
      category: ErrorCategory.RETRYABLE_RATE_LIMIT,
      code: 'HTTP_429',
      message: 'Request too large for gpt-4o in organization org-xxx on tokens per min (TPM): Limit 30000, Requested 45210.',
    };
    const anthropicItpm = {
      category: ErrorCategory.RETRYABLE_RATE_LIMIT,
      code: 'HTTP_429',
      message: "This request would exceed your organization's rate limit of 30,000 input tokens per minute.",
    };
    const plainRpm = {
      category: ErrorCategory.RETRYABLE_RATE_LIMIT,
      code: 'HTTP_429',
      message: 'Rate limit reached for requests per min (RPM): Limit 60.',
    };
    const generic429 = {
      category: ErrorCategory.RETRYABLE_RATE_LIMIT,
      code: 'HTTP_429',
      message: 'Too Many Requests',
    };

    expect(isTpmRateLimitError(openaiTpm)).toBe(true);
    expect(isPromptOrTpmTooLongError(openaiTpm)).toBe(true);
    expect(extractTpmLimitFromMessage(openaiTpm.message)).toBe(30000);
    expect(computeRecoveryCompactTarget({
      classifiedError: openaiTpm,
      maxInputTokens: 200_000,
      currentTokensEstimate: 60_000,
      recoveryAttempt: 1,
    })).toBe(18_000);

    expect(isTpmRateLimitError(anthropicItpm)).toBe(true);
    expect(extractTpmLimitFromMessage(anthropicItpm.message)).toBe(30000);
    expect(computeRecoveryCompactTarget({
      classifiedError: anthropicItpm,
      maxInputTokens: 200_000,
      currentTokensEstimate: 55_000,
      recoveryAttempt: 1,
    })).toBe(18_000);

    // 明确 TPM 报错但未给具体数字时，按当前上下文折半收缩，而非按 200K 窗口算 110K
    const unnumberedTpm = {
      category: ErrorCategory.RETRYABLE_RATE_LIMIT,
      code: 'HTTP_429',
      message: 'Token rate limit exceeded (TPM limit reached)',
    };
    expect(isTpmRateLimitError(unnumberedTpm)).toBe(true);
    expect(computeRecoveryCompactTarget({
      classifiedError: unnumberedTpm,
      maxInputTokens: 200_000,
      currentTokensEstimate: 60_000,
      recoveryAttempt: 1,
    })).toBe(30_000);

    // 普通 RPM / 并发 429 不触发压缩
    expect(isTpmRateLimitError(plainRpm)).toBe(false);
    expect(isPromptOrTpmTooLongError(plainRpm)).toBe(false);
    expect(isTpmRateLimitError(generic429)).toBe(false);
    expect(isPromptOrTpmTooLongError(generic429)).toBe(false);
  });
});
