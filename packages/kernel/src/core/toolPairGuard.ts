
import { cliLogger } from '../platform/cliLogger.js';

/** 补给模型看的占位内容 — 说清楚状况, 让它自己决定重试还是绕开 */
const MISSING_RESULT_PLACEHOLDER = [
  '<TOOL_RESULT_MISSING>',
  '这次工具调用没有结果: 执行被中断 (进程重启/超时/崩溃), 或结果未能持久化。',
  '如果这一步的信息仍然需要, 请重新调用该工具; 如果已不影响推进, 请基于其它上下文继续。',
  '</TOOL_RESULT_MISSING>',
].join('\n');

export interface ToolPairRepairStats {
  /** 补了几条占位 tool 消息 */
  filledMissing: number;
  /** 删了几条孤儿 tool 消息 */
  droppedOrphans: number;
  /** 从 assistant 上剥掉了几个残片 tool_call id (整条删的算在 droppedOrphans) */
  strippedStale: number;
  /** 有几条非 tool 消息被夹在 tool 结果中间, 挪到了这批结果之后 */
  displaced: number;
}

function hoistToolRuns<T extends Record<string, any>>(messages: readonly T[]): { messages: readonly T[]; displaced: number } {
  let out: T[] | null = null;
  let displaced = 0;
  let i = 0;
  while (i < messages.length) {
    const m = messages[i];
    if (m?.role !== 'assistant' || !Array.isArray(m.tool_calls) || m.tool_calls.length === 0) {
      out?.push(m);
      i++;
      continue;
    }
    const ids = new Set<string>();
    for (const tc of m.tool_calls) if (typeof tc?.id === 'string' && tc.id) ids.add(tc.id);
    /* 找本批最后一条 tool 结果的位置; 中途遇到 assistant / 别家 tool 就停 */
    let lastToolAt = i;
    let seen = 0;
    for (let j = i + 1; j < messages.length && seen < ids.size; j++) {
      const nxt = messages[j];
      if (nxt?.role === 'assistant') break;
      if (nxt?.role === 'tool') {
        if (!ids.has(nxt.tool_call_id)) break;
        seen++;
        lastToolAt = j;
      }
    }
    const span = messages.slice(i + 1, lastToolAt + 1);
    const tools = span.filter((x) => x?.role === 'tool');
    const wedged = span.filter((x) => x?.role !== 'tool');
    if (wedged.length > 0 && !out) out = messages.slice(0, i) as T[];
    if (out) {
      out.push(m, ...tools, ...wedged);
      displaced += wedged.length;
    }
    i = lastToolAt + 1;
  }
  return { messages: out ?? messages, displaced };
}

export interface ToolPairGuardResult<T> {
  messages: T[];
  stats: ToolPairRepairStats;
  /** 有没有真的改动过 (没改时 messages 是原数组引用) */
  repaired: boolean;
}

/**
 * 修补一段消息历史, 返回**协议合法**的新数组.
 * 无需修补时原样返回入参数组 (零拷贝, 热路径友好)。
 */
