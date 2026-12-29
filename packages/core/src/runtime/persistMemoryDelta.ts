import type { Message } from '@mevrel/kernel/types/index.js';
import type { PersistedMessage } from '@mevrel/platform/platform/sessionContext.js';
import { userMessageText } from '../memory/restoreSessionMemory.js';

export interface MemoryDeltaSink {
  appendMessage(role: PersistedMessage['role'], content: string, turnId: string, timestamp: number, raw?: any): number;
  attachModelContent(modelText: string, modelContent: unknown): number;
}

/** 本轮入口 prompt 的注入版原文; 认到 (落库跳过 + 补注入版) 后置 null —— 一轮只认一条 */
export interface EntryPromptState { text: string | null }

export function persistMemoryDelta(
  sink: MemoryDeltaSink,
  messages: readonly Message[],
  entry: EntryPromptState,
  memoryNow?: () => readonly Message[],
  onSkipUnknownRole?: (role: string) => void,
): number {
  let persisted = 0;
  for (const msg of messages) {
    const role = msg.role as PersistedMessage['role'];
    if (role !== 'user' && role !== 'assistant' && role !== 'system' && role !== 'tool') {
      onSkipUnknownRole?.(String(role));
      continue;
    }
    /* 本轮入口 prompt server 已单源落库 —— 不落第二份, 把注入版补到那一行。只认一条 (命中即清空)。
     * 放在 system-reminder 判断之前: 入口 prompt 前面可能挂着 reminder, 照样是入口那条。 */
    if (role === 'user' && entry.text !== null && userMessageText(msg.content) === entry.text) {
      sink.attachModelContent(entry.text, msg.content);
      entry.text = null;
      continue;
    }
    if (role === 'user' && typeof msg.content === 'string'
        && msg.content.trimStart().startsWith('<system-reminder>')) {
      continue;
    }
    const summary = typeof msg.content === 'string'
      ? msg.content
      : (msg.content == null ? '' : JSON.stringify(msg.content));
    if (sink.appendMessage(role, summary, '', Date.now(), msg) >= 0) persisted++;
  }
  if (entry.text !== null && memoryNow) {
    const all = memoryNow();
    for (let i = all.length - 1; i >= 0; i--) {
      const m = all[i]!;
      if (m.role !== 'user' || userMessageText(m.content) !== entry.text) continue;
      sink.attachModelContent(entry.text, m.content);
      entry.text = null;
      break;
    }
  }
  return persisted;
}
