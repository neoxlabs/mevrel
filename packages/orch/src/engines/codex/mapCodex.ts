/**
 * Codex app-server 通知 → 时间线事件。纯函数 + 一点每轮状态, 方便拿录下来的通知做单测。
 * 协议: `codex app-server generate-ts` (v2 ThreadItem / item/* / turn/*)。
 */
import type { OrchEvent } from '../../types.js';
import { parseUnifiedDiff } from '../unifiedDiff.js';

export interface CodexTurnState {
  text: string;
  /** 这些 agentMessage item 已经有逐字 delta, completed 时不再整段补发 */
  streamed: Set<string>;
  toolCalls: number;
  totalTokens: number;
  done: boolean;
  status?: 'completed' | 'interrupted' | 'failed';
  error?: string;
  turnId?: string;
}

export function newCodexTurnState(): CodexTurnState {
  return { text: '', streamed: new Set(), toolCalls: 0, totalTokens: 0, done: false };
}

const shortCmd = (c: string) => c.replace(/^\/bin\/(ba|z)?sh -l?c '(.*)'$/s, '$2');

function itemStart(item: any): OrchEvent[] {
  switch (item?.type) {
    case 'commandExecution':
      return [{ type: 'tool_call_start', name: 'execute_shell', toolId: item.id, args: { command: shortCmd(item.command ?? '') }, equivalentCommand: shortCmd(item.command ?? '') }];
    case 'fileChange': {
      const first = item.changes?.[0];
      const isAdd = first?.kind?.type === 'add';
      return [{ type: 'tool_call_start', name: isAdd ? 'write_file' : 'edit_file', toolId: item.id, args: { file_path: first?.path }, targetPath: first?.path }];
    }
    case 'mcpToolCall':
      return [{ type: 'tool_call_start', name: `${item.server}.${item.tool}`, toolId: item.id, args: (item.arguments && typeof item.arguments === 'object') ? item.arguments : {} }];
    case 'webSearch':
      return [{ type: 'tool_call_start', name: 'web_search', toolId: item.id, args: { query: item.query ?? '' } }];
    default:
      return [];
  }
}

function itemComplete(item: any, st: CodexTurnState): OrchEvent[] {
  switch (item?.type) {
    case 'agentMessage': {
      const out: OrchEvent[] = [];
      if (!st.streamed.has(item.id) && item.text) {
        out.push({ type: 'text', delta: (st.text ? '\n\n' : '') + item.text });
        st.text += (st.text ? '\n\n' : '') + item.text;
      }
      return out;
    }
    case 'commandExecution':
      st.toolCalls++;
      return [{ type: 'tool_call_end', name: 'execute_shell', toolId: item.id, success: item.exitCode === 0 || item.status === 'completed', output: item.aggregatedOutput ?? '', duration: item.durationMs ?? undefined, args: { command: shortCmd(item.command ?? '') } }];
    case 'fileChange': {
      st.toolCalls++;
      const out: OrchEvent[] = [];
      for (const ch of item.changes ?? []) {
        let { hunks } = parseUnifiedDiff(ch.diff ?? '');
        /* 新建文件: diff 字段给的是整份内容, 不是 unified diff */
        if (!hunks.length && ch.kind?.type === 'add') hunks = [{ oldString: '', newString: String(ch.diff ?? ''), startLine: 1 }];
        const first = hunks[0] ?? { oldString: '', newString: '', startLine: 1 };
        out.push({ type: 'edit_file_stream', filePath: ch.path, oldString: first.oldString, newString: first.newString, startLine: first.startLine, toolId: item.id, hunks, isComplete: true, success: item.status !== 'failed' });
      }
      const path = item.changes?.[0]?.path;
      const isAdd = item.changes?.[0]?.kind?.type === 'add';
      out.push({ type: 'tool_call_end', name: isAdd ? 'write_file' : 'edit_file', toolId: item.id, success: item.status !== 'failed', targetPath: path, args: { file_path: path }, output: (item.changes ?? []).map((c: any) => c.diff).join('\n') });
      return out;
    }
    case 'mcpToolCall':
      st.toolCalls++;
      return [{ type: 'tool_call_end', name: `${item.server}.${item.tool}`, toolId: item.id, success: !item.error, output: item.error ? String(item.error.message ?? '') : JSON.stringify(item.result?.content ?? item.result ?? '').slice(0, 20_000), duration: item.durationMs ?? undefined }];
    case 'webSearch':
      st.toolCalls++;
      return [{ type: 'tool_call_end', name: 'web_search', toolId: item.id, success: true, output: item.query ?? '' }];
    default:
      return [];
  }
}

/** 一条通知 → 0..n 个事件; 同时推进 st (本轮正文 / 是否结束) */
export function mapCodexNotification(method: string, params: any, st: CodexTurnState): OrchEvent[] {
  switch (method) {
    case 'turn/started':
      st.turnId = params?.turn?.id;
      return [];
    case 'item/agentMessage/delta':
      if (!params?.delta) return [];
      st.streamed.add(params.itemId);
      st.text += params.delta;
      return [{ type: 'text', delta: params.delta }];
    case 'item/reasoning/summaryTextDelta':
    case 'item/reasoning/textDelta':
      return params?.delta ? [{ type: 'reasoning', delta: params.delta }] : [];
    case 'item/started':
      return itemStart(params?.item);
    case 'item/completed':
      return itemComplete(params?.item, st);
    case 'thread/tokenUsage/updated': {
      const u = params?.tokenUsage;
      if (!u?.last) return [];
      st.totalTokens = u.total?.totalTokens ?? st.totalTokens;
      return [{
        type: 'token_usage',
        promptTokens: u.last.inputTokens ?? 0,
        completionTokens: u.last.outputTokens ?? 0,
        totalTokens: u.last.totalTokens ?? 0,
        cachedTokens: u.last.cachedInputTokens ?? 0,
        sessionPromptTokens: u.total?.inputTokens ?? 0,
        sessionCompletionTokens: u.total?.outputTokens ?? 0,
        contextTokens: u.last.inputTokens ?? undefined,
      }];
    }
    case 'error': {
      /* 「Reconnecting… n/5」是重试过程, 不算失败; 只记下最后一条 */
      const msg = String(params?.error?.message ?? '');
      if (msg) st.error = msg;
      return /^Reconnecting/.test(msg) ? [{ type: 'status', status: 'retrying', message: msg }] : [];
    }
    case 'turn/completed': {
      st.done = true;
      const s = params?.turn?.status;
      st.status = s === 'interrupted' ? 'interrupted' : s === 'failed' ? 'failed' : 'completed';
      if (s === 'failed') st.error = params?.turn?.error?.message ?? st.error;
      return st.text ? [{ type: 'text_complete' }] : [];
    }
    default:
      return [];
  }
}
