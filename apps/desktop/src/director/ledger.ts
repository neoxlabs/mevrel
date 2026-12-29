/**
 * 外部 Agent 运行账本 (F-01..F-05, U1/U4) —— 一次运行一行, 只存本机
 *
 *   ~/.neox/director/ledger/YYYY-MM.jsonl, 0600。不进云同步、不上报 (B-08 / S6)。
 *   跟 agentHub/usageLog 的区别: 那边是 Hub 卡片的「今天 / 7 天」小计 (三个数); 这里是完整的一次一条:
 *   推理 token、缓存写入、首字时间、生成速度、额度快照、账号 (vendor + 配置目录)、CLI 版本。
 *   取不到的字段就是 null, 读的一方显示「—」。
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { neoxHome } from '@mevrel/kernel/platform/neoxHome.js';
import type { DirectorVendor } from './vendors.js';
import type { RateLimitInfo, RunUsage } from './usageMeter.js';

export type LedgerRecord = {
  v: 1;
  /** 本机唯一 (开始时间 + 随机) */
  id: string;
  at: number;
  endedAt: number;
  agentId: string;
  vendor: DirectorVendor | null;
  /** `${vendor}:${configDir}` —— 多账号各记各的 */
  accountId: string | null;
  cliVersion: string | null;
  ok: boolean;
  error: string | null;
  /** 输出格式没认出来 (A-24) */
  formatChanged?: boolean;
  /** 派活时的模型 / 订阅还是 Key / 渠道名 (不含密钥) */
  meta?: { model?: string; kind?: string; channel?: string };
  sessionId?: string;
  task?: string;
  usage: RunUsage;
};

const MAX_FILE_BYTES = 16 * 1024 * 1024;
export const ledgerDir = () => neoxHome('director', 'ledger');

const monthFile = (dir: string, t: number) => {
  const d = new Date(t);
  return path.join(dir, `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}.jsonl`);
};

/** 记一笔; 写不进去不影响派活 (返回 false) */
export function appendLedger(rec: LedgerRecord, dir = ledgerDir()): boolean {
  try {
    const f = monthFile(dir, rec.at);
    fs.mkdirSync(dir, { recursive: true });
    try { if (fs.statSync(f).size > MAX_FILE_BYTES) return false; } catch { /* 新文件 */ }
    fs.appendFileSync(f, `${JSON.stringify(rec)}\n`, { mode: 0o600 });
    return true;
  } catch {
    return false;
  }
}

/** 读 [since, until] 之间的记录 (按月文件), 可按厂商 / 账号筛 */
export function readLedger(opts: { since?: number; until?: number; vendor?: DirectorVendor; accountId?: string; dir?: string } = {}): LedgerRecord[] {
  const dir = opts.dir ?? ledgerDir();
  const until = opts.until ?? Date.now();
  const since = opts.since ?? until - 31 * 86_400_000;
  const files = new Set<string>();
  const cur = new Date(since); cur.setDate(1); cur.setHours(0, 0, 0, 0);
  for (let t = cur.getTime(); t <= until; ) {
    files.add(monthFile(dir, t));
    const d = new Date(t); d.setMonth(d.getMonth() + 1); t = d.getTime();
  }
  const out: LedgerRecord[] = [];
  for (const f of files) {
    let text = '';
    try { text = fs.readFileSync(f, 'utf8'); } catch { continue; }
    for (const l of text.split('\n')) {
      if (!l) continue;
      let r: LedgerRecord;
      try { r = JSON.parse(l); } catch { continue; }
      if (!r || r.v !== 1 || typeof r.at !== 'number' || r.at < since || r.at > until) continue;
      if (opts.vendor && r.vendor !== opts.vendor) continue;
      if (opts.accountId && r.accountId !== opts.accountId) continue;
      out.push(normalizeLedgerUsage(r));
    }
  }
  return out.sort((a, b) => a.at - b.at);
}

/**
 * 账本口径是「input 含缓存读」。老记录里 agy 的 input 不含 (自报口径), 表现为缓存读 > 输入 —— 那不可能,
 *   读的时候按 input + 缓存读修正, 缓存率跟着重算 (11-26 用户「用量不准」)。新记录在解析时就补好了, 这里不会再动。
 */
export function normalizeLedgerUsage(r: LedgerRecord): LedgerRecord {
  const u = r.usage;
  if (!u || u.input == null || u.cachedInput == null || u.cachedInput <= u.input) return r;
  const input = u.input + u.cachedInput;
  return { ...r, usage: { ...u, input, cacheHitRate: input > 0 ? u.cachedInput / input : u.cacheHitRate } };
}

/** 这个账号最近一次看到的额度 (界面的额度环 / 规则引擎的输入) */
export function latestRateLimits(records: LedgerRecord[], accountId: string): RateLimitInfo | null {
  let best: RateLimitInfo | null = null;
  for (const r of records) {
    const rl = r.accountId === accountId ? r.usage?.rateLimits : null;
    if (rl && (!best || rl.at >= best.at)) best = rl;
  }
  return best;
}
