/** Agent Hub「用量」页和运行明细共用的类型与格式 (跟主进程 director/usageSummary.ts 的 RunRow 对齐) */

export type RunStep = { name: string; ok: boolean; durationMs: number | null; failure: string | null };
export type RunRow = {
  id: string; at: number; agentId: string; accountId: string | null; vendor: string | null; ok: boolean; error: string | null; model: string | null;
  input: number | null; cachedInput: number | null; cacheCreation: number | null; output: number | null; reasoning: number | null;
  ttftMs: number | null; modelMs: number | null; decodeTokPerSec: number | null; durationMs: number | null; turns: number | null;
  equivalentUsd: number | null; reportedCostUsd: number | null;
  cliVersion: string | null; kind: string | null; channel: string | null;
  steps: RunStep[] | null;
};

/** Neox 自己 (统筹会话) 在账本形状里的账号 / agent id —— 主进程 director/neoxUsage.ts */
export const NEOX_ACCOUNT = 'neox';
export const DASH = '—';

/* 中文按 万 / 亿, 英文按 K / M / B (出海) */
export const formatTokens = (n: number | null, zh: boolean): string => {
  if (n == null) return DASH;
  if (zh) {
    if (n >= 1e8) return `${(n / 1e8).toFixed(n >= 1e9 ? 0 : 1)}亿`;
    if (n >= 1e4) return `${(n / 1e4).toFixed(n >= 1e6 ? 0 : 1)}万`;
    return String(Math.round(n));
  }
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(n >= 1e5 ? 0 : 1)}K`;
  return String(Math.round(n));
};
export const fmtMs = (ms: number | null) => (ms == null ? DASH : ms >= 60_000 ? `${Math.round(ms / 60_000)}m` : ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms)}ms`);
