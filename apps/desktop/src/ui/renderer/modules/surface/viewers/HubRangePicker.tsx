/**
 * 时间范围按钮 + 弹层 (11-28 设计稿 · 用量 / 那家用量共用):
 *   左列常用范围 (点了直接生效) · 右边日历 (点两下选一段, 每天一个小点 = 那天花得多不多) · 底下「对比上一段」+ 应用
 */
import React from 'react';
import { createPortal } from 'react-dom';
import { MAX_DAYS, RANGE_PRESETS, presetLabel, rangeBounds, rangeLabel, type UsageRange } from './hubRange';

const CAL = <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden><rect x="2.5" y="3.5" width="11" height="10" rx="2" /><path d="M2.5 6.5h11M5.5 2v3M10.5 2v3" /></svg>;
const CARET = <svg viewBox="0 0 10 10" width="9" height="9" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="m2.5 4 2.5 2.5L7.5 4" /></svg>;
const CHEV = (d: 'l' | 'r') => <svg viewBox="0 0 12 12" width="10" height="10" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d={d === 'r' ? 'm4.5 3 3 3-3 3' : 'm7.5 3-3 3 3 3'} /></svg>;
const sod = (t: number) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };

export const HubRangePicker: React.FC<{
  value: UsageRange; onChange: (r: UsageRange) => void;
  compare?: boolean; onCompare?: (on: boolean) => void;
  /** 日历上每天的小点: 0 没用 / 1 少 / 2 中 / 3 多 (key = 那天 0 点毫秒) */
  levels?: Map<number, 0 | 1 | 2 | 3>;
  zh: boolean;
}> = ({ value, onChange, compare, onCompare, levels, zh }) => {
  const btn = React.useRef<HTMLButtonElement>(null);
  const pop = React.useRef<HTMLDivElement>(null);
  const [at, setAt] = React.useState<{ x: number; y: number } | null>(null);
  const today = sod(Date.now());
  const cur = rangeBounds(value);
  const [month, setMonth] = React.useState(() => { const d = new Date(cur.to); d.setDate(1); return d.getTime(); });
  /* 草稿: 点第一下定开头, 第二下定结尾; 应用才生效 */
  const [draft, setDraft] = React.useState<{ from: number; to: number | null }>({ from: cur.from, to: cur.to });
  const [cmp, setCmp] = React.useState(!!compare);
  const open = () => {
    const r = btn.current?.getBoundingClientRect(); if (!r) return;
    const b = rangeBounds(value); setDraft({ from: b.from, to: b.to }); setCmp(!!compare);
    const m = new Date(b.to); m.setDate(1); setMonth(m.getTime());
    setAt({ x: Math.max(8, Math.min(r.left, window.innerWidth - 400)), y: r.bottom + 6 });
  };
  React.useEffect(() => {
    if (!at) return;
    const down = (e: MouseEvent) => { if (!pop.current?.contains(e.target as Node) && !btn.current?.contains(e.target as Node)) setAt(null); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setAt(null); };
    window.addEventListener('mousedown', down, true); window.addEventListener('keydown', key);
    return () => { window.removeEventListener('mousedown', down, true); window.removeEventListener('keydown', key); };
  }, [at]);

  const pick = (p: UsageRange) => { onChange(p); onCompare?.(cmp); setAt(null); };
  const clickDay = (t: number) => {
    if (t > today) return;
    if (draft.to !== null) setDraft({ from: t, to: null });
    else setDraft({ from: Math.min(draft.from, t), to: Math.max(draft.from, t) });
  };
  const apply = () => { pick({ preset: 'custom', from: draft.from, to: draft.to ?? draft.from }); };
  /* 日历: 周一开头, 6 行 */
  const first = new Date(month); const lead = (first.getDay() + 6) % 7;
  const cells = Array.from({ length: 42 }, (_, i) => { const d = new Date(month); d.setDate(1 - lead + i); return d.getTime(); });
  const mo = new Date(month).getMonth();
  const dTo = draft.to ?? draft.from;
  const n = Math.round((Math.max(draft.from, dTo) - Math.min(draft.from, dTo)) / 86_400_000) + 1;
  const shift = (k: number) => { const d = new Date(month); d.setMonth(d.getMonth() + k); setMonth(d.getTime()); };
  const md = (t: number) => `${new Date(t).getMonth() + 1}/${new Date(t).getDate()}`;

  return (
    <>
      <button ref={btn} type="button" className={`nx-hb-rng${at ? ' is-on' : ''}`} aria-haspopup="dialog" aria-expanded={!!at} onClick={() => (at ? setAt(null) : open())}>
        {CAL}<span>{rangeLabel(value, zh)}</span>{CARET}
      </button>
      {compare && value && <span className="nx-hb-cmp"><i />{zh ? '对比上一段' : 'vs previous'}</span>}
      {at && createPortal(
        <div ref={pop} className="nx-hb-rp" role="dialog" aria-label={zh ? '时间范围' : 'Date range'} style={{ left: at.x, top: at.y }}>
          <div className="nx-hb-rp-l">
            {RANGE_PRESETS.map((p) => (
              <button key={p} type="button" className={value.preset === p ? 'is-on' : ''} onClick={() => pick({ preset: p })}>{presetLabel(p, zh)}</button>
            ))}
            <button type="button" className={value.preset === 'custom' ? 'is-on' : ''} onClick={() => undefined}>{zh ? '自定义' : 'Custom'}</button>
          </div>
          <div className="nx-hb-rp-r">
            <div className="nx-hb-rp-h">
              <b>{zh ? `${new Date(month).getFullYear()} 年 ${mo + 1} 月` : new Date(month).toLocaleDateString('en', { month: 'long', year: 'numeric' })}</b>
              <span className="nx-hub-sp" />
              <button type="button" aria-label={zh ? '上个月' : 'Previous month'} onClick={() => shift(-1)}>{CHEV('l')}</button>
              <button type="button" aria-label={zh ? '下个月' : 'Next month'} disabled={month >= sod(new Date(today).setDate(1))} onClick={() => shift(1)}>{CHEV('r')}</button>
            </div>
            <div className="nx-hb-rp-w">{(zh ? '一二三四五六日' : 'MTWTFSS').split('').map((w, i) => <span key={i}>{w}</span>)}</div>
            <div className="nx-hb-rp-g">
              {cells.map((t) => {
                const lo = Math.min(draft.from, dTo), hi = Math.max(draft.from, dTo);
                const cls = [new Date(t).getMonth() !== mo ? 'is-out' : '', t > today ? 'is-fut' : '', t === lo ? 'is-s' : '', t === hi ? 'is-e' : '', t > lo && t < hi ? 'is-in' : '', t === today ? 'is-today' : ''].filter(Boolean).join(' ');
                const lv = levels?.get(t) ?? 0;
                return (
                  <button key={t} type="button" className={cls} disabled={t > today} onClick={() => clickDay(t)}>
                    {new Date(t).getDate()}{lv > 0 && <u className={`l${lv}`} />}
                  </button>
                );
              })}
            </div>
          </div>
          <div className="nx-hb-rp-f">
            {onCompare && (
              <button type="button" className={`nx-hb-sw${cmp ? ' is-on' : ''}`} role="switch" aria-checked={cmp} onClick={() => setCmp(!cmp)}><i /></button>
            )}
            {onCompare && <span>{zh ? '对比上一段' : 'Compare to previous'}</span>}
            <span className="nx-hub-sp" />
            <span className="nx-hb-rp-sum">{draft.to === null ? (zh ? '再点一天定结尾' : 'Pick an end day') : `${md(Math.min(draft.from, dTo))} – ${md(Math.max(draft.from, dTo))} · ${Math.min(n, MAX_DAYS)}${zh ? ' 天' : 'd'}`}</span>
            <button type="button" className="nx-hb-pri" onClick={apply}>{zh ? '应用' : 'Apply'}</button>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
};
