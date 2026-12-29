/**
 * C-09 额度历史: 各家只报「现在用了多少」, 不给历史 —— 我们每次查到就记一笔, 攒出每天的峰值。
 *   ~/.neox/agent-hub/quota-history.json (0600): { agentId: [[时间, 已用%], …] }, 留 100 天 (面板可看 7/30/90 天);
 *   同一家 20 分钟内只记一笔 (面板 1 分钟取一次, 不用每次都写盘)。
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { neoxHome } from '@mevrel/kernel/platform/neoxHome.js';

const DAY = 24 * 60 * 60_000;
const KEEP = 100 * DAY;
const GAP = 20 * 60_000;
type Hist = Record<string, Array<[number, number]>>;
const fileOf = () => neoxHome('agent-hub', 'quota-history.json');

function load(file: string): Hist {
  try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); return j && typeof j === 'object' ? j : {}; } catch { return {}; }
}

/** 记一笔 (每家最紧窗口的已用 %); 返回更新后的历史 */
export function recordQuotaSnapshot(rows: Array<{ agentId: string; usedPercent: number | null }>, now = Date.now(), file = fileOf()): Hist {
  const h = load(file);
  let dirty = false;
  for (const r of rows) {
    if (r.usedPercent === null || !Number.isFinite(r.usedPercent)) continue;
    const arr = (h[r.agentId] ?? []).filter(([t]) => now - t < KEEP);
    const last = arr[arr.length - 1];
    /* 20 分钟内只记一笔, 但更高的数要记 (峰值不能漏) */
    if (last && now - last[0] < GAP && r.usedPercent <= last[1]) { h[r.agentId] = arr; continue; }
    if (last && now - last[0] < GAP) arr[arr.length - 1] = [last[0], r.usedPercent];
    else arr.push([now, r.usedPercent]);
    h[r.agentId] = arr;
    dirty = true;
  }
  if (dirty) {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.tmp-${process.pid}`;
      fs.writeFileSync(tmp, JSON.stringify(h), { mode: 0o600 });
      fs.renameSync(tmp, file);
    } catch { /* 记不下就算了 */ }
  }
  return h;
}

/**
 * 11-28 钱包型 (DeepSeek / 中转余额) 的余额历史: 同一个文件里 `$bal:<agentId>` 一栏, [时间, 余额];
 *   20 分钟内只留最新一笔 (余额看的是「最后剩多少」, 不是峰值)。界面画余额跑道 (充值点 + 按均速推到 0)。
 */
export function recordBalanceSnapshot(rows: Array<{ agentId: string; amount: number }>, now = Date.now(), file = fileOf()): Hist {
  const h = load(file);
  let dirty = false;
  for (const r of rows) {
    if (!Number.isFinite(r.amount)) continue;
    const k = `$bal:${r.agentId}`;
    const arr = (h[k] ?? []).filter(([t]) => now - t < KEEP);
    const last = arr[arr.length - 1];
    if (last && now - last[0] < GAP) { if (last[1] === r.amount) { h[k] = arr; continue; } arr[arr.length - 1] = [last[0], r.amount]; }
    else arr.push([now, r.amount]);
    h[k] = arr;
    dirty = true;
  }
  if (dirty) {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.tmp-${process.pid}`;
      fs.writeFileSync(tmp, JSON.stringify(h), { mode: 0o600 });
      fs.renameSync(tmp, file);
    } catch { /* 记不下就算了 */ }
  }
  return h;
}

/** 近 N 天每天最后一笔 (本地日历日, 旧 → 新; 那天没记录 = null) —— 余额用 */
export function dailyLast(points: Array<[number, number]> | undefined, days = 30, now = Date.now()): Array<number | null> {
  const start = new Date(now); start.setHours(0, 0, 0, 0);
  const out: Array<number | null> = Array.from({ length: days }, () => null);
  const at: number[] = Array.from({ length: days }, () => -1);
  for (const [t, v] of points ?? []) {
    const d = new Date(t); d.setHours(0, 0, 0, 0);
    const idx = days - 1 - Math.round((start.getTime() - d.getTime()) / DAY);
    if (idx < 0 || idx >= days || t < at[idx]) continue;
    out[idx] = v; at[idx] = t;
  }
  return out;
}

/** 近 N 天每天的峰值 (本地日历日, 旧 → 新; 那天没记录 = null) */
export function dailyPeaks(points: Array<[number, number]> | undefined, days = 7, now = Date.now()): Array<number | null> {
  const start = new Date(now); start.setHours(0, 0, 0, 0);
  const out: Array<number | null> = Array.from({ length: days }, () => null);
  for (const [t, p] of points ?? []) {
    const d = new Date(t); d.setHours(0, 0, 0, 0);
    const idx = days - 1 - Math.round((start.getTime() - d.getTime()) / DAY);
    if (idx < 0 || idx >= days) continue;
    out[idx] = Math.max(out[idx] ?? 0, p);
  }
  return out;
}
