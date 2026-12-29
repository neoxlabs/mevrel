/**
 * 对话分叉 (V-27) —— 从某条消息开一条新线: 新会话带上原会话「开头到这条消息所在那一轮结束」的全部历史。
 *
 * 一个会话的历史在库里是**两套独立的日志**, 分叉必须两边都带上, 而且切在同一个位置:
 *   · messages          引擎侧 (模型上下文): 消息 / 工具调用 / 压缩快照, 按 seq 排
 *   · timeline_entries  界面时间线: 每张卡片一行, 按 rowid 排
 * 两边没有共用主键。跟「编辑并重发」同一个思路 (见 database.deleteFromNthLastUserMessage):
 * 用一个两边都能独立数出来的量对齐 —— 锚点之后还有几条用户消息 (n)。
 *   时间线: 锚点之后的第一条 user_message 起都不要;
 *   引擎侧: 倒数第 n 条 role=user 的消息起都不要。
 *
 * 为什么切在「整轮」边界, 而不是正好切在点的那条消息上:
 *   点在用户消息上时, 只带到它为止 = 新会话里有一条没回答的问题, 下一句话发出去模型看到的是
 *   连着两条用户消息; 点在一轮中间时, 可能切在工具调用和它的结果之间 (孤儿 tool call)。
 *   所以一律带到这条消息所在那一轮结束 (下一条用户消息之前), 两边都是完整的轮次。
 *
 * 压缩快照: 快照行跟着 seq 一起切 —— 切点之前的快照照搬 (读取侧取最新快照 + 之后的消息, 天然对);
 * 切点之后才压缩的快照不带, 新会话退回读原始消息行 (原文永远在库里, 见 sessionContext.appendCompaction)。
 *
 * 全部在 SQL 里搬 (INSERT … SELECT), 不把内容读进主进程 —— 快照行可达几十 MB。
 * 原会话一行不动。
 */

import { runImmediateTransaction } from '@mevrel/platform/platform/sqliteConcurrency.js';

/** better-sqlite3 里用到的那一小块, 测试可以直接传真库 */
export interface ForkSqlDb {
  prepare(sql: string): {
    get(...params: unknown[]): unknown;
    run(...params: unknown[]): { changes: number };
  };
  transaction?: unknown;
}

export interface SessionForkPlan {
  sourceId: string;
  /** 时间线只带 rowid 小于它的行; null = 全带 */
  timelineCutRowId: number | null;
  /** 引擎侧只带 seq 小于它的行; null = 全带 */
  messageCutSeq: number | null;
  /** 锚点之后还有几条用户消息 (0 = 点的就是最后一轮) */
  userMessagesAfter: number;
}

export type SessionForkPlanResult =
  | { ok: true; plan: SessionForkPlan }
  | { ok: false; reason: 'anchor-not-found' | 'history-mismatch' };

/** 算切点 (只读)。建新会话之前先算, 算不出来就不建。 */
export function planSessionFork(db: ForkSqlDb, sourceId: string, anchorEntryId: string): SessionForkPlanResult {
  if (!sourceId || !anchorEntryId) return { ok: false, reason: 'anchor-not-found' };
  const anchor = db.prepare(
    'SELECT id FROM timeline_entries WHERE session_id = ? AND entry_id = ? ORDER BY id DESC LIMIT 1',
  ).get(sourceId, anchorEntryId) as { id: number } | undefined;
  if (!anchor) return { ok: false, reason: 'anchor-not-found' };

  const next = db.prepare(
    `SELECT id FROM timeline_entries
      WHERE session_id = ? AND id > ? AND json_extract(entry_data, '$.type') = 'user_message'
      ORDER BY id LIMIT 1`,
  ).get(sourceId, anchor.id) as { id: number } | undefined;
  const after = db.prepare(
    `SELECT COUNT(*) AS n FROM timeline_entries
      WHERE session_id = ? AND id > ? AND json_extract(entry_data, '$.type') = 'user_message'`,
  ).get(sourceId, anchor.id) as { n: number };
  const userMessagesAfter = Number(after?.n ?? 0);

  let messageCutSeq: number | null = null;
  if (userMessagesAfter > 0) {
    const cut = db.prepare(
      `SELECT seq FROM messages
        WHERE session_id = ? AND item_type = 'message' AND json_extract(item_data, '$.role') = 'user'
        ORDER BY seq DESC LIMIT 1 OFFSET ?`,
    ).get(sourceId, userMessagesAfter - 1) as { seq: number } | undefined;
    /* 引擎侧的用户消息比界面上少 —— 两边对不上, 切下去模型记得的和界面显示的会是两段对话 */
    if (!cut || typeof cut.seq !== 'number') return { ok: false, reason: 'history-mismatch' };
    messageCutSeq = cut.seq;
  }

  return {
    ok: true,
    plan: { sourceId, timelineCutRowId: next ? next.id : null, messageCutSeq, userMessagesAfter },
  };
}

/** 按切点把两套日志搬进 targetId (会话行必须已建好)。一个事务, 要么全搬要么不动。 */
export function applySessionFork(
  db: ForkSqlDb,
  plan: SessionForkPlan,
  targetId: string,
): { messages: number; entries: number } {
  return runImmediateTransaction(db as never, () => {
    /* 新会话建的时候已经写了自己的 meta 行 (seq 0), 原会话的 meta 不搬; seq 整体往后挪, 保持原顺序 */
    const base = db.prepare(
      'SELECT COALESCE(MAX(seq), -1) + 1 AS b FROM messages WHERE session_id = ?',
    ).get(targetId) as { b: number };
    const msgCut = plan.messageCutSeq === null ? '' : ' AND seq < ?';
    const msgParams: unknown[] = [targetId, base.b, plan.sourceId];
    if (plan.messageCutSeq !== null) msgParams.push(plan.messageCutSeq);
    const messages = db.prepare(
      `INSERT INTO messages (session_id, seq, item_type, item_data, timestamp)
       SELECT ?, seq + ?, item_type, item_data, timestamp FROM messages
        WHERE session_id = ? AND item_type != 'meta'${msgCut}
        ORDER BY seq`,
    ).run(...msgParams).changes;

    const tlCut = plan.timelineCutRowId === null ? '' : ' AND id < ?';
    const tlParams: unknown[] = [targetId, Date.now(), plan.sourceId];
    if (plan.timelineCutRowId !== null) tlParams.push(plan.timelineCutRowId);
    /* entry_id 原样沿用: 唯一约束是 (session_id, entry_id), 换了会话不冲突; 卡片之间互相引用的 id 也就都还对得上 */
    const entries = db.prepare(
      `INSERT INTO timeline_entries (session_id, entry_id, entry_data, updated_at)
       SELECT ?, entry_id, entry_data, ? FROM timeline_entries
        WHERE session_id = ?${tlCut}
        ORDER BY id`,
    ).run(...tlParams).changes;

    return { messages, entries };
  }, { label: 'session.fork' });
}

/** 新会话名: 原名 + 后缀; 原名已经带着同一个后缀就不再叠 (分叉的分叉不会变成「(分叉) (分叉)」) */
export function forkedSessionName(sourceName: string, suffix: string): string {
  const base = (sourceName || '').trim();
  const s = suffix.trim();
  if (!s) return base;
  const stripped = base.endsWith(s) ? base.slice(0, -s.length).trimEnd() : base;
  return `${stripped} ${s}`.trim();
}
