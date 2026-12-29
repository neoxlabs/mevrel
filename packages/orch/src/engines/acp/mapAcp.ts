/**
 * ACP (Agent Client Protocol) `session/update` → 时间线事件。Kimi / Grok / OpenCode 共用。
 * https://agentclientprotocol.com —— agent_message_chunk / agent_thought_chunk / tool_call / tool_call_update / plan / usage
 */
import type { OrchEvent } from '../../types.js';

export interface AcpTurnState {
  text: string;
  toolCalls: number;
  /** toolCallId → 起始时的名字 / 参数 (update 里常常只带状态) */
  tools: Map<string, { name: string; args: Record<string, unknown>; startedAt: number }>;
}

export function newAcpTurnState(): AcpTurnState {
  return { text: '', toolCalls: 0, tools: new Map() };
}

const textOf = (c: any): string => (c?.type === 'text' ? String(c.text ?? '') : '');

/** ACP 的 kind (read/edit/delete/move/search/execute/think/fetch/other) → Neox 时间线认得的工具名 */
function toolNameOf(kind: string | undefined, title: string | undefined): string {
  switch (kind) {
    case 'read': return 'read_file';
    case 'edit': return 'edit_file';
    case 'delete': return 'delete_file';
    case 'move': return 'move_file';
    case 'search': return 'search';
    case 'execute': return 'execute_shell';
    case 'fetch': return 'web_fetch';
    default: return title || kind || 'tool';
  }
}

function argsOf(u: any): Record<string, unknown> {
  const raw = u?.rawInput && typeof u.rawInput === 'object' ? { ...u.rawInput } : {};
  const loc = u?.locations?.[0]?.path;
  if (loc && !raw.file_path && !raw.path) raw.file_path = loc;
  if (u?.kind === 'execute' && !raw.command && u?.title) raw.command = u.title;
  return raw;
}

export function mapAcpUpdate(update: any, st: AcpTurnState): OrchEvent[] {
  switch (update?.sessionUpdate) {
    case 'agent_message_chunk': {
      const t = textOf(update.content);
      if (!t) return [];
      st.text += t;
      return [{ type: 'text', delta: t }];
    }
    case 'agent_thought_chunk': {
      const t = textOf(update.content);
      return t ? [{ type: 'reasoning', delta: t }] : [];
    }
    case 'tool_call': {
      const name = toolNameOf(update.kind, update.title);
      const args = argsOf(update);
      st.tools.set(update.toolCallId, { name, args, startedAt: Date.now() });
      const out: OrchEvent[] = [{ type: 'tool_call_start', name, toolId: update.toolCallId, args, description: update.title, targetPath: (args.file_path as string) ?? undefined }];
      if (update.status === 'completed' || update.status === 'failed') out.push(...endOf(update, st));
      return out;
    }
    case 'tool_call_update': {
      /* 参数常常在 update 里才补齐 (Kimi: tool_call 只有标题) —— 并进起始记录 */
      const t = st.tools.get(update.toolCallId);
      if (t) t.args = { ...t.args, ...argsOf(update) };
      if (update.status !== 'completed' && update.status !== 'failed') return [];
      return endOf(update, st);
    }
    default:
      return [];
  }
}

function endOf(u: any, st: AcpTurnState): OrchEvent[] {
  const t = st.tools.get(u.toolCallId) ?? { name: toolNameOf(u.kind, u.title), args: argsOf(u), startedAt: Date.now() };
  t.args = { ...t.args, ...argsOf(u) };
  st.tools.delete(u.toolCallId);
  st.toolCalls++;
  const out: OrchEvent[] = [];
  const parts: string[] = [];
  for (const c of u.content ?? []) {
    if (c?.type === 'diff') {
      out.push({ type: 'edit_file_stream', filePath: c.path, oldString: c.oldText ?? '', newString: c.newText ?? '', startLine: 1, toolId: u.toolCallId, isComplete: true, success: u.status !== 'failed' });
    } else if (c?.type === 'content') {
      const s = textOf(c.content);
      if (s) parts.push(s);
    } else if (c?.type === 'terminal') {
      parts.push(`[terminal ${c.terminalId}]`);
    }
  }
  if (!parts.length && u.rawOutput != null) parts.push(typeof u.rawOutput === 'string' ? u.rawOutput : JSON.stringify(u.rawOutput));
  out.push({ type: 'tool_call_end', name: t.name, toolId: u.toolCallId, success: u.status !== 'failed', output: parts.join('\n').slice(0, 20_000), duration: Date.now() - t.startedAt, args: t.args, targetPath: (t.args.file_path as string) ?? undefined });
  return out;
}
