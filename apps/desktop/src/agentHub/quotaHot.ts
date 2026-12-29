/**
 * H-03 额度快满了吗: 一份额度信息里, 还没重置的窗口中用得最多的那个到了 80% 就算「快满」。
 * 列表行上挂橙色「额度 85%」用; 数据只用本机已有的 (账本里最近一次 / 实时额度缓存), 不为这个去问。
 */
import type { RateLimitInfo, RateLimitWindow } from '../director/usageMeter.js';

export type QuotaHot = { pct: number; windowMinutes: number | null; resetsAt: number | null };

export function hotWindow(rl: Pick<RateLimitInfo, 'primary' | 'secondary'> | null | undefined, now = Date.now(), threshold = 80): QuotaHot | null {
  if (!rl) return null;
  const live = [rl.primary, rl.secondary].filter((w): w is RateLimitWindow => !!w && (w.resetsAt == null || w.resetsAt > now));
  const top = live.sort((a, b) => b.usedPercent - a.usedPercent)[0];
  return top && top.usedPercent >= threshold ? { pct: Math.round(Math.min(100, top.usedPercent)), windowMinutes: top.windowMinutes, resetsAt: top.resetsAt } : null;
}

/** 两份额度信息取新的那份 (按各自 .at) */
export function newerLimits<T extends { at: number }>(...xs: Array<T | null | undefined>): T | null {
  return xs.filter((x): x is T => !!x).sort((a, b) => b.at - a.at)[0] ?? null;
}
