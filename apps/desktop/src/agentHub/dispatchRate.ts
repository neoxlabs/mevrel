/**
 * G-04 每小时 / 每天派活次数上限 (防风控)
 *
 *   订阅账号短时间被派太多次容易被平台风控。用户在 Agent Hub → 调用 设了上限, 到数就直接挡下 (不排队: 要等的是几十分钟),
 *   话里说清楚几点能再派。按账号算 (跟调用上限同一个 key), 跟 D-12 的「10 分钟 6 次提醒」不同: 这里是硬上限。
 *
 *   派出去的时刻记在本机 ~/.neox/agent-hub/dispatch-times.json, 只留 24 小时内的 (重启不清零)。
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { neoxHome } from '@mevrel/kernel/platform/neoxHome.js';

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
type Log = Record<string, number[]>;
const fileOf = () => neoxHome('agent-hub', 'dispatch-times.json');

function load(file: string): Log {
  try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); return j && typeof j === 'object' ? j : {}; } catch { return {}; }
}
function save(log: Log, file: string): void {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(log), { mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch { /* 记不下就不限 (不能因为写不了盘挡住派活) */ }
}

export const SUBSCRIPTION_DEFAULT_LIMITS = { perHour: 20, perDay: 200 } as const;
export function dispatchLimits(s: { maxPerHour?: number; maxPerDay?: number }, kind: string | undefined): { perHour?: number; perDay?: number } {
  const sub = kind === 'subscription';
  return {
    perHour: s.maxPerHour ?? (sub ? SUBSCRIPTION_DEFAULT_LIMITS.perHour : undefined),
    perDay: s.maxPerDay ?? (sub ? SUBSCRIPTION_DEFAULT_LIMITS.perDay : undefined),
  };
}

export function rateVerdict(times: number[], now: number, lim: { perHour?: number; perDay?: number }): { ok: true } | { ok: false; window: 'hour' | 'day'; used: number; limit: number; nextAt: number } {
  const inDay = times.filter((t) => now - t < DAY).sort((a, b) => a - b);
  const inHour = inDay.filter((t) => now - t < HOUR);
  if (lim.perHour && inHour.length >= lim.perHour) return { ok: false, window: 'hour', used: inHour.length, limit: lim.perHour, nextAt: inHour[inHour.length - lim.perHour] + HOUR };
  if (lim.perDay && inDay.length >= lim.perDay) return { ok: false, window: 'day', used: inDay.length, limit: lim.perDay, nextAt: inDay[inDay.length - lim.perDay] + DAY };
  return { ok: true };
}

const hhmm = (t: number) => { const d = new Date(t); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };

/**
 * 派活前调: 没设上限 → null; 没超 → 记一次, 返回 null; 超了 → 返回给主对话的话 (不记)。
 * 同一个 key 并发进来也只按文件里的算 —— 单进程里顺序执行, 不会两个同时漏过。
 */
export function takeDispatchToken(key: string, agentName: string, lim: { perHour?: number; perDay?: number }, opts: { file?: string; now?: number } = {}): string | null {
  if (!lim.perHour && !lim.perDay) return null;
  const file = opts.file ?? fileOf();
  const now = opts.now ?? Date.now();
  const log = load(file);
  const v = rateVerdict(log[key] ?? [], now, lim);
  if (!v.ok) {
    const span = v.window === 'hour' ? '1 小时' : '24 小时';
    return `${agentName} 这次没派: 最近 ${span}内已经派了 ${v.used} 次, 到了派活上限 (${v.window === 'hour' ? '每小时' : '每天'} ${v.limit} 次, 防风控)。${hhmm(v.nextAt)} 以后能再派; 这之前重派也会被挡, 别重试 —— 换别的 Agent 做, 或请用户去 Agent Hub → ${agentName} → 调用 调上限。`;
  }
  /* 记这一次, 顺手清掉 24 小时外的 (所有 key) */
  for (const k of Object.keys(log)) { log[k] = log[k].filter((t) => now - t < DAY); if (!log[k].length) delete log[k]; }
  (log[key] ??= []).push(now);
  save(log, file);
  return null;
}
