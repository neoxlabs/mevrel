/**
 * Neox 跑 FrontierHarness 时的用量记账中转 (在题目容器里, 用 neox 自带的 Bun 跑: BUN_BE_BUN=1 neox neox_relay.mjs)。
 *
 *   为什么要它: 榜单的成本 = 每次模型调用的 输入 / 缓存命中 / 输出 token 按冻结价表算。Neox 自己的日志只有总数,
 *   拆不出缓存命中; 官方对不报用量的框架也是这么做的 (kimi-relay.jsonl)。中转只转发 + 记账, 不改请求内容 ——
 *   唯一的改动是流式请求补 stream_options.include_usage, 否则流式响应里根本没有 usage。
 *
 *   环境变量:
 *     RELAY_PORT      本地端口 (默认 18787)
 *     RELAY_UPSTREAM  上游 OpenAI 兼容地址, 到 /v1 为止 (如 https://a6api.vip/v1)
 *     RELAY_LOG       记账文件 (默认 /logs/agent/neox-relay.jsonl)
 *
 *   每次调用一行: { ts, request_id, model, status, stream, ms, usage: { input_tokens, input_tokens_details: { cached_tokens }, output_tokens } }
 *   字段名照官方 kimi-relay.jsonl, 官方的 recover-relay-observed-usage.py 能直接读。
 */
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const PORT = Number(process.env.RELAY_PORT || 18787);
const UPSTREAM = String(process.env.RELAY_UPSTREAM || '').replace(/\/+$/, '');
const LOG = process.env.RELAY_LOG || '/logs/agent/neox-relay.jsonl';
/* 排查用: 设了就把每次 chat/completions 的请求体和原始响应 (SSE 原文) 存成文件, 正式跑分不开 */
const DUMP = process.env.RELAY_DUMP_DIR || '';
/* 给 chat/completions 请求体合并的固定字段 (JSON)。OpenRouter 要钉死托管商时用:
 *   {"provider":{"order":["fireworks"],"allow_fallbacks":false}}
 * Neox 自己不发这个字段; 不钉的话 OpenRouter 会挑便宜的 fp4 量化托管, 跟榜单不是同一个模型。 */
let EXTRA = null;
try { EXTRA = process.env.RELAY_EXTRA_BODY ? JSON.parse(process.env.RELAY_EXTRA_BODY) : null; } catch { console.error('RELAY_EXTRA_BODY is not JSON, ignored'); }
if (DUMP) { try { mkdirSync(DUMP, { recursive: true }); } catch { /* 已在 */ } }
if (!UPSTREAM) { console.error('RELAY_UPSTREAM is required'); process.exit(2); }
try { mkdirSync(dirname(LOG), { recursive: true }); } catch { /* 目录已在 */ }

let seq = 0;
const record = (row) => { try { appendFileSync(LOG, JSON.stringify(row) + '\n'); } catch { /* 记账失败不影响转发 */ } };

/** OpenAI 兼容 usage → 官方 relay 字段 (input 含缓存命中) */
function normUsage(u) {
  if (!u || typeof u !== 'object') return null;
  const input = Number(u.prompt_tokens ?? u.input_tokens ?? 0);
  /* DeepSeek 官方把命中放在 prompt_cache_hit_tokens (不在 prompt_tokens_details 里) */
  const cached = Number(u.prompt_tokens_details?.cached_tokens ?? u.input_tokens_details?.cached_tokens ?? u.prompt_cache_hit_tokens ?? u.cached_tokens ?? 0);
  const output = Number(u.completion_tokens ?? u.output_tokens ?? 0);
  return { input_tokens: input, input_tokens_details: { cached_tokens: cached }, output_tokens: output };
}

Bun.serve({
  port: PORT,
  hostname: '127.0.0.1',
  idleTimeout: 0,
  async fetch(req) {
    const url = new URL(req.url);
    const path = url.pathname.replace(/^\/v1/, '');
    const target = `${UPSTREAM}${path}${url.search}`;
    const id = `r${Date.now().toString(36)}-${++seq}`;
    const started = Date.now();
    const headers = new Headers(req.headers);
    headers.delete('host');
    headers.delete('content-length');
    let body = req.method === 'GET' || req.method === 'HEAD' ? undefined : await req.text();
    let stream = false;
    let model;
    if (body && path.endsWith('/chat/completions')) {
      try {
        const j = JSON.parse(body);
        model = j.model;
        stream = j.stream === true;
        if (stream) j.stream_options = { ...(j.stream_options || {}), include_usage: true };
        if (EXTRA) Object.assign(j, EXTRA);
        body = JSON.stringify(j);
      } catch { /* 非 JSON 原样转 */ }
    }
    let upstream;
    try {
      upstream = await fetch(target, { method: req.method, headers, body });
    } catch (e) {
      record({ ts: new Date().toISOString(), request_id: id, model, status: 0, stream, ms: Date.now() - started, error: String(e?.message || e) });
      return new Response(JSON.stringify({ error: { message: `relay: upstream unreachable: ${e?.message || e}` } }), { status: 502, headers: { 'content-type': 'application/json' } });
    }
    const outHeaders = new Headers(upstream.headers);
    outHeaders.delete('content-encoding');
    outHeaders.delete('content-length');
    if (!path.endsWith('/chat/completions')) return new Response(upstream.body, { status: upstream.status, headers: outHeaders });

    if (!stream || !upstream.body) {
      const text = await upstream.text();
      let usage = null;
      try { usage = normUsage(JSON.parse(text).usage); } catch { /* 错误体 */ }
      record({ ts: new Date().toISOString(), request_id: id, model, status: upstream.status, stream: false, ms: Date.now() - started, usage, ...(upstream.ok ? {} : { error: text.slice(0, 300) }) });
      return new Response(text, { status: upstream.status, headers: outHeaders });
    }

    /* 流式: 边转发边从 SSE 里捡最后一个带 usage 的块 */
    let usage = null;
    let buf = '';
    let raw = '';
    let logged = false;
    const dec = new TextDecoder();
    const finish = (note) => {
      if (logged) return;
      logged = true;
      record({ ts: new Date().toISOString(), request_id: id, model, status: upstream.status, stream: true, ms: Date.now() - started, usage, ...(note ? { note } : {}) });
      if (DUMP) { try { appendFileSync(`${DUMP}/${id}.req.json`, body || ''); appendFileSync(`${DUMP}/${id}.sse.txt`, raw); } catch { /* 排查用, 失败不管 */ } }
    };
    const tee = new TransformStream({
      transform(chunk, ctl) {
        ctl.enqueue(chunk);
        const text = dec.decode(chunk, { stream: true });
        if (DUMP) raw += text;
        buf += text;
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i).trim();
          buf = buf.slice(i + 1);
          if (!line.startsWith('data:')) continue;
          const data = line.slice(5).trim();
          if (!data || data === '[DONE]') continue;
          try { const j = JSON.parse(data); if (j.usage) usage = normUsage(j.usage); } catch { /* 半行 */ }
        }
      },
      flush() { finish(); },
    });
    req.signal?.addEventListener?.('abort', () => finish('client_aborted'));
    return new Response(upstream.body.pipeThrough(tee), { status: upstream.status, headers: outHeaders });
  },
});
console.error(`neox relay on 127.0.0.1:${PORT} -> ${UPSTREAM}, log ${LOG}`);
