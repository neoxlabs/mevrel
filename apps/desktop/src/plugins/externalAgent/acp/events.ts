/**
 * ACP (Agent Client Protocol) 输出 → runner 认的 ParsedEvent (V-02)
 *
 *   ACP 是 JSON-RPC 2.0, stdio 上一行一帧。这里只「看」不「答」: session/update 通知和 session/prompt 的回包
 *   翻成文本 / 工具步骤 / 用量 / 完成; 回请求 (权限、读写文件) 是 session.ts 的事。
 *   分成两半是因为账本 (usageMeter) 也要按原始行算首字时间和用量, 它只需要这一半。
 *
 *   字段以协议 v1 的 schema 为准。session/update 的 update.sessionUpdate 是
 *   agent_message_chunk / agent_thought_chunk / tool_call / tool_call_update / plan / usage_update …;
 *   prompt 回包 { stopReason: end_turn | max_tokens | max_turn_requests | refusal | cancelled, usage? }。
 */

import type { ParsedEvent, StreamParser } from '../streamParsers.js';

/** ToolKind → 我们自己的工具名 (成员卡片 / 账本按这套认写文件、跑命令) */
const KIND_TO_TOOL: Record<string, string> = {
  read: 'readfile', edit: 'edit', delete: 'delete_file', move: 'move_file',
  search: 'search', execute: 'execute_shell', fetch: 'web_fetch', think: 'think',
};

const STOP_ERROR: Record<string, string> = {
  cancelled: '已停止',
  refusal: '它拒绝了这个任务',
  max_tokens: '输出到了它的 token 上限, 没做完',
  max_turn_requests: '到了它的单轮请求上限, 没做完',
};

type ToolState = { name: string; title: string; kind?: string; args?: Record<string, unknown>; targetPath?: string };

function textOfBlock(block: unknown): string {
  if (!block || typeof block !== 'object') return '';
  const b = block as Record<string, any>;
  if (b.type === 'text' && typeof b.text === 'string') return b.text;
  if (b.type === 'resource' && typeof b.resource?.text === 'string') return b.resource.text;
  return '';
}

/** tool_call(_update).content 里的文字 (content 块) 和 diff 的新内容 */
function textOfToolContent(content: unknown): string {
  if (!Array.isArray(content)) return '';
  return content.map((c: any) => {
    if (c?.type === 'content') return textOfBlock(c.content);
    if (c?.type === 'diff' && typeof c.path === 'string') return `${c.path}\n${String(c.newText ?? '')}`;
    return '';
  }).filter(Boolean).join('\n');
}

function firstPath(u: any): string | undefined {
  const loc = Array.isArray(u?.locations) ? u.locations.find((l: any) => typeof l?.path === 'string') : undefined;
  if (loc) return loc.path;
  const diff = Array.isArray(u?.content) ? u.content.find((c: any) => c?.type === 'diff' && typeof c.path === 'string') : undefined;
  if (diff) return diff.path;
  const raw = u?.rawInput;
  if (raw && typeof raw === 'object') {
    for (const k of ['path', 'file_path', 'filePath', 'abs_path', 'absolute_path']) if (typeof raw[k] === 'string') return raw[k];
  }
  return undefined;
}

function toolName(u: any, prev?: ToolState): string {
  const kind = typeof u?.kind === 'string' ? u.kind : undefined;
  if (kind === 'edit' && Array.isArray(u?.content) && u.content.some((c: any) => c?.type === 'diff' && (c.oldText === null || c.oldText === undefined))) return 'write_file';
  if (kind && KIND_TO_TOOL[kind]) return KIND_TO_TOOL[kind];
  if (prev) return prev.name;
  return typeof u?.name === 'string' && u.name ? u.name : 'tool';
}

function num(v: unknown): number { return typeof v === 'number' && Number.isFinite(v) ? v : 0; }

/**
 * 被动解析器: 一行 JSON-RPC 进来, 0..n 个事件出去。认不出的 (自己发出去的请求的回包、别的通知) 一律丢掉。
 * 正文是一小块一小块来的: text 原样累加, 界面上按整行出 (遇到换行 / 工具 / 结束才冲一次)。
 */