export function enforceToolPairs<T extends Record<string, any>>(
  input: readonly T[],
): ToolPairGuardResult<T> {
  const empty: ToolPairRepairStats = { filledMissing: 0, droppedOrphans: 0, strippedStale: 0, displaced: 0 };
  let messages = input;

  /* 快速路径: 整段没有 tool_calls 也没有 tool 消息 → 绝大多数普通对话 */
  let hasToolCalls = false;
  let hasToolMsgs = false;
  for (const m of messages) {
    if (m?.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length > 0) {
      hasToolCalls = true;
    } else if (m?.role === 'tool') {
      hasToolMsgs = true;
    }
    if (hasToolCalls && hasToolMsgs) break;
  }
  if (!hasToolCalls && !hasToolMsgs) {
    return { messages: messages as T[], stats: empty, repaired: false };
  }

  /* 先理顺顺序, 再按相邻判残片 / 缺失 —— 顺序乱着判会把夹心后面的真结果当残片剥掉 */
  const hoisted = hoistToolRuns(messages);
  messages = hoisted.messages;
  const displaced = hoisted.displaced;

  const idOf =(tc: any): string | null =>
    typeof tc?.id === 'string' && tc.id ? tc.id : null;

  /* 全局: 哪些 tool_call_id 在历史里**任意位置**有结果 */
  const answeredAnywhere = new Set<string>();
  for (const m of messages) {
    if (m?.role !== 'tool') continue;
    const id = m.tool_call_id;
    if (typeof id === 'string' && id) answeredAnywhere.add(id);
  }
  /* 全局: 哪些 id 被某条 assistant 声明过 (判孤儿 tool 消息用) */
  const declaredAnywhere = new Set<string>();
  for (const m of messages) {
    if (m?.role !== 'assistant' || !Array.isArray(m.tool_calls)) continue;
    for (const tc of m.tool_calls) {
      if (!tc) continue;
      const id = idOf(tc);
      if (id) declaredAnywhere.add(id);
    }
  }

  /* 每条 assistant(tool_calls) 紧随其后的连续 tool 消息覆盖了哪些 id */
  const adjacentIds = (assistantIdx: number): Set<string> => {
    const got = new Set<string>();
    for (let j = assistantIdx + 1; j < messages.length; j++) {
      const nxt = messages[j];
      if (nxt?.role !== 'tool') break;
      const id = nxt.tool_call_id;
      if (typeof id === 'string' && id) got.add(id);
    }
    return got;
  };

  const out: T[] = [];
  let filledMissing = 0;
  let droppedOrphans = 0;
  let strippedStale = 0;
  /* 仅紧跟在最近一条有效 assistant(tool_calls) 之后、且 id 属于该条声明集合的 tool 消息才合法。
   * 仅检查 declaredAnywhere 会漏掉：① 缺 tool_call_id 的 tool 消息；② 与对应 assistant 之间夹了
   * user/assistant 的脱节 tool 消息；③ 重复 tool_call_id；④ assistant 残片被丢弃后残留的 tool 消息。
   * 这些都会导致上游持续 400 "Messages with role 'tool' must be a response to a preceding message with 'tool_calls'"
   * 使旧会话永久不可用。 */
  let activeExpectedIds: Set<string> | null = null;
  let afterToolCallAssistant = false;

  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];

    /* 孤儿 / 脱节 / 重复 tool 消息：只允许紧跟对应 assistant 且未重复的 tool 结果通过 */
    if (m?.role === 'tool') {
      const id = m.tool_call_id;
      if (typeof id === 'string' && id) {
        if (!activeExpectedIds || !activeExpectedIds.has(id)) {
          droppedOrphans++;
          continue;
        }
        activeExpectedIds.delete(id);
        if (activeExpectedIds.size === 0) activeExpectedIds = null;
      } else if (!afterToolCallAssistant) {
        droppedOrphans++;
        continue;
      }
      out.push(m);
      continue;
    }

    if (m?.role !== 'assistant' || !Array.isArray(m.tool_calls) || m.tool_calls.length === 0) {
      activeExpectedIds = null;
      afterToolCallAssistant = false;
      out.push(m);
      continue;
    }

    activeExpectedIds = null;
    afterToolCallAssistant = false;
    const adjacent = adjacentIds(i);
    const staleIds: string[] = [];   // 结果在别处 → 本条是流式残片
    const missingIds: string[] = []; // 全历史都没有 → 真缺结果
    for (const tc of m.tool_calls) {
      if (!tc) continue;
      const id = idOf(tc);
      if (!id || adjacent.has(id)) continue;
      if (answeredAnywhere.has(id)) staleIds.push(id);
      else missingIds.push(id);
    }

    if (staleIds.length === 0 && missingIds.length === 0) {
      const expected = new Set<string>();
      for (const tc of m.tool_calls) {
        const id = idOf(tc);
        if (id) expected.add(id);
      }
      activeExpectedIds = expected.size > 0 ? expected : null;
      afterToolCallAssistant = true;
      out.push(m);
      continue;
    }

    /* 残片 id 直接从本条里剥掉 —— 它们的真实调用+结果在后面那条完整消息上 */
    const keptCalls = staleIds.length === 0
      ? m.tool_calls
      : m.tool_calls.filter((tc: any) => {
        const id = idOf(tc);
        return !id || !staleIds.includes(id);
      });

    const textContent = typeof m.content === 'string' ? m.content.trim() : '';
    if (keptCalls.length === 0) {
      /* 整条都是残片: 没正文就直接丢 (半成品快照), 有正文则降级成纯文本保住内容 */
      droppedOrphans++;
      if (textContent) {
        const { tool_calls: _drop, ...rest } = m as any;
        out.push(rest as T);
      }
      continue;
    }

    strippedStale += m.tool_calls.length - keptCalls.length;
    out.push(keptCalls === m.tool_calls ? m : ({ ...(m as any), tool_calls: keptCalls } as T));
    const missingSet = new Set(missingIds);
    const remaining = new Set<string>();
    for (const tc of keptCalls) {
      const id = idOf(tc);
      if (id && !missingSet.has(id)) remaining.add(id);
    }
    /* 真缺结果的补占位, 紧跟本条 */
    for (const tc of keptCalls) {
      const id = idOf(tc);
      if (!id || !missingSet.has(id)) continue;
      filledMissing++;
      out.push({
        role: 'tool',
        content: MISSING_RESULT_PLACEHOLDER,
        tool_call_id: id,
        ...(tc?.function?.name ? { name: tc.function.name } : {}),
      } as unknown as T);
    }
    activeExpectedIds = remaining.size > 0 ? remaining : null;
    afterToolCallAssistant = true;
  }

  if (filledMissing === 0 && droppedOrphans === 0 && strippedStale === 0 && displaced === 0
      && out.length === input.length) {
    return { messages: input as T[], stats: empty, repaired: false };
  }

  const stats: ToolPairRepairStats = { filledMissing, droppedOrphans, strippedStale, displaced };
  cliLogger.warn(
    'TOOL_PAIR_GUARD',
    `repaired tool pairing before LLM request: filled=${filledMissing} ` +
      `dropped=${droppedOrphans} stripped=${strippedStale} displaced=${displaced} ` +
      `(${input.length} → ${out.length} msgs)`,
  );
  return { messages: out, stats, repaired: true };
}
