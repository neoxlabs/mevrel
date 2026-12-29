
import { isBusEventText, stripRuntimeInjectedMarkers } from './runtimeInjectedMarkers';

/** 搜索只需要这些字段 —— 刻意写成结构化类型, 两侧各自的 Session/Message 都能塞进来 */
export interface SearchableMessage {
  id: string;
  role: string;
  timestamp: number;
  text?: string;
}
export interface SearchableSession {
  id: string;
  name?: string;
  updatedAt?: number;
  messages: SearchableMessage[];
}

export interface MatchHit {
  sessionId: string;
  sessionName: string;
  sessionUpdatedAt: number;
  messageId: string;
  messageRole: string;
  messageTimestamp: number;
  snippet: string;
  matchStart: number;
  matchEnd: number;
}

/** 多了 UI 也显示不下, 早 break 省 CPU */
export const MAX_HITS = 100;

export function buildSnippet(text: string, query: string, matchIdx: number): {
  snippet: string;
  matchStart: number;
  matchEnd: number;
} {
  const ctxBefore = 40;
  const ctxAfter = 60;
  const start = Math.max(0, matchIdx - ctxBefore);
  const end = Math.min(text.length, matchIdx + query.length + ctxAfter);
  const leading = start > 0 ? '…' : '';
  const trailing = end < text.length ? '…' : '';

  const before = text.slice(start, matchIdx).replace(/\s+/g, ' ');
  const matched = text.slice(matchIdx, matchIdx + query.length).replace(/\s+/g, ' ');
  const after = text.slice(matchIdx + query.length, end).replace(/\s+/g, ' ');
  const snippet = `${leading}${before}${matched}${after}${trailing}`;
  const newMatchStart = leading.length + before.length;
  const newMatchEnd = newMatchStart + matched.length;
  return { snippet, matchStart: newMatchStart, matchEnd: newMatchEnd };
}

export function stripMarkdownNoise(text: string): string {
  return text
    /* 代码围栏整块留内容, 只去掉 ``` 行 */
    .replace(/^ *```[^\n]*$/gm, '')
    /* 行首的标题 / 引用 / 列表记号 */
    .replace(/^ {0,3}#{1,6} +/gm, '')
    .replace(/^ {0,3}> ?/gm, '')
    .replace(/^ {0,3}[-*+] +/gm, '')
    /* 行内: **粗** __粗__ `码` —— 只脱记号, 留文字 */
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/__([^_\n]+)__/g, '$1')
    .replace(/`([^`\n]+)`/g, '$1');
}


const SEARCHABLE_ROLES = new Set(['user', 'assistant']);

/** 从一条消息造命中项; 不含查询词返回 null。SQL 预筛的假阳性在这里被剔掉。 */
export function hitFromMessage(
  session: { id: string; name?: string; updatedAt?: number },
  msg: SearchableMessage,
  query: string,
): MatchHit | null {
  if (!SEARCHABLE_ROLES.has(String(msg.role ?? '').toLowerCase())) return null;
  /* 12-12 体验: 搜「复盘」出来一条「<scheduled-task-fired><cron>…<prompt>…」—— 定时任务触发等总线通知不是对话 */
  if (isBusEventText(msg.text)) return null;
  const text = msg.text
    ? stripMarkdownNoise(stripRuntimeInjectedMarkers(msg.text)).trimEnd()
    : msg.text;
  if (!text) return null;
  const idx = text.toLowerCase().indexOf(query.toLowerCase());
  if (idx < 0) return null;
  const { snippet, matchStart, matchEnd } = buildSnippet(text, query, idx);
  return {
    sessionId: session.id,
    sessionName: session.name ?? '',
    sessionUpdatedAt: session.updatedAt ?? 0,
    messageId: msg.id,
    messageRole: msg.role,
    messageTimestamp: msg.timestamp,
    snippet,
    matchStart,
    matchEnd,
  };
}

/** 本地全量搜索 —— IPC 不可用时的兜底, 语义与主进程侧一致 */
export function dedupeHits(hits: MatchHit[]): MatchHit[] {
  const seen = new Set<string>();
  const out: MatchHit[] = [];
  for (const h of hits) {
    const k = `${h.sessionId}\u0000${h.messageRole}\u0000${h.snippet}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(h);
  }
  return out;
}

export function searchSessions(sessions: SearchableSession[], rawQuery: string): MatchHit[] {
  const query = rawQuery.trim();
  if (!query) return [];
  const hits: MatchHit[] = [];
  /* sessions 已按 updatedAt desc 排好, 保留同序: 越近的会话越靠前 */
  for (const s of sessions) {
    if (hits.length >= MAX_HITS) break;
    for (const m of s.messages) {
      const hit = hitFromMessage(s, m, query);
      if (!hit) continue;
      hits.push(hit);
      if (hits.length >= MAX_HITS) break;
      /* 同一 session 内允许多条命中 —— 用户可能想看到全部 */
    }
  }
  return dedupeHits(hits);
}

/** 消息 content 可能是字符串, 也可能是分段数组 —— 取纯文本 (口径同 sessionStore) */
export function messageContentToText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        const p = part as { text?: unknown; type?: unknown };
        return typeof p?.text === 'string' ? p.text : '';
      })
      .filter(Boolean)
      .join('');
  }
  return '';
}
