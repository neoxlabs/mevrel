
import { normalizeLedgerUsage, type LedgerRecord } from '../director/ledger.js';

export type RecentRun = {
  id: string;
  at: number;
  durationMs: number;
  ok: boolean;
  error?: string;
  tokens: number | null;
  model: string | null;
  accountId: string | null;
  sessionId?: string;
  task?: string;
};

/** 纯函数: 这家 (antigravity 也认 agy) 最近 n 次, 新的在前 */
export function recentRunsOf(records: LedgerRecord[], agentId: string, n = 10): RecentRun[] {
  const ids = agentId === 'antigravity' ? new Set(['antigravity', 'agy']) : new Set([agentId]);
  return records
    .filter((r) => ids.has(r.agentId))
    .sort((a, b) => b.at - a.at)
    .slice(0, n)
    .map((raw) => {
      /* 账本口径: input 已含缓存读 (老记录先修正), 合计 = input + output */
      const r = normalizeLedgerUsage(raw);
      const u = r.usage;
      const parts = [u?.input, u?.output].filter((x): x is number => typeof x === 'number');
      return {
        id: r.id,
        at: r.at,
        durationMs: Math.max(0, (u?.durationMs ?? (r.endedAt - r.at)) || 0),
        ok: r.ok,
        ...(r.error ? { error: r.error.slice(0, 300) } : {}),
        tokens: parts.length ? parts.reduce((s, x) => s + x, 0) : null,
        model: u?.model ?? r.meta?.model ?? null,
        accountId: r.accountId,
        ...(r.sessionId ? { sessionId: r.sessionId } : {}),
        ...(r.task ? { task: r.task } : {}),
      };
    });
}
