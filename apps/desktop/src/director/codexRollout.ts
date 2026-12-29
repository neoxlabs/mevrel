
import * as fs from 'node:fs';
import * as path from 'node:path';
import { parseCodexRateLimits, type RateLimitInfo } from './usageMeter.js';

const TAIL_BYTES = 512 * 1024;

function dayDir(codexHome: string, t: number): string {
  const d = new Date(t);
  return path.join(codexHome, 'sessions', String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0'));
}

/** thread_id → 会话日志文件; 从开始那天往后看 3 天 (跨午夜的长任务) */
export function findCodexRollout(codexHome: string, threadId: string, startedAt = Date.now()): string | null {
  if (!/^[\w-]{8,}$/.test(threadId)) return null;
  for (let d = -1; d <= 2; d++) {
    const dir = dayDir(codexHome, startedAt + d * 86_400_000);
    let names: string[] = [];
    try { names = fs.readdirSync(dir); } catch { continue; }
    const hit = names.find((n) => n.startsWith('rollout-') && n.endsWith(`${threadId}.jsonl`));
    if (hit) return path.join(dir, hit);
  }
  return null;
}

export type CodexRolloutUsage = {
  rateLimits: RateLimitInfo | null;
  totals: { input: number | null; cachedInput: number | null; output: number | null; reasoning: number | null } | null;
  model: string | null;
  effort: string | null;
  contextWindow: number | null;
};

/** 纯函数: 日志文本 (可以是尾巴) → 最后一条 token_count 的额度和累计, 最后一个 turn_context 的模型 */
export function parseCodexRollout(text: string): CodexRolloutUsage {
  const out: CodexRolloutUsage = { rateLimits: null, totals: null, model: null, effort: null, contextWindow: null };
  for (const line of text.split('\n')) {
    if (!line.includes('"token_count"') && !line.includes('"turn_context"')) continue;
    let j: any;
    try { j = JSON.parse(line); } catch { continue; }
    const p = j?.payload;
    if (!p || typeof p !== 'object') continue;
    if (j.type === 'turn_context') {
      if (typeof p.model === 'string') out.model = p.model;
      if (typeof p.effort === 'string') out.effort = p.effort;
      continue;
    }
    if (j.type !== 'event_msg' || p.type !== 'token_count') continue;
    const at = Date.parse(String(j.timestamp ?? '')) || Date.now();
    const rl = parseCodexRateLimits(p.rate_limits, at);
    if (rl) out.rateLimits = rl;
    const t = p.info?.total_token_usage;
    if (t && typeof t === 'object') {
      const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
      out.totals = { input: n(t.input_tokens), cachedInput: n(t.cached_input_tokens), output: n(t.output_tokens), reasoning: n(t.reasoning_output_tokens) };
    }
    if (typeof p.info?.model_context_window === 'number') out.contextWindow = p.info.model_context_window;
  }
  return out;
}

/** 读这个 thread 的会话日志尾巴; 找不到 / 读不了返回 null (额度就显示「—」) */
export function readCodexRolloutUsage(codexHome: string, threadId: string, startedAt?: number): CodexRolloutUsage | null {
  const file = findCodexRollout(codexHome, threadId, startedAt);
  if (!file) return null;
  try {
    const size = fs.statSync(file).size;
    const len = Math.min(size, TAIL_BYTES);
    const buf = Buffer.alloc(len);
    const fd = fs.openSync(file, 'r');
    try { fs.readSync(fd, buf, 0, len, size - len); } finally { fs.closeSync(fd); }
    return parseCodexRollout(buf.toString('utf8'));
  } catch {
    return null;
  }
}
