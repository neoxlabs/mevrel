
export type UsagePeriodKind = 'current' | 'thisMonth' | 'lastMonth' | 'last30d';

export interface UsagePeriod {
  kind: UsagePeriodKind;
  /** 'YYYY-MM-DD', 含当天 */
  startDay: string;
  /** 'YYYY-MM-DD', 含当天 */
  endDay: string;
}

/** 本地时区的 YYYY-MM-DD —— 不能用 toISOString(), 那是 UTC, 东八区的今天会变成昨天。 */
export function dayKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function startOfDay(d: Date): Date {
  const x = new Date(d.getTime());
  x.setHours(0, 0, 0, 0);
  return x;
}

/**
 * 往前退一个订阅周期。
 *
 * 月周期用 setMonth(-1) 而不是"减 30 天": 1/31 往前退一个月, setMonth 会落到 1/3
 * (JS 的溢出行为), 而减 30 天落到 1/1 —— 两者都不完美, 但**月账单本来就是按月推**,
 * 用日历月才对得上账单周期。5h / weekly 是真的固定时长, 用毫秒减。
 */
export function periodStartFromReset(resetAt: Date, windowKind: string): Date {
  if (windowKind === '5h' || windowKind === 'fiveHour') {
    return new Date(resetAt.getTime() - 5 * 3600_000);
  }
  if (windowKind === 'weekly') {
    return new Date(resetAt.getTime() - 7 * 86_400_000);
  }
  /* monthly / 其它一律按日历月 */
  const d = new Date(resetAt.getTime());
  d.setMonth(d.getMonth() - 1);
  return d;
}

export interface ResolvePeriodOpts {
  /** 当前生效额度窗口的重置时刻 (ISO 串)。拿不到时 'current' 退化成本月。 */
  resetAt?: string | null;
  /** '5h' | 'weekly' | 'monthly' */
  windowKind?: string | null;
  now?: Date;
}

/**
 * 把口径解析成闭区间的天。
 *
 * 结束日一律夹到今天 —— 订阅周期的 resetAt 在未来, 直接拿它当 endDay 会让区间
 * 包含一串还没发生的日子; 那些日子没有数据, 不影响求和, 但会让"这段区间"在标签上
 * 写成一个未来日期, 读起来像"已经统计到 8/30 了"。
 */
export function resolvePeriod(kind: UsagePeriodKind, opts: ResolvePeriodOpts = {}): UsagePeriod {
  const now = opts.now ?? new Date();
  const today = startOfDay(now);

  if (kind === 'thisMonth') {
    const s = new Date(today.getFullYear(), today.getMonth(), 1);
    return { kind, startDay: dayKey(s), endDay: dayKey(today) };
  }
  if (kind === 'lastMonth') {
    const s = new Date(today.getFullYear(), today.getMonth() - 1, 1);
    /* 上月最后一天 = 本月 0 号 */
    const e = new Date(today.getFullYear(), today.getMonth(), 0);
    return { kind, startDay: dayKey(s), endDay: dayKey(e) };
  }
  if (kind === 'last30d') {
    const s = new Date(today.getTime() - 29 * 86_400_000);
    return { kind, startDay: dayKey(s), endDay: dayKey(today) };
  }

  /* current: 当前订阅周期 */
  const reset = opts.resetAt ? new Date(opts.resetAt) : null;
  if (!reset || Number.isNaN(reset.getTime())) {
    /* 没有窗口信息 (不限额套餐 / 还没发过请求) —— 退成本月, 而不是编一个周期出来 */
    return resolvePeriod('thisMonth', opts);
  }
  const start = startOfDay(periodStartFromReset(reset, opts.windowKind ?? 'monthly'));
  const end = reset.getTime() > today.getTime() ? today : startOfDay(reset);
  return { kind, startDay: dayKey(start), endDay: dayKey(end) };
}

export function periodExceedsData(period: UsagePeriod, windowStartDay: string | null): boolean {
  if (!windowStartDay) return false;
  return period.startDay < windowStartDay;
}

/** 拉取窗口的起点 —— days 天含今天, 所以往前退 days-1 天。 */
export function dataWindowStartDay(days: number, now: Date = new Date()): string {
  const today = startOfDay(now);
  return dayKey(new Date(today.getTime() - Math.max(0, days - 1) * 86_400_000));
}

export function periodLabel(kind: UsagePeriodKind, zh: boolean): string {
  switch (kind) {
    case 'current': return zh ? '本期' : 'Current';
    case 'thisMonth': return zh ? '本月' : 'This month';
    case 'lastMonth': return zh ? '上月' : 'Last month';
    case 'last30d': return zh ? '近 30 天' : 'Last 30d';
  }
}

/** 副标题上那句"统计的是哪一段" —— 口径必须写出来, 别让人猜 (这一屏的老毛病)。 */
export function periodRangeText(p: UsagePeriod): string {
  const short = (k: string) => { const [, m, d] = k.split('-'); return `${Number(m)}/${Number(d)}`; };
  return p.startDay === p.endDay ? short(p.startDay) : `${short(p.startDay)} – ${short(p.endDay)}`;
}
