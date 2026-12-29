
import type { Message } from '../../types/index.js';
import { getTextFromContent } from '../messageUtils.js';
import { truncateUtf16Safe, takeUtf16SafeTail } from '../wireText.js';
import { isToolImageAttachmentMessage } from '../imageToolResult.js';

/** 单条用户消息超过这个长度才允许截断 —— 任务正文通常远小于它。 */
export const TASK_ANCHOR_MAX_CHARS = 20_000;

export const USER_QUOTE_MAX_CHARS = 2_000;

export const USER_QUOTES_TOTAL_MAX_CHARS = 20_000;

/** 降级行保留的原文前缀长度：更早的消息只留前 80 字 + 「…」。 */
export const USER_QUOTE_OVERFLOW_HEAD_CHARS = 80;

export const USER_QUOTES_HEADING = '## 用户原话（按时间，逐条原文）';
const QUOTES_HEADING_RE = /\n## 用户原话[^\n]*\n\n/;

const INJECTED_HEADS = [
  '[系统注入]',
  '<system-reminder>',
  '[Post-compact',
  '[Work state after compaction]',
  '[Compressed Work Record',
  '<background-task-notification>',
  '<scheduled-wakeup>',
  '<monitor-event>',
  '<external_sources_seen>',
  '[本会话读过',
  '[Plan · ', '[计划 · ',
  '[Target · ', '[目标 · ',
  '[Team · ', '[团队 · ',
  '[System:',
];

/** 回灌消息带的 name (内存里有, 落盘后会丢 —— 所以开头匹配才是主判据)。 */
const INJECTED_NAMES = new Set([
  'PostCompactWorkState', 'PostCompactFileRestore', 'PostCompactFileMap', 'PostCompactSkillRestore',
]);

const WRAPPER_BLOCKS_RE = /<(system-reminder|reply-language|current-time)>[\s\S]*?<\/\1>/g;
const CURRENT_TIME_RE = /<current-time>\s*([\s\S]*?)\s*<\/current-time>/;

export function userVoiceText(message: Message | null | undefined): string | null {
  if (!message || message.role !== 'user') return null;
  if (message.name && INJECTED_NAMES.has(message.name)) return null;
  const content = message.content as any;
  let hasImage = false;
  if (Array.isArray(content)) {
    if (isToolImageAttachmentMessage(message)) return null;
    if (content.length > 0 && content.every((p: any) => p?.type === 'tool_result')) return null;
    hasImage = content.some((p: any) => p?.type === 'image_url' || p?.type === 'image');
  }
  const raw = getTextFromContent(content).trim();
  const text = raw.replace(WRAPPER_BLOCKS_RE, '').trim();
  if (!text) return hasImage ? '[图片]' : null;
  if (INJECTED_HEADS.some((h) => text.startsWith(h))) return null;
  return text;
}

export function isUserVoiceMessage(message: Message | null | undefined): boolean {
  return userVoiceText(message) !== null;
}

/** 用户消息发出的时间 (入口注入的 `<current-time>`), 压成「12-14 21:13」。没有就 null。 */
export function userMessageTime(message: Message | null | undefined): string | null {
  if (!message) return null;
  const m = CURRENT_TIME_RE.exec(getTextFromContent(message.content as any));
  if (!m) return null;
  const value = m[1]!.trim();
  const parts = /\d{4}-(\d{2})-(\d{2})[^\d]*?(\d{1,2}:\d{2})/.exec(value);
  if (parts) return `${parts[1]}-${parts[2]} ${parts[3]}`;
  return value.slice(0, 40) || null;
}

/** 是否可能是任务正文：用户亲口说的 user 消息。 */
export function isUserTaskMessage(message: Message | null | undefined): boolean {
  return isUserVoiceMessage(message);
}

/** 首条用户亲口说的消息的下标；没有则 -1。 */
export function findTaskAnchorIndex(messages: Message[]): number {
  for (let i = 0; i < messages.length; i++) {
    if (isUserVoiceMessage(messages[i])) return i;
  }
  return -1;
}

/** 首条用户消息本身；没有则 null。 */
export function findTaskAnchor(messages: Message[]): Message | null {
  const index = findTaskAnchorIndex(messages);
  return index >= 0 ? messages[index]! : null;
}

/**
 * 当前指令: 最新一条用户亲口说的消息。会话里一句都没有 (定时任务 / 后台通知起的会话) 时,
 * 退到最新一条不是工具附件 / 工具结果的 user 消息 —— 那就是这一轮的触发内容。没有返回 -1。
 */
export function findLatestInstructionIndex(messages: Message[], end = messages.length): number {
  for (let i = Math.min(end, messages.length) - 1; i >= 0; i--) {
    if (isUserVoiceMessage(messages[i])) return i;
  }
  for (let i = Math.min(end, messages.length) - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (m.role !== 'user' || isToolImageAttachmentMessage(m)) continue;
    if (Array.isArray(m.content) && (m.content as any[]).every((p: any) => p?.type === 'tool_result')) continue;
    if (m.name && INJECTED_NAMES.has(m.name)) continue;
    return i;
  }
  return -1;
}

