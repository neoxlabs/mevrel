/**
 * Agent Hub 时间范围 (11-28 设计稿: 一个范围按钮 → 常用范围 + 日历自定义 + 对比上一段)。纯函数, 有单测。
 * 主进程 director:usage 认 { days, end }: 以 end 那天结尾的 days 个自然日 (end 不传 = 今天), days 最多 90。
 */
export type RangePreset = 'today' | 'yesterday' | '7d' | '30d' | 'month' | 'lastMonth' | '90d';
export type UsageRange = { preset: RangePreset } | { preset: 'custom'; from: number; to: number };
export const MAX_DAYS = 90;
export const RANGE_PRESETS: RangePreset[] = ['today', 'yesterday', '7d', '30d', 'month', 'lastMonth', '90d'];

const startOfDay = (t: number) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };
const dayDiff = (a: number, b: number) => Math.round((startOfDay(b) - startOfDay(a)) / 86_400_000);

/** 范围 → 第一天 / 最后一天 (都是那天 0 点) */
export function rangeBounds(r: UsageRange, now = Date.now()): { from: number; to: number } {
  const today = startOfDay(now);
  const back = (n: number) => { const d = new Date(today); d.setDate(d.getDate() - n); return d.getTime(); };
  switch (r.preset) {
    case 'today': return { from: today, to: today };
    case 'yesterday': return { from: back(1), to: back(1) };
    case '7d': return { from: back(6), to: today };
    case '30d': return { from: back(29), to: today };
    case '90d': return { from: back(MAX_DAYS - 1), to: today };
    case 'month': { const d = new Date(today); d.setDate(1); return { from: d.getTime(), to: today }; }
    case 'lastMonth': { const d = new Date(today); d.setDate(0); const to = d.getTime(); d.setDate(1); return { from: d.getTime(), to }; }
    case 'custom': {
      let from = startOfDay(Math.min(r.from, r.to)), to = Math.min(startOfDay(Math.max(r.from, r.to)), today);
      if (dayDiff(from, to) + 1 > MAX_DAYS) { const d = new Date(to); d.setDate(d.getDate() - (MAX_DAYS - 1)); from = d.getTime(); }
      return { from, to };
    }
  }
}

/** 范围 → 主进程参数 */
export function rangeQuery(r: UsageRange, now = Date.now()): { days: number; end?: number } {
  const { from, to } = rangeBounds(r, now);
  const days = dayDiff(from, to) + 1;
  return to >= startOfDay(now) ? { days } : { days, end: to };
}

/** 上一段: 同样长度, 紧挨在前面 (对比用) */
export function previousRange(r: UsageRange, now = Date.now()): { from: number; to: number } {
  const { from, to } = rangeBounds(r, now);
  const n = dayDiff(from, to) + 1;
  const pTo = new Date(from); pTo.setDate(pTo.getDate() - 1);
  const pFrom = new Date(pTo); pFrom.setDate(pFrom.getDate() - (n - 1));
  return { from: pFrom.getTime(), to: pTo.getTime() };
}

const md = (t: number) => { const d = new Date(t); return `${d.getMonth() + 1}/${d.getDate()}`; };
export function presetLabel(p: RangePreset, zh: boolean): string {
  return ({
    today: zh ? '今天' : 'Today', yesterday: zh ? '昨天' : 'Yesterday', '7d': zh ? '近 7 天' : 'Last 7 days', '30d': zh ? '近 30 天' : 'Last 30 days',
    month: zh ? '本月' : 'This month', lastMonth: zh ? '上月' : 'Last month', '90d': zh ? '近 90 天' : 'Last 90 days',
  } as const)[p];
}
/** 按钮上的字: 常用范围写名字, 自定义写日期 (同一天只写一个) */
export function rangeLabel(r: UsageRange, zh: boolean, now = Date.now()): string {
  if (r.preset !== 'custom') return presetLabel(r.preset, zh);
  const { from, to } = rangeBounds(r, now);
  return from === to ? md(from) : `${md(from)} – ${md(to)}`;
}
export const rangeDays = (r: UsageRange, now = Date.now()) => { const { from, to } = rangeBounds(r, now); return dayDiff(from, to) + 1; };

export const isRange = (v: unknown): v is UsageRange => {
  if (!v || typeof v !== 'object') return false;
  const p = (v as { preset?: unknown }).preset;
  if (p === 'custom') { const c = v as { from?: unknown; to?: unknown }; return typeof c.from === 'number' && typeof c.to === 'number'; }
  return typeof p === 'string' && (RANGE_PRESETS as string[]).includes(p);
};
