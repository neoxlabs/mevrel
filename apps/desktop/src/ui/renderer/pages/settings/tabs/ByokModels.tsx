import React, { useEffect, useMemo, useState } from 'react';
import { dayKey, periodLabel, periodRangeText, resolvePeriod, type UsagePeriodKind } from './usagePeriod';
import { formatTokenCount } from './usageFormat';
import type { UsageRange } from './usageRange';
import { ProviderBrandIcon, inferProviderBrand } from '../../../modules/agent-timeline/ProviderBrandIcon';
import { prettyModel } from '../../../modules/agent-timeline/prettyModel';

export interface ModelRankRow {
  provider: string; model: string; requests: number; inputTokens: number; outputTokens: number;
  totalTokens: number; cachedTokens: number; lastAt: number;
}
interface DailyRow { day: string; requests: number; inputTokens: number; outputTokens: number; totalTokens: number; cachedTokens?: number }
interface UsageRecord {
  id: string | number; model: string; timestamp: number; success: boolean;
  inputTokens: number; outputTokens: number; cachedTokens?: number; cacheReadTokens?: number;
}

const dayStart = (k: string) => new Date(k + 'T00:00:00').getTime();
const pctText = (p: number) => (p >= 10 ? p.toFixed(0) : p.toFixed(1));

function dayTitle(day: string, zh: boolean): string {
  const today = dayKey(new Date());
  const y = new Date(); y.setDate(y.getDate() - 1);
  if (day === today) return zh ? '今天' : 'Today';
  if (day === dayKey(y)) return zh ? '昨天' : 'Yesterday';
  const [, m, d] = day.split('-').map(Number);
  const wd = new Date(day + 'T00:00:00').getDay();
  const W = zh ? ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] : ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  return zh ? `${m} 月 ${d} 日 · ${W[wd]}` : `${m}/${d} · ${W[wd]}`;
}

const ModelMark: React.FC<{ model: string; size?: number }> = ({ model, size = 18 }) => (
  <ProviderBrandIcon brand={inferProviderBrand({ name: model, id: model })} size={size} />
);

/* ── 排行榜 (总用量卡的「按模型」一面) ─────────────────────────────────── */
export const ByokModelBoard: React.FC<{
  zh: boolean;
  range: UsageRange;
  onOpen: (row: ModelRankRow) => void;
}> = ({ zh, range, onOpen }) => {
  const [rows, setRows] = useState<ModelRankRow[] | null>(null);
  useEffect(() => {
    let dead = false;
    const since = dayStart(range.startDay);
    const until = dayStart(range.endDay) + 86_400_000;
    void (async () => {
      try {
        const r = await (window as any).neox?.getModelUsageRanking?.(since, until);
        if (!dead) setRows(Array.isArray(r) ? r : []);
      } catch { if (!dead) setRows([]); }
    })();
    return () => { dead = true; };
  }, [range.startDay, range.endDay]);

  if (rows === null) return <div className="byok-board byok-board--loading" />;
  if (rows.length === 0) return <div className="byok-board__empty">{zh ? '这段时间没有用过模型' : 'No model usage in this range'}</div>;
  const all = rows.reduce((n, r) => n + r.totalTokens, 0);
  const max = rows[0].totalTokens || 1;
  /* 只有一家服务商时不重复写它的名字 */
  const multiProvider = new Set(rows.map((r) => r.provider)).size > 1;
  return (
    <div className="byok-board">
      {rows.map((r, i) => {
        const pct = all > 0 ? (r.totalTokens / all) * 100 : 0;
        return (
          <div key={`${r.provider}\u0000${r.model}`} className="byok-board__row" role="button" tabIndex={0}
            title={`${r.provider} · ${r.model}`}
            onClick={() => onOpen(r)} onKeyDown={(e) => { if (e.key === 'Enter') onOpen(r); }}>
            <span className="byok-board__rank">{i + 1}</span>
            <span className="byok-board__mark" aria-hidden><ModelMark model={r.model} /></span>
            <span className="byok-board__name">
              <span className="byok-board__model">{prettyModel(r.model, zh, true) || r.model}</span>
              {multiProvider && <span className="byok-board__prov">{r.provider}</span>}
            </span>
            <span className="byok-board__bar" aria-hidden><span style={{ width: `${(r.totalTokens / max) * 100}%` }} /></span>
            <span className="byok-board__tok">{formatTokenCount(r.totalTokens)}</span>
            <span className="byok-board__pct">{pctText(pct)}%</span>
            <svg className="byok-board__chev" width="12" height="12" viewBox="0 0 16 16" aria-hidden><path d="M6 3l5 5-5 5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
          </div>
        );
      })}
    </div>
  );
};

