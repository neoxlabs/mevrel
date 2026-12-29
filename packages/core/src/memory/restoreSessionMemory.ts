import type { Message } from '@mevrel/kernel/types/index.js';
import type { PersistedMessage } from '@mevrel/platform/platform/sessionContext.js';
import { normalizeMessageContent } from '@mevrel/kernel/utils/messageUtils.js';
import { isCompactionSummaryMessage } from '@mevrel/kernel/utils/compression/llmSummarizer.js';

export function restoredModelMessages(items: readonly PersistedMessage[]): Message[] {
  const out: Message[] = [];
  for (const item of items) {
    if (item.role === 'system' && !isCompactionSummaryMessage(item)) continue;
    if (item.raw && typeof item.raw === 'object') {
      const { modelContent, ...rest } = item.raw as Record<string, any>;
      out.push({
        ...rest,
        role: item.role,
        content: restoredContent(modelContent ?? rest.content ?? item.content),
      } as Message);
    } else {
      out.push({ role: item.role, content: item.content } as Message);
    }
  }
  return dropDisplayDuplicates(out);
}

/**
 * 同一轮 assistant 在库里有两份 (12-15 查 KYDev 会话时发现, 每个带工具的回合都这样):
 *   · 手机流转发 (agentStreamForwarder) 按显示粒度写: 一条只有思考的空消息、每个工具调用各一条
 *     (tool_calls 只有 1 个)、工具跑完再写一条正文;
 *   · kernel 的 memory 落库写的是模型那条完整消息: 正文 + 思考 + 全部 tool_calls。
 * 落库去重只认指纹 (calls:id1 vs calls:id1,id2,id3 / think:… / 正文 vs calls:…), 对不上就两份都留。
 * 手机历史要按显示粒度的那份排, 落库不动; 还原给模型时去掉显示那份 —— 否则重启后模型看到的是
 * 工具调用各重复一遍、每句话说两遍。
 */
function dropDisplayDuplicates(messages: Message[]): Message[] {
  const callIds = (m: Message): string[] =>
    m.role === 'assistant' && Array.isArray(m.tool_calls) ? m.tool_calls.map((c) => c?.id ?? '').filter(Boolean) : [];
  const textOf = (m: Message): string => (typeof m.content === 'string'
    ? m.content
    : Array.isArray(m.content) ? (m.content as any[]).filter((p) => p?.type === 'text').map((p) => p.text ?? '').join('') : '')
    .replace(/\s+/g, '');
  /* 每个 tool_call id 出现在的「最大那份」消息 */
  const owner = new Map<string, number>();
  messages.forEach((m, i) => {
    const ids = callIds(m);
    for (const id of ids) {
      const prev = owner.get(id);
      if (prev === undefined || callIds(messages[prev]!).length < ids.length) owner.set(id, i);
    }
  });
  const drop = new Set<number>();
  messages.forEach((m, i) => {
    if (m.role !== 'assistant') return;
    const ids = callIds(m);
    /* 工具调用是另一条更完整消息的子集 → 显示那份 */
    if (ids.length > 0) {
      if (ids.every((id) => owner.get(id) !== undefined && owner.get(id) !== i && callIds(messages[owner.get(id)!]!).length > ids.length)) drop.add(i);
      return;
    }
    /* 没正文、没工具、没思考块 → 显示用的思考占位, 对模型是空消息 */
    if (!textOf(m) && !(m as any).thinking_blocks?.length) { drop.add(i); return; }
    /* 正文跟前面那条带工具的完整消息一样, 中间只隔着工具结果 → 显示那份 */
    for (let j = i - 1; j >= 0; j--) {
      const p = messages[j]!;
      if (drop.has(j) || p.role === 'tool') continue;
      if (p.role === 'user' && Array.isArray(p.content)) continue; /* 工具截图附件 */
      if (p.role === 'assistant' && callIds(p).length > 0 && textOf(p) === textOf(m)) drop.add(i);
      break;
    }
  });
  return drop.size ? messages.filter((_, i) => !drop.has(i)) : messages;
}

/**
 * 多模态数组原样还原 —— normalizeMessageContent 会把不带 thinking 的数组压成纯文字, 以前三处都套着它,
 * 结果重建后模型看不到用户发的截图 / 工具回的图 (重建前看得到)。历史图片每轮重传的问题由发送前的
 * stripStaleImages 管 (只留最近几轮), 不靠还原时丢图。带 thinking 的仍走它 (顺序要合规)。
 */
function restoredContent(content: Message['content']): Message['content'] {
  if (Array.isArray(content) && !content.some((p: any) => p?.type === 'thinking')) return content;
  return normalizeMessageContent(content);
}

/** 入口消息的文字部分 —— 纯文本就是它自己, 多模态取第一段文字 (runner 拼图时把任务文本放在第一段)。 */
export function userMessageText(content: Message['content']): string | null {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    const first = content.find((p: any) => p?.type === 'text' && typeof p.text === 'string') as { text?: string } | undefined;
    return first?.text ?? null;
  }
  return null;
}
