/**
 * ACP 客户端 (V-02): 支持 Agent Client Protocol 的编码 Agent 不写专门代码也能接。
 *
 *   一次派活 = 一个子进程 + 一个会话 + 一轮 prompt:
 *     initialize (协议 v1, 声明能读写文件、不给终端) → session/new { cwd: 副本, mcpServers: [] }
 *     → session/prompt { 任务书 } → 它推 session/update … → 回 { stopReason } → onTurnEnd (runner 关 stdin、收尾)
 *   它反过来问我们的: session/request_permission (按 policy.ts 答)、fs/read_text_file / fs/write_text_file (只在副本里),
 *   别的一律「没有这个方法」。点停 = session/cancel; 权限请求都是当场答的, 之后再来的答 cancelled (协议要求)。
 *
 *   起进程、超时、杀进程树、账本、结果格式都还是 runner 那套 —— 这里只管 stdio 上的这段对话。
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Writable } from 'node:stream';
import { isFatalAgentError, type ParsedEvent } from '../streamParsers.js';
import { createAcpEventParser } from './events.js';
import { decidePermission, resolveInside } from './policy.js';

export const ACP_PROTOCOL_VERSION = 1;
/** 替它读的文件上限: 再大是二进制或日志, 读进 JSON 一行能把双方都拖死 */
const MAX_READ_BYTES = 8 * 1024 * 1024;

export type AcpSession = {
  /** 喂 stdout 的一行: 答它的请求, 返回给 runner 的事件 */
  feed(line: string): ParsedEvent[];
  /** 点停 / 超时: 发 session/cancel。返回 true = 会话已经开起来、取消发出去了 (值得等它回 cancelled) */
  cancel(): boolean;
  /** 关 stdin (多数 ACP Agent 读到 EOF 自己退) */
  close(): void;
};

type Pending = { method: string };