/* ── 单个模型的页面 ───────────────────────────────────────────────────── */
export const ByokModelDetail: React.FC<{
  zh: boolean;
  provider: string;
  model: string;
  onBack: () => void;
}> = ({ zh, provider, model, onBack }) => {
  const [range, setRange] = useState<UsagePeriodKind>('thisMonth');
  const period = useMemo(() => resolvePeriod(range), [range]);
  const [rows, setRows] = useState<DailyRow[] | null>(null);
  const [allTime, setAllTime] = useState<ModelRankRow | null>(null);
  const [records, setRecords] = useState<UsageRecord[] | null>(null);

  useEffect(() => {
    let dead = false;
    /* 本月 / 上月 / 近 30 天都要用到: 拉到上月 1 号 */
    const depth = Math.round((dayStart(dayKey(new Date())) - dayStart(resolvePeriod('lastMonth').startDay)) / 86_400_000) + 1;
    const api = (window as any).neox;
    void (async () => {
      try {
        const r = await api?.getDailyUsage?.(Math.max(31, depth), provider, model);
        if (!dead) setRows(Array.isArray(r) ? r : []);
      } catch { if (!dead) setRows([]); }
    })();
    void (async () => {
      try {
        const r: ModelRankRow[] = await api?.getModelUsageRanking?.(0, Date.now() + 60_000);
        if (!dead) setAllTime((Array.isArray(r) ? r : []).find((x) => x.provider === provider && x.model === model) ?? null);
      } catch { /* 累计那一句不显示就是了 */ }
    })();
    void (async () => {
      try {
        const r: UsageRecord[] = await api?.getProviderUsageRecords?.(provider, 300);
        if (!dead) setRecords((Array.isArray(r) ? r : []).filter((x) => x.model === model).slice(0, 100));
      } catch { if (!dead) setRecords([]); }
    })();
    return () => { dead = true; };
  }, [provider, model]);

  /* 区间合计 (缓存命中是输入的一部分) */
  const t = useMemo(() => {
    const s = { requests: 0, input: 0, output: 0, cached: 0, total: 0 };
    for (const r of rows ?? []) {
      if (r.day < period.startDay || r.day > period.endDay) continue;
      s.requests += r.requests || 0;
      s.input += r.inputTokens || 0;
      s.output += r.outputTokens || 0;
      s.cached += r.cachedTokens || 0;
      s.total += r.totalTokens || ((r.inputTokens || 0) + (r.outputTokens || 0));
    }
    s.cached = Math.min(s.cached, s.input);
    return s;
  }, [rows, period]);

  /* 每日柱: 本月铺满整月 (今天之后空格) */
  const series = useMemo(() => {
    const byDay = new Map((rows ?? []).map((r) => [r.day, r]));
    let end = period.endDay;
    if (range === 'thisMonth') {
      const [y, m] = period.startDay.split('-').map(Number);
      end = dayKey(new Date(y, m, 0));
    }
    const today = dayKey(new Date());
    const out: Array<{ day: string; tokens: number; requests: number; future: boolean }> = [];
    const [y, m, d] = period.startDay.split('-').map(Number);
    for (const cur = new Date(y, m - 1, d); dayKey(cur) <= end; cur.setDate(cur.getDate() + 1)) {
      const k = dayKey(cur);
      const r = byDay.get(k);
      out.push({ day: k, tokens: r ? (r.totalTokens || r.inputTokens + r.outputTokens) : 0, requests: r?.requests ?? 0, future: k > today });
    }
    return out;
  }, [rows, period, range]);
  const seriesMax = series.reduce((n, p) => Math.max(n, p.tokens), 0);
  const todayKey = dayKey(new Date());

  /* 最近调用: 按天分组, 新的在上 */
  const calls = useMemo(() => {
    const list = [...(records ?? [])].sort((a, b) => b.timestamp - a.timestamp);
    const groups: Array<{ day: string; items: UsageRecord[]; tokens: number }> = [];
    for (const c of list) {
      const d = dayKey(new Date(c.timestamp));
      let g = groups[groups.length - 1];
      if (!g || g.day !== d) { g = { day: d, items: [], tokens: 0 }; groups.push(g); }
      g.items.push(c);
      g.tokens += (c.inputTokens || 0) + (c.outputTokens || 0);
    }
    return groups;
  }, [records]);
  const cacheOf = (c: UsageRecord) => Math.min(c.inputTokens || 0, c.cacheReadTokens || c.cachedTokens || 0);
  const callMax = calls.reduce((n, g) => Math.max(n, ...g.items.map((c) => (c.inputTokens || 0) + (c.outputTokens || 0))), 0);

  const parts = t.total > 0 ? [
    { k: 'in', label: zh ? '输入' : 'Input', v: t.input - t.cached },
    { k: 'cache', label: zh ? '缓存命中' : 'Cached', v: t.cached },
    { k: 'out', label: zh ? '输出' : 'Output', v: t.output },
  ] : [];

  return (
    <div className="usg-overview-list usg-overview-list--soft usg-model">
      <button type="button" className="usg-model__back" onClick={onBack}>
        <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden><path d="M10 3L5 8l5 5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
        {zh ? '全部模型' : 'All models'}
      </button>
      <div className="usg-model__head">
        <ModelMark model={model} size={28} />
        <div className="usg-model__title">
          <span className="usg-model__name">{prettyModel(model, zh, true) || model}</span>
          <span className="usg-model__id">{provider} · {model}</span>
        </div>
        {allTime && (
          <div className="byok-model__total">
            <span>{zh ? '累计' : 'All time'}</span>
            <b>{formatTokenCount(allTime.totalTokens)}</b>
            <span>{zh ? `${allTime.requests} 次` : `${allTime.requests} req`}</span>
          </div>
        )}
      </div>

      <section className="usg-soft-block">
        <div className="usg-soft usg-period">
          <div className="usg-soft-block__head">
            <h2 className="usg-soft-block__label">
              {periodLabel(range, zh)}
              <span className="usg-soft-block__range">{periodRangeText(period)}</span>
            </h2>
            <div className="usg-seg" role="tablist" aria-label={zh ? '统计区间' : 'Period'}>
              {(['thisMonth', 'lastMonth', 'last30d'] as UsagePeriodKind[]).map((k) => (
                <button key={k} type="button" role="tab" aria-selected={range === k}
                  className={`usg-seg__btn${range === k ? ' is-on' : ''}`} onClick={() => setRange(k)}>
                  {periodLabel(k, zh)}
                </button>
              ))}
            </div>
          </div>
          <div className="usg-period__metrics usg-soft--cols-4">
            <div className="usg-metric"><span className="usg-metric-lbl">{zh ? '请求' : 'Requests'}</span><span className="usg-metric-val">{formatTokenCount(t.requests)}</span></div>
            <div className="usg-metric"><span className="usg-metric-lbl">{zh ? '总用量' : 'Tokens'}</span><span className="usg-metric-val">{formatTokenCount(t.total)}</span></div>
            <div className="usg-metric"><span className="usg-metric-lbl">{zh ? '平均每次' : 'Avg per request'}</span><span className="usg-metric-val">{t.requests ? formatTokenCount(Math.round(t.total / t.requests)) : '—'}</span></div>
            <div className="usg-metric"><span className="usg-metric-lbl">{zh ? '缓存命中率' : 'Cache hit'}</span><span className="usg-metric-val">{t.input > 0 ? `${Math.round((t.cached / t.input) * 100)}%` : '—'}</span></div>
          </div>
          {parts.length > 0 && (
            <div className="usg-model__mix">
              <div className="usg-model__mixbar" aria-hidden>
                {parts.map((p) => p.v > 0 && <span key={p.k} className={`is-${p.k}`} style={{ flexGrow: p.v }} title={`${p.label} ${formatTokenCount(p.v)}`} />)}
              </div>
              <div className="usg-model__legend">
                {parts.map((p) => <span key={p.k} className={`is-${p.k}`}><i />{p.label} {formatTokenCount(p.v)}</span>)}
              </div>
            </div>
          )}
          {series.length > 1 && (
            <div className="usg-daily" role="img" aria-label={zh ? '每日用量' : 'Daily usage'}>
              {series.map((p) => {
                const h = p.future || seriesMax <= 0 ? 0 : Math.max(p.tokens > 0 ? 6 : 0, Math.round((p.tokens / seriesMax) * 100));
                return (
                  <div key={p.day} className={`usg-daily__col${p.day === todayKey ? ' is-today' : ''}${p.future ? ' is-future' : ''}`}
                    title={p.future ? undefined : `${dayTitle(p.day, zh)} · ${p.requests} ${zh ? '次' : 'req'} · ${formatTokenCount(p.tokens)} token`}>
                    <span className="usg-daily__bar" style={{ height: `${h}%` }} />
                    <span className="usg-daily__day">{Number(p.day.slice(8))}</span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>

      <section className="usg-soft-block">
        <h2 className="usg-soft-block__label">
          {zh ? '最近调用' : 'Recent calls'}
          <span className="usg-soft-block__range">{zh ? '按时间, 新的在上' : 'newest first'}</span>
        </h2>
        {records === null ? null : calls.length === 0 ? (
          <div className="usg-soft usg-model__empty">{zh ? '还没有调用记录' : 'No calls yet'}</div>
        ) : (
          <div className="usg-soft usg-soft--stack usg-model__calls">
            {calls.map((g) => (
              <React.Fragment key={g.day}>
                <div className="usg-model__day">
                  <span>{dayTitle(g.day, zh)}</span>
                  <span>{g.items.length} {zh ? '次' : 'calls'} · {formatTokenCount(g.tokens)}</span>
                </div>
                {g.items.map((c) => {
                  const tok = (c.inputTokens || 0) + (c.outputTokens || 0);
                  const cache = cacheOf(c);
                  const tm = new Date(c.timestamp);
                  return (
                    <div key={c.id} className={`usg-model__call${c.success ? '' : ' is-failed'}`}
                      title={`${zh ? '输入' : 'In'} ${formatTokenCount(c.inputTokens || 0)}${cache ? ` (${zh ? '缓存' : 'cached'} ${formatTokenCount(cache)})` : ''} · ${zh ? '输出' : 'Out'} ${formatTokenCount(c.outputTokens || 0)}${c.success ? '' : (zh ? ' · 失败' : ' · failed')}`}>
                      <span className="usg-model__time">{`${String(tm.getHours()).padStart(2, '0')}:${String(tm.getMinutes()).padStart(2, '0')}:${String(tm.getSeconds()).padStart(2, '0')}`}</span>
                      <span className="usg-model__callbar" aria-hidden>
                        <span className="is-cache" style={{ width: `${callMax ? (cache / callMax) * 100 : 0}%` }} />
                        <span className="is-in" style={{ width: `${callMax ? (Math.max(0, (c.inputTokens || 0) - cache) / callMax) * 100 : 0}%` }} />
                        <span className="is-out" style={{ width: `${callMax ? ((c.outputTokens || 0) / callMax) * 100 : 0}%` }} />
                      </span>
                      <span className="usg-model__tok">{c.success ? formatTokenCount(tok) : (zh ? '失败' : 'Failed')}</span>
                    </div>
                  );
                })}
              </React.Fragment>
            ))}
          </div>
        )}
      </section>
    </div>
  );
};
