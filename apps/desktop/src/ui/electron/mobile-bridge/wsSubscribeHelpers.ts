import { slimPayloadForMobile } from './mobilePayloadSlim.js';

const MAX_CONCURRENT_SUBS_PER_CONN = 3;
const MAX_STREAMING_TEXT_LEN = 16_000;
const MAX_STREAMING_THINKING_LEN = 8_000;
const MAX_STREAMING_TOOLS = 12;

/** 限制单连接活跃订阅数 (最多保留最近 3 个会话，兼容主会话+子 Agent 页)，显式 replace 时清空旧订阅。 */
export function updateConnSubscriptions(
  subscribed: Set<string>,
  sessionId: string,
  replace: boolean,
): void {
  if (replace) {
    subscribed.clear();
  } else if (subscribed.has(sessionId)) {
    subscribed.delete(sessionId);
  } else if (subscribed.size >= MAX_CONCURRENT_SUBS_PER_CONN) {
    const oldest = subscribed.values().next().value;
    if (oldest) subscribed.delete(oldest);
  }
  subscribed.add(sessionId);
}

/** 逐字段安全瘦身 session.subscribe 里的动态载荷，绝不破坏外层 ok / latest_seq / run_state 字段。 */
export function slimStreamingSnapshotForSubscribe(rawStreaming: any): any {
  if (!rawStreaming || typeof rawStreaming !== 'object') return null;
  const textTooLong = typeof rawStreaming.partial_text === 'string'
    && rawStreaming.partial_text.length > MAX_STREAMING_TEXT_LEN;
  const thinkTooLong = typeof rawStreaming.partial_thinking === 'string'
    && rawStreaming.partial_thinking.length > MAX_STREAMING_THINKING_LEN;
  return {
    ...rawStreaming,
    partial_text: textTooLong
      ? rawStreaming.partial_text.slice(-MAX_STREAMING_TEXT_LEN)
      : rawStreaming.partial_text,
    partial_thinking: thinkTooLong
      ? rawStreaming.partial_thinking.slice(-MAX_STREAMING_THINKING_LEN)
      : rawStreaming.partial_thinking,
    partial_truncated: textTooLong || thinkTooLong,
    running_tools: Array.isArray(rawStreaming.running_tools)
      ? rawStreaming.running_tools.slice(0, MAX_STREAMING_TOOLS).map((t: any) => slimPayloadForMobile(t))
      : [],
  };
}

/** 翻页读原始消息，若一整页全是 role==='system' 则最多向前再翻 5 页，避免手机端误判 reachedEnd。 */
export function loadNonSystemHistoryPage(
  ctx: { getRawMessagesPage: (beforeSeq: number, limit: number) => any[] },
  beforeSeq: number,
  limit: number,
): any[] {
  let cursorBefore = beforeSeq;
  for (let hop = 0; hop < 5; hop++) {
    const rawPage = ctx.getRawMessagesPage(cursorBefore, limit);
    if (rawPage.length === 0) return [];
    if (rawPage.some((m) => m.role !== 'system')) return rawPage;
    const nextCursor = rawPage[0]?.seq;
    if (typeof nextCursor !== 'number' || nextCursor >= cursorBefore) return [];
    cursorBefore = nextCursor;
  }
  return [];
}

/** 同步云端会话索引变更 (删除/隐藏上墓碑，新建/改名调度上传)。 */
export async function syncSessionIndexChange(
  kind: 'delete' | 'upload',
  sessionIdOrReason: string,
): Promise<void> {
  const uploader = await import('./sessionIndexUploader.js');
  if (kind === 'delete') uploader.markSessionIndexDeleted(sessionIdOrReason);
  else uploader.scheduleSessionIndexUpload(sessionIdOrReason);
}

/** 拿某 session 最新 seq (直接查 SQLite，避免读到陈旧内存缓存)。 */
export async function getLatestPersistedSeqForSession(sessionId: string): Promise<number> {
  try {
    const mod = await import('@mevrel/platform/platform/sessionContext.js');
    return mod.SessionContext.get(sessionId).getLatestPersistedSeq();
  } catch (e: any) {
    // eslint-disable-next-line no-console
    console.error('[mobile-bridge] getLatestSeq failed:', e?.message);
    return 0;
  }
}