export function startAcpSession(stdin: Writable | null | undefined, opts: {
  cwd: string;
  prompt: string;
  /** 这一轮结束了 (正常答完 / 握手失败 / 取消后回了) —— runner 关 stdin、到点还不退就停 */
  onTurnEnd: () => void;
  clientVersion?: string;
}): AcpSession {
  const events = createAcpEventParser();
  const pending = new Map<number, Pending>();
  let nextId = 0;
  let sessionId: string | null = null;
  let cancelled = false;
  let ended = false;

  stdin?.on?.('error', () => { /* 它先退了: 写不进去不算我们的错, 退出码 / stderr 会说明 */ });
  const send = (msg: Record<string, unknown>) => {
    if (!stdin || stdin.destroyed || (stdin as { writableEnded?: boolean }).writableEnded) return;
    try { stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...msg })}\n`); } catch { /* 同上 */ }
  };
  const request = (method: string, params: unknown) => {
    const id = nextId++;
    pending.set(id, { method });
    send({ id, method, params });
  };
  const reply = (id: unknown, result: unknown) => send({ id, result });
  const replyError = (id: unknown, code: number, message: string) => send({ id, error: { code, message } });
  const endTurn = () => {
    if (ended) return;
    ended = true;
    try { opts.onTurnEnd(); } catch { /* runner 那边的事 */ }
  };

  const failed = (method: string, err: any): ParsedEvent[] => {
    const msg = String(err?.message ?? 'error');
    const step = method === 'initialize' ? '握手' : method === 'session/new' ? '开会话' : '';
    /* -32000 = 协议里的 auth_required */
    const text = err?.code === -32000 || /auth/i.test(msg)
      ? `它要先登录 (${msg})，在终端里登录一次再派`
      : `${step ? `ACP ${step}失败: ` : ''}${msg}`;
    endTurn();
    return [{ line: `✗ ${text}`, error: text, fatal: method !== 'session/prompt' || isFatalAgentError(msg) }];
  };

  const onResponse = (msg: any): ParsedEvent[] => {
    const p = pending.get(msg.id);
    if (!p) return [];
    pending.delete(msg.id);
    if (msg.error) return failed(p.method, msg.error);
    const r = msg.result ?? {};
    switch (p.method) {
      case 'initialize':
        if (cancelled) { endTurn(); return []; }
        request('session/new', { cwd: opts.cwd, mcpServers: [] });
        return [];
      case 'session/new':
        if (typeof r.sessionId !== 'string' || !r.sessionId) return failed('session/new', { message: '没给 sessionId' });
        sessionId = r.sessionId;
        if (cancelled) { endTurn(); return []; }
        request('session/prompt', { sessionId, prompt: [{ type: 'text', text: opts.prompt }] });
        return [];
      case 'session/prompt': {
        const out = events.feed(JSON.stringify(msg));
        endTurn();
        return out;
      }
      default:
        return [];
    }
  };

  const readText = (params: any): { content: string } => {
    const file = resolveInside(opts.cwd, params?.path);
    if (!file) throw Object.assign(new Error('只能读隔离副本里的文件'), { code: -32602 });
    if (fs.statSync(file).size > MAX_READ_BYTES) throw new Error('文件太大');
    let content = fs.readFileSync(file, 'utf8');
    const line = Number(params?.line);
    const limit = Number(params?.limit);
    if ((Number.isFinite(line) && line > 0) || (Number.isFinite(limit) && limit > 0)) {
      const lines = content.split('\n');
      const start = Number.isFinite(line) && line > 0 ? line - 1 : 0;
      content = lines.slice(start, Number.isFinite(limit) && limit > 0 ? start + limit : undefined).join('\n');
    }
    return { content };
  };

  const writeText = (params: any): Record<string, never> => {
    const file = resolveInside(opts.cwd, params?.path);
    if (!file) throw Object.assign(new Error('只能写隔离副本里的文件'), { code: -32602 });
    if (typeof params?.content !== 'string') throw Object.assign(new Error('content 要是字符串'), { code: -32602 });
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, params.content, 'utf8');
    return {};
  };

  const onRequest = (msg: any): ParsedEvent[] => {
    const { id, method, params } = msg;
    try {
      switch (method) {
        case 'session/request_permission': {
          /* 点停之后再来的请求答 cancelled (协议: 取消后所有权限请求都要这么答) */
          const ans = decidePermission(opts.cwd, params, { cancelled });
          reply(id, { outcome: ans.outcome });
          if (ans.outside) {
            const title = typeof params?.toolCall?.title === 'string' ? params.toolCall.title : '';
            return [{ line: `✗ 拒绝 ${title || '改动'}: ${ans.outside} 在隔离副本外` }];
          }
          return [];
        }
        case 'fs/read_text_file':
          reply(id, readText(params));
          return [];
        case 'fs/write_text_file':
          reply(id, writeText(params));
          return [];
        default:
          replyError(id, -32601, `Method not found: ${String(method)}`);
          return [];
      }
    } catch (err: any) {
      replyError(id, typeof err?.code === 'number' ? err.code : -32603, String(err?.message ?? err));
      return [];
    }
  };

  request('initialize', {
    protocolVersion: ACP_PROTOCOL_VERSION,
    clientCapabilities: { fs: { readTextFile: true, writeTextFile: true }, terminal: false },
    clientInfo: { name: 'neox', version: opts.clientVersion ?? '0' },
  });

  return {
    feed(line) {
      const t = line.trim();
      if (!t.startsWith('{')) return [];
      let msg: any;
      try { msg = JSON.parse(t); } catch { return []; }
      if (!msg || typeof msg !== 'object') return [];
      const isRequest = typeof msg.method === 'string' && msg.id !== undefined && msg.id !== null;
      if (isRequest) return onRequest(msg);
      if (typeof msg.method === 'string') return events.feed(t);
      if (msg.id !== undefined) return onResponse(msg);
      return [];
    },
    cancel() {
      if (cancelled || ended) return false;
      cancelled = true;
      if (!sessionId) return false;
      send({ method: 'session/cancel', params: { sessionId } });
      return true;
    },
    close() {
      try { stdin?.end(); } catch { /* 已经关了 */ }
    },
  };
}