export function createAcpEventParser(): StreamParser {
  const tools = new Map<string, ToolState>();
  let pending = '';
  let planShown = '';

  const flush = (all: boolean): ParsedEvent[] => {
    const out: ParsedEvent[] = [];
    let idx: number;
    while ((idx = pending.indexOf('\n')) >= 0) {
      const ln = pending.slice(0, idx).trimEnd();
      pending = pending.slice(idx + 1);
      if (ln.trim()) out.push({ line: ln });
    }
    if (all && pending.trim()) out.push({ line: pending.trim() });
    if (all) pending = '';
    return out;
  };

  const onUpdate = (u: any): ParsedEvent[] => {
    switch (u?.sessionUpdate) {
      case 'agent_message_chunk': {
        const t = textOfBlock(u.content);
        if (!t) return [];
        pending += t;
        return [{ line: '', text: t, textDelta: true }, ...flush(false)];
      }
      case 'tool_call': {
        const id = String(u.toolCallId ?? '');
        const title = typeof u.title === 'string' && u.title ? u.title : toolName(u);
        const st: ToolState = {
          name: toolName(u), title, kind: typeof u.kind === 'string' ? u.kind : undefined,
          args: u.rawInput && typeof u.rawInput === 'object' && !Array.isArray(u.rawInput) ? u.rawInput : undefined,
          targetPath: firstPath(u),
        };
        tools.set(id, st);
        const out = flush(true);
        out.push({ line: `· ${title}`, toolName: st.name, step: { phase: 'start', id, name: st.name, args: st.args, targetPath: st.targetPath } });
        if (u.status === 'completed' || u.status === 'failed') out.push(...endTool(id, u));
        return out;
      }
      case 'tool_call_update': {
        const id = String(u.toolCallId ?? '');
        let st = tools.get(id);
        const out: ParsedEvent[] = [];
        if (!st) {
          /* 没先发 tool_call 就直接更新 (协议允许): 当场补一个开始 */
          st = { name: toolName(u), title: typeof u.title === 'string' && u.title ? u.title : toolName(u) };
          tools.set(id, st);
          out.push(...flush(true), { line: `· ${st.title}`, toolName: st.name, step: { phase: 'start', id, name: st.name } });
        }
        if (typeof u.title === 'string' && u.title) st.title = u.title;
        /* 更新里常常只带 content 不带 kind: 用开始时的 kind 判 (edit + 没有旧内容的 diff = 新建文件) */
        if (typeof u.kind === 'string') st.kind = u.kind;
        if (typeof u.kind === 'string' || Array.isArray(u.content)) st.name = toolName({ ...u, kind: st.kind }, st);
        if (u.rawInput && typeof u.rawInput === 'object' && !Array.isArray(u.rawInput)) st.args = u.rawInput;
        st.targetPath = firstPath(u) ?? st.targetPath;
        if (u.status === 'completed' || u.status === 'failed') out.push(...endTool(id, u));
        return out;
      }
      case 'plan': {
        const entries = Array.isArray(u.entries) ? u.entries : [];
        if (!entries.length) return [];
        const done = entries.filter((e: any) => e?.status === 'completed').length;
        const sig = `${done}/${entries.length}`;
        if (sig === planShown) return [];
        planShown = sig;
        return [...flush(true), { line: `· 计划 ${sig}` }];
      }
      default:
        return [];
    }
  };

  const endTool = (id: string, u: any): ParsedEvent[] => {
    const st = tools.get(id);
    tools.delete(id);
    const ok = u.status === 'completed';
    const body = textOfToolContent(u.content) || (typeof u.rawOutput === 'string' ? u.rawOutput : u.rawOutput !== undefined ? JSON.stringify(u.rawOutput) : '');
    return [{
      line: ok ? '' : `✗ ${st?.title ?? 'tool'}`,
      step: { phase: 'end', id, name: st?.name ?? 'tool', args: st?.args, targetPath: st?.targetPath, success: ok, output: body.slice(-4000) },
    }];
  };

  return {
    feed(line) {
      const t = line.trim();
      if (!t.startsWith('{')) return [];
      let msg: any;
      try { msg = JSON.parse(t); } catch { return []; }
      if (!msg || typeof msg !== 'object') return [];

      if (msg.method === 'session/update' && msg.params?.update) return onUpdate(msg.params.update);

      /* session/prompt 的回包: 只有它带 stopReason */
      const r = msg.result;
      if (msg.id !== undefined && r && typeof r === 'object' && typeof r.stopReason === 'string') {
        const out = flush(true);
        const u = r.usage;
        if (u && typeof u === 'object') {
          const cached = num(u.cachedReadTokens);
          out.push({ line: '', usage: { input: Math.max(0, num(u.inputTokens) - cached), output: num(u.outputTokens), cacheRead: cached } });
        }
        const err = STOP_ERROR[r.stopReason];
        out.push({ line: err ? `✗ ${err}` : '✓ 完成', done: true, ...(err ? { error: err } : {}) });
        return out;
      }
      return [];
    },
  };
}