/**
 * 任务正文的内容上限：不超过 TASK_ANCHOR_MAX_CHARS 原样返回（同一个字符串引用），
 * 超过才保留头 75% / 尾 25%，并在截断处写明原文长度与省略量。
 */
export function capTaskAnchorText(text: string): string {
  if (text.length <= TASK_ANCHOR_MAX_CHARS) return text;
  const head = truncateUtf16Safe(text, Math.floor(TASK_ANCHOR_MAX_CHARS * 0.75));
  const tail = takeUtf16SafeTail(text, Math.floor(TASK_ANCHOR_MAX_CHARS * 0.25));
  const omitted = text.length - head.length - tail.length;
  return `${head}\n\n…(原文共 ${text.length} 字, 此处省略 ${omitted} 字)…\n\n${tail}`;
}

/**
 * 任务消息的裁剪版本。字符串内容按 capTaskAnchorText 处理；多模态消息保持原样
 * （图片等附件不是任务正文，混进纯文本会丢附件）。
 */
export function capTaskAnchorMessage(message: Message): Message {
  if (typeof message.content !== 'string') return message;
  const capped = capTaskAnchorText(message.content);
  return capped === message.content ? message : { ...message, content: capped };
}

export function capUserQuote(text: string): string {
  if (text.length <= USER_QUOTE_MAX_CHARS) return text;
  const head = truncateUtf16Safe(text, Math.floor(USER_QUOTE_MAX_CHARS * 0.75));
  const tail = takeUtf16SafeTail(text, Math.floor(USER_QUOTE_MAX_CHARS * 0.25));
  const omitted = text.length - head.length - tail.length;
  return `${head}\n…(本条原文共 ${text.length} 字, 此处省略 ${omitted} 字)…\n${tail}`;
}

interface QuoteEntry {
  ordinal: number;
  time: string | null;
  text: string;
  pinned: boolean;
}

function carriedQuotes(messages: Message[]): QuoteEntry[] {
  const out: QuoteEntry[] = [];
  for (const m of messages) {
    if (m.role !== 'system') continue;
    const content = typeof m.content === 'string' ? m.content : '';
    if (!content.startsWith('[Compressed Work Record')) continue;
    const at = content.search(QUOTES_HEADING_RE);
    if (at < 0) continue;
    const section = content.slice(at).replace(QUOTES_HEADING_RE, '');
    for (const chunk of section.split(/\n(?=- \[)/)) {
      const parsed = /^- \[([^\]]*)\] ?([\s\S]*)$/.exec(chunk.trim());
      if (!parsed) continue;
      const label = parsed[1]!;
      const text = parsed[2]!.trim();
      if (!text || INJECTED_HEADS.some((h) => text.startsWith(h))) continue;
      const time = /·\s*([^·]+?)\s*(?:·|$)/.exec(label)?.[1]?.trim() ?? null;
      out.push({ ordinal: 0, time: time && !/会话第一句/.test(time) ? time : null, text, pinned: /会话第一句/.test(label) });
    }
  }
  return out;
}

export function buildUserQuotesSection(messages: Message[], skip: number[] = []): string {
  const skipSet = new Set(skip.filter((i) => i >= 0));
  const entries: QuoteEntry[] = carriedQuotes(messages);
  const hadPinned = entries.some((e) => e.pinned);
  const anchor = findTaskAnchorIndex(messages);
  for (let i = 0; i < messages.length; i += 1) {
    if (skipSet.has(i)) continue;
    const text = userVoiceText(messages[i]);
    if (text === null) continue;
    entries.push({
      ordinal: 0,
      time: userMessageTime(messages[i]),
      text,
      pinned: !hadPinned && entries.length === 0 && i === anchor,
    });
  }
  if (entries.length === 0) return '';
  entries.forEach((e, k) => { e.ordinal = k + 1; });

  /* 逐字保留的合计有上限：从最近一条往前取，装满预算为止；更早的（超出部分）
   * 只留前 80 字 + 「…」，避免摘要自己膨胀成第二份历史。会话第一句另算, 始终原样。 */
  let budget = USER_QUOTES_TOTAL_MAX_CHARS;
  const verbatim = new Set<number>();
  for (let k = entries.length - 1; k >= 0; k -= 1) {
    const e = entries[k]!;
    if (e.pinned) continue;
    const len = capUserQuote(e.text).length;
    if (len > budget) break;
    budget -= len;
    verbatim.add(k);
  }

  const lines = entries.map((e, k) => {
    const label = [String(e.ordinal), e.time, e.pinned ? '会话第一句' : null].filter(Boolean).join(' · ');
    if (e.pinned) return `- [${label}] ${capTaskAnchorText(e.text)}`;
    if (verbatim.has(k)) return `- [${label}] ${capUserQuote(e.text)}`;
    return `- [${label}] ${truncateUtf16Safe(e.text, USER_QUOTE_OVERFLOW_HEAD_CHARS)}…`;
  });
  return `\n\n${USER_QUOTES_HEADING}\n\n` + lines.join('\n');
}
