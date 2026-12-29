/**
 * Claude Agent SDK 的消息 (SDKMessage) → 时间线事件。
 * 用 includePartialMessages 拿逐字 (stream_event), 整条 assistant 消息里只取工具调用, 正文不重复发。
 */
import type { OrchEvent } from '../../types.js';

export interface ClaudeTurnState {
  text: string;
  streamedText: boolean;
  toolCalls: number;
  tools: Map<string, { name: string; args: Record<string, unknown>; startedAt: number }>;
  sessionId?: string;
  model?: string;
  result?: { ok: boolean; text?: string; error?: string; totalTokens?: number };
}

export function newClaudeTurnState(): ClaudeTurnState {
  return { text: '', streamedText: false, toolCalls: 0, tools: new Map() };
}

/** Claude Code 的工具名 → Neox 时间线认得的名字 + 参数 */
export function mapClaudeTool(name: string, input: any): { name: string; args: Record<string, unknown> } {
  const i = input && typeof input === 'object' ? input : {};
  switch (name) {
    case 'Bash': return { name: 'execute_shell', args: { command: i.command, description: i.description } };
    case 'Read': return { name: 'read_file', args: { file_path: i.file_path } };
    case 'Edit': case 'MultiEdit': return { name: 'edit_file', args: { file_path: i.file_path } };
    case 'Write': return { name: 'write_file', args: { file_path: i.file_path } };
    case 'Grep': return { name: 'search', args: { pattern: i.pattern, path: i.path } };
    case 'Glob': return { name: 'search', args: { pattern: i.pattern, path: i.path } };
    case 'WebFetch': return { name: 'web_fetch', args: { url: i.url } };
    case 'WebSearch': return { name: 'web_search', args: { query: i.query } };
    case 'TodoWrite': return { name: 'todo_write', args: i };
    default: return { name, args: i };
  }
}

const resultText = (c: any): string => {
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.map((p) => (p?.type === 'text' ? p.text : '')).join('');
  return '';
};

export function mapClaudeMessage(m: any, st: ClaudeTurnState): OrchEvent[] {
  switch (m?.type) {
    case 'system':
      if (m.subtype === 'init') { st.sessionId = m.session_id; st.model = m.model; }
      return [];
    case 'stream_event': {
      const e = m.event;
      if (e?.type === 'content_block_delta') {
        if (e.delta?.type === 'text_delta' && e.delta.text) { st.streamedText = true; st.text += e.delta.text; return [{ type: 'text', delta: e.delta.text }]; }
        if (e.delta?.type === 'thinking_delta' && e.delta.thinking) return [{ type: 'reasoning', delta: e.delta.thinking }];
      }
      return [];
    }
    case 'assistant': {
      const out: OrchEvent[] = [];
      for (const b of m.message?.content ?? []) {
        if (b?.type === 'text' && !st.streamedText && b.text) { st.text += b.text; out.push({ type: 'text', delta: b.text }); }
        if (b?.type === 'tool_use') {
          const t = mapClaudeTool(b.name, b.input);
          st.tools.set(b.id, { ...t, startedAt: Date.now() });
          out.push({ type: 'tool_call_start', name: t.name, toolId: b.id, args: t.args, targetPath: (t.args.file_path as string) ?? undefined, equivalentCommand: t.name === 'execute_shell' ? String(t.args.command ?? '') : undefined });
          if ((b.name === 'Edit' || b.name === 'Write') && b.input?.file_path) {
            /* Write 是整份新建: 内容在 input.content, 没有 old_string —— 不带出来「本轮改动」就只能算 +0 */
            const isWrite = b.name === 'Write';
            out.push({
              type: 'edit_file_stream',
              filePath: b.input.file_path,
              oldString: isWrite ? '' : (b.input.old_string ?? ''),
              newString: isWrite ? (typeof b.input.content === 'string' ? b.input.content : '') : (b.input.new_string ?? ''),
              startLine: 1,
              toolId: b.id,
              isComplete: true,
            });
          }
        }
      }
      /* 一条 assistant 消息结束 → 下一段正文重新算是否逐字 */
      st.streamedText = false;
      return out;
    }
    case 'user': {
      const out: OrchEvent[] = [];
      for (const b of m.message?.content ?? []) {
        if (b?.type !== 'tool_result') continue;
        const t = st.tools.get(b.tool_use_id);
        st.tools.delete(b.tool_use_id);
        st.toolCalls++;
        out.push({ type: 'tool_call_end', name: t?.name ?? 'tool', toolId: b.tool_use_id, success: !b.is_error, output: resultText(b.content).slice(0, 20_000), duration: t ? Date.now() - t.startedAt : undefined, args: t?.args, targetPath: (t?.args.file_path as string) ?? undefined });
      }
      return out;
    }
    case 'result': {
      const u = m.usage ?? {};
      const total = (u.input_tokens ?? 0) + (u.output_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
      st.result = { ok: m.subtype === 'success' && !m.is_error, text: m.result, error: m.subtype !== 'success' ? String(m.subtype) : undefined, totalTokens: total };
      if (!st.text && m.result) st.text = m.result;
      return [
        { type: 'token_usage', model: st.model, promptTokens: u.input_tokens ?? 0, completionTokens: u.output_tokens ?? 0, totalTokens: total, cachedTokens: u.cache_read_input_tokens ?? 0, sessionPromptTokens: u.input_tokens ?? 0, sessionCompletionTokens: u.output_tokens ?? 0 },
        ...(st.text ? [{ type: 'text_complete' } as OrchEvent] : []),
      ];
    }
    default:
      return [];
  }
}
