/**
 * 11-28 设计稿 · 详情概览的「燃尽图」: 这一窗 (多半是周) 还剩多少 ——
 *   实线 = 从窗口开始到现在每天剩多少 (额度历史的每日峰值, 只增不减, 以现在的数为准);
 *   虚线 = 照现在的速度到重置还剩多少; 点线 = 匀速用完的那条 (在它上面 = 用得省)。
 *   底下一行 5 小时窗口。悬停一天 = 那天剩多少。
 */
import React from 'react';
import { resetAt } from './hubControls';
import { RollingNumber } from './useNumberRoll';

const DAY = 86_400_000;

export type PacePoint = { t: number; remain: number };
export type PaceModel = {
  start: number; end: number; now: number;
  remain: number;
  /** 实线: 窗口开始 → 现在 */
  points: PacePoint[];
  /** 照现在的速度到重置还剩 (null = 才开始, 算不准) */
  projected: number | null;
  /** 照现在的速度哪天用完 (重置前用不完 = null) */
  emptyAt: number | null;
  /** 日历日刻度 (每天 0 点; 第一个是窗口开始那天) */
  ticks: number[];
};

/** history: 近 N 天每天的已用峰值 % (旧 → 新, 最后一个 = 今天; 没记录 = null) */
export function paceModel(w: { usedPercent: number; resetsAt: number; minutes: number }, history: Array<number | null> | undefined, now = Date.now()): PaceModel {
  const end = w.resetsAt;
  const start = end - w.minutes * 60_000;
  const used = Math.max(0, Math.min(100, w.usedPercent));
  const today0 = new Date(now); today0.setHours(0, 0, 0, 0);
  const points: PacePoint[] = [{ t: start, remain: 100 }];
  let run = 0;
  const h = history ?? [];
  for (let i = 0; i < h.length - 1; i++) {
    const p = h[i];
    const dayEnd = today0.getTime() - (h.length - 1 - i) * DAY + DAY - 1;
    if (dayEnd <= start || p == null) continue;
    /* 峰值可能来自别的窗口 (5 小时): 不超过现在这一窗的已用, 也不往回走 */
    run = Math.max(run, Math.min(p, used));
    points.push({ t: dayEnd, remain: 100 - run });
  }
  points.push({ t: now, remain: 100 - used });
  const elapsed = now - start;
  let projected: number | null = null;
  let emptyAt: number | null = null;
  if (elapsed > 3_600_000) {
    const rate = used / elapsed;
    projected = Math.max(0, 100 - rate * (end - start));
    if (rate > 0) { const t = start + 100 / rate; if (t < end) emptyAt = t; }
  }
  const ticks: number[] = [];
  const d = new Date(start); d.setHours(0, 0, 0, 0);
  for (let t = d.getTime(); t <= end; t += DAY) ticks.push(t);
  return { start, end, now, remain: 100 - used, points, projected, emptyAt, ticks };
}

/** 滚动窗口的配速: 时间过了多少 (0~1) · 额度用了多少 (0~1) · 一句判断 (比时间快 N× / 照这个速度哪天用完 / 够用到重置) */
export type WinPace = { time: number; used: number; tone: 'ok' | 'warn' | null; text: string | null; elapsedMs: number };
export function winPace(w: { usedPercent: number; resetsAt: number | null; minutes: number | null }, zh: boolean, now = Date.now()): WinPace {
  const used = Math.max(0, Math.min(1, w.usedPercent / 100));
  if (!w.resetsAt || !w.minutes || w.resetsAt <= now) return { time: 0, used, tone: null, text: null, elapsedMs: 0 };
  const len = w.minutes * 60_000;
  const elapsedMs = Math.max(0, Math.min(len, len - (w.resetsAt - now)));
  const time = elapsedMs / len;
  if (used <= 0) return { time, used, tone: null, text: null, elapsedMs };
  if (time < 0.03) return { time, used, tone: null, text: null, elapsedMs };
  const ratio = used / time;
  const emptyAt = now - elapsedMs + elapsedMs / used;
  if (emptyAt < w.resetsAt) {
    /* 短窗口 (≤1 天) 说「比时间快 N×」; 长窗口说哪天用完 */
    if (w.minutes <= 1440) return { time, used, tone: 'warn', text: zh ? `比时间快 ${ratio.toFixed(1)}×` : `${ratio.toFixed(1)}× faster than time`, elapsedMs };
    const d = new Date(emptyAt);
    const when = emptyAt - now < 6 * DAY ? (zh ? `周${WEEK[d.getDay()]}` : d.toLocaleDateString('en', { weekday: 'short' })) : `${d.getMonth() + 1}/${d.getDate()}`;
    return { time, used, tone: 'warn', text: zh ? `照这个速度${when}用完` : `empty by ${when} at this pace`, elapsedMs };
  }
  return { time, used, tone: 'ok', text: zh ? '够用到重置' : 'lasts to reset', elapsedMs };
}

const WEEK = ['日', '一', '二', '三', '四', '五', '六'];
const hm = (t: number) => { const d = new Date(t); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
/** 「周三 08:00 重置」(一周内); 更远写日期 */
export function resetWhen(t: number, zh: boolean, now = Date.now()): string {
  const d = new Date(t);
  const near = t - now < 6 * DAY;
  if (zh) return `${near ? `周${WEEK[d.getDay()]}` : `${d.getMonth() + 1}/${d.getDate()}`} ${hm(t)} 重置`;
  return `resets ${near ? d.toLocaleDateString('en', { weekday: 'short' }) : `${d.getMonth() + 1}/${d.getDate()}`} ${hm(t)}`;
}
const md = (t: number) => { const d = new Date(t); return `${d.getMonth() + 1}/${d.getDate()}`; };

function useWidth(ref: React.RefObject<HTMLElement | null>): number {
  const [w, setW] = React.useState(0);
  React.useLayoutEffect(() => {
    const el = ref.current; if (!el) return undefined;
    setW(el.clientWidth);
    const ro = new ResizeObserver(() => setW(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return w;
}

export const PaceCard: React.FC<{
  win: { usedPercent: number; resetsAt: number; minutes: number; estimated?: boolean };
  history?: Array<number | null>;
  five?: { usedPercent: number; resetsAt: number | null } | null;
  zh: boolean;
  /** 卡右上角额外的东西 (刷新 / 几分钟前) */
  extra?: React.ReactNode;
}> = ({ win, history, five, zh, extra }) => {
  const box = React.useRef<HTMLDivElement>(null);
  const W = useWidth(box);
  const m = React.useMemo(() => paceModel(win, history), [win.usedPercent, win.resetsAt, win.minutes, history]); // eslint-disable-line react-hooks/exhaustive-deps
  const [hov, setHov] = React.useState<number | null>(null);
  const H = 118, top = 22, base = H - 18;
  const sx = (t: number) => ((t - m.start) / (m.end - m.start)) * W;
  const sy = (r: number) => top + (1 - r / 100) * (base - top);
  const pts = m.points.map((p) => [sx(p.t), sy(p.remain)] as const);
  const line = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join('');
  const area = `${line}L${pts[pts.length - 1][0].toFixed(1)},${base}L0,${base}Z`;
  const nx = sx(m.now);
  const label = win.minutes === 10_080 ? (zh ? '本周剩' : 'left this week') : win.minutes >= 40_000 && win.minutes <= 45_000 ? (zh ? '本月剩' : 'left this month') : (zh ? '这一窗剩' : 'left');
  const tone = m.remain <= 10 ? ' is-bad' : m.remain <= 25 ? ' is-warn' : '';
  const hp = hov != null ? m.points[hov] : null;
  const onMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect(); const x = e.clientX - r.left;
    let best = 0; pts.forEach(([px], i) => { if (Math.abs(px - x) < Math.abs(pts[best][0] - x)) best = i; });
    setHov(Math.abs(pts[best][0] - x) < 24 ? best : null);
  };
  const fiveLeft = five ? Math.max(0, 100 - five.usedPercent) : null;
  return (
    <section className={`nx-hp-pace${tone}`}>
      <div className="nx-hp-pace-t">
        <b>{win.estimated ? <small className="est">{zh ? '约' : '~'}</small> : null}<RollingNumber value={m.remain} format={(v) => String(Math.round(v))} /><small>%</small></b>
        <span>{label}</span>
        <em>{resetWhen(m.end, zh)}</em>
        {extra}
      </div>
      <div className="nx-hp-pace-c" ref={box}>
        {W > 0 && (
          <svg width={W} height={H} onMouseMove={onMove} onMouseLeave={() => setHov(null)} role="img"
            aria-label={zh ? `剩 ${Math.round(m.remain)}%` : `${Math.round(m.remain)}% left`}>
            <defs>
              <linearGradient id="nx-pace-g" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" className="g0" /><stop offset="1" className="g1" />
              </linearGradient>
            </defs>
            {[0, 50, 100].map((r) => <line key={r} x1={0} x2={W} y1={sy(r)} y2={sy(r)} className="grid" />)}
            {/* 匀速: 开始满, 重置时正好用完 */}
            <line x1={0} y1={sy(100)} x2={W} y2={base} className="even" />
            <text x={W - 4} y={base - 12} className="even-t" textAnchor="end">{zh ? '匀速' : 'even'}</text>
            <path d={area} className="area" fill="url(#nx-pace-g)" />
            <path d={line} className="line" pathLength={1} />
            {m.projected != null && (
              <>
                <line x1={nx} y1={sy(m.remain)} x2={m.emptyAt ? sx(m.emptyAt) : W} y2={m.emptyAt ? base : sy(m.projected)} className="proj" />
                <circle cx={m.emptyAt ? sx(m.emptyAt) : W - 3} cy={m.emptyAt ? base : sy(m.projected)} r={3} className="proj-dot" />
                <text x={W - 6} y={sy(m.emptyAt ? 0 : m.projected) - 7} className="proj-t" textAnchor="end">
                  {m.emptyAt ? (zh ? `${md(m.emptyAt)} ${hm(m.emptyAt)} 前用完` : `empty by ${md(m.emptyAt)}`) : (zh ? `到重置约剩 ${Math.round(m.projected)}%` : `~${Math.round(m.projected)}% at reset`)}
                </text>
              </>
            )}
            <line x1={nx} x2={nx} y1={top - 6} y2={base} className="now" />
            <text x={Math.min(W - 14, Math.max(14, nx))} y={top - 10} className="now-t" textAnchor="middle">{zh ? '现在' : 'Now'}</text>
            <circle cx={nx} cy={sy(m.remain)} r={3.5} className="dot" />
            {hp && hov !== m.points.length - 1 && (
              <g>
                <line x1={pts[hov!][0]} x2={pts[hov!][0]} y1={top - 4} y2={base} className="hov" />
                <circle cx={pts[hov!][0]} cy={pts[hov!][1]} r={3.5} className="hov-dot" />
                <text x={Math.min(W - 40, Math.max(40, pts[hov!][0]))} y={pts[hov!][1] - 9} className="hov-t" textAnchor="middle">{`${md(hp.t)} · ${zh ? '剩' : ''} ${Math.round(hp.remain)}%`}</text>
              </g>
            )}
            {m.ticks.map((t, i) => {
              /* 每天的字放在那天中间; 窗口头尾只占半天的那天贴边放 */
              const x = sx(Math.min(Math.max(t + DAY / 2, m.start), m.end));
              const today = new Date(t).toDateString() === new Date(m.now).toDateString();
              const d = new Date(t);
              return <text key={t} x={x} y={H - 3} className={`tick${today ? ' is-today' : ''}`} textAnchor={x < 12 ? 'start' : x > W - 12 ? 'end' : 'middle'}>{i === 0 || d.getDate() === 1 ? md(t) : d.getDate()}</text>;
            })}
          </svg>
        )}
      </div>
      {five && (
        <div className="nx-hp-pace-5">
          <span>{zh ? '5 小时' : '5h'}</span>
          <span className="nx-hub-sp" />
          <em>{five.usedPercent > 0 && five.resetsAt ? resetAt(five.resetsAt, zh) :(zh ? '未开始' : 'Not started')}</em>
          <b className={fiveLeft != null && fiveLeft <= 10 ? 'is-bad' : ''}>{fiveLeft != null ? `${Math.round(fiveLeft)}%` : '—'}</b>
        </div>
      )}
    </section>
  );
};

/* ── 11-28 设计稿 · 滚动窗口卡 (双轨刻度): 上轨 = 窗口时间过了多少, 下轨 = 额度用了多少;
 *   下轨跑到上轨前面 = 烧得比时间快。名字 · 种类 (滚动窗口 / 每周 / 单独计) · 剩 % | 已过多久 · 几点重置 | 配速一句 ── */
const segs = (minutes: number | null): { n: number; major: number } => (minutes === 300 ? { n: 20, major: 4 } : minutes === 10_080 ? { n: 28, major: 4 } : { n: 24, major: 0 });
const Track: React.FC<{ n: number; frac: number; major: number; cls: string }> = ({ n, frac, major, cls }) => {
  const on = Math.round(frac * n);
  return <span className={`nx-wc-trk ${cls}`}>{Array.from({ length: n }, (_, i) => <i key={i} className={`${i < on ? 'is-f' : ''}${major && (i + 1) % major === 0 && i < n - 1 ? ' is-mj' : ''}`} />)}</span>;
};
const durText = (ms: number, zh: boolean) => {
  const m = Math.round(ms / 60_000); const d = Math.floor(m / 1440); const h = Math.floor((m % 1440) / 60); const mm = m % 60;
  if (zh) return d ? `${d} 天 ${h} 时` : h ? `${h} 时 ${String(mm).padStart(2, '0')} 分` : `${mm} 分`;
  return d ? `${d}d ${h}h` : h ? `${h}h ${mm}m` : `${mm}m`;
};
/* ── 11-28 设计稿 · 计数格 (GLM Coding Plan 按次数): 一格 = 5%, 每 5 格一隔; 名字 · 单位 | 用了 / 一共 | 几点重置 · 剩 N 次 ── */
const countUnit = (u: string | undefined, zh: boolean) => (u === 'MCP' ? (zh ? 'MCP 调用 · 搜索 / 读网页' : 'MCP calls · search / read') : u === 'token' ? 'tokens' : u === 'credit' ? (zh ? '积分' : 'credits') : u ?? '');
const countNum = (n: number, u?: string) => (u === 'token' && n >= 10_000 ? `${n >= 1e8 ? (n / 1e8).toFixed(1) + '亿' : Math.round(n / 1e4) + '万'}` : n.toLocaleString());
export const CountCard: React.FC<{ name: string; used: number; total: number; unit?: string; resetsAt: number | null; zh: boolean; rolling?: boolean }> = ({ name, used, total, unit, resetsAt, zh, rolling }) => {
  const f = total > 0 ? Math.min(1, used / total) : 0;
  const tone = f > 0.95 ? 'bad' : f > 0.8 ? 'warn' : '';
  const left = Math.max(0, total - used);
  return (
    <div className={`nx-cc${tone ? ` is-${tone}` : ''}`}>
      <div className="nx-cc-h">
        <b>{name}</b><em>{countUnit(unit, zh)}</em>
        <span className="nx-hub-sp" />
        <b className="nx-cc-n">{countNum(used, unit)}<small> / {countNum(total, unit)}</small></b>
      </div>
      <Track n={20} frac={f} major={5} cls="is-u" />
      <div className="nx-cc-f">
        <span>{[rolling ? (zh ? '滚动' : 'rolling') : '', resetsAt ? resetAt(resetsAt, zh) : ''].filter(Boolean).join(' · ')}</span>
        <span className="nx-hub-sp" />
        <span>{zh ? `剩 ${countNum(left, unit)}${unit === 'token' ? '' : unit === 'credit' ? ' 积分' : ' 次'}` : `${countNum(left, unit)} left`}</span>
      </div>
    </div>
  );
};

/* ── 11-28 设计稿 · 积分包分段条 (WorkBuddy): 大数剩多少 · 共多少 · 几个包; 一条按包总量分段, 先过期的在前,
 *   每段里实色 = 还剩, 斜纹 = 用掉; 下面每包一行 (色点 · 名字 · 剩 / 总 · 几号过期 · 先扣) ── */
export const CreditsCard: React.FC<{ remaining: number; total: number; packs?: Array<{ name: string; remaining: number; total: number; expiresAt?: number }>; zh: boolean }> = ({ remaining, total, packs, zh }) => {
  const ps = [...(packs ?? [])].sort((p, q) => (p.expiresAt ?? 9e15) - (q.expiresAt ?? 9e15));
  const md2 = (t: number) => { const d = new Date(t); return `${d.getMonth() + 1}/${d.getDate()}`; };
  /* 上百的不带小数 (1,991.13 → 1,991), 小数只在个位数时有意义 */
  const fmt = (n: number) => (Number.isInteger(n) || Math.abs(n) >= 100 ? Math.floor(n).toLocaleString() : n.toLocaleString(undefined, { maximumFractionDigits: 2 }));
  const low = total > 0 && remaining / total < 0.1;
  return (
    <div className={`nx-cr${low ? ' is-low' : ''}`}>
      <div className="nx-cr-big"><b><RollingNumber value={remaining} format={fmt} /></b><span>{zh ? '积分' : 'credits'}<em>{zh ? `共 ${fmt(total)}${ps.length > 1 ? ` · ${ps.length} 个包` : ''}` : `of ${fmt(total)}${ps.length > 1 ? ` · ${ps.length} packs` : ''}`}</em></span></div>
      {ps.length > 0 && (<>
        <div className="nx-cr-bar">
          {ps.map((p, i) => <span key={i} className={`is-p${i % 3}`} style={{ flex: Math.max(1, p.total) }} title={`${p.name} ${fmt(p.remaining)} / ${fmt(p.total)}`}><i style={{ width: `${p.total > 0 ? (p.remaining / p.total) * 100 : 0}%` }} /></span>)}
        </div>
        <div className="nx-cr-lg">
          {ps.map((p, i) => (
            <div key={i}>
              <i className={`is-p${i % 3}`} /><b>{p.name}</b><span>{fmt(p.remaining)} / {fmt(p.total)}</span>
              <span className="nx-hub-sp" />
              <em>{[p.expiresAt ? (zh ? `${md2(p.expiresAt)} 过期` : `expires ${md2(p.expiresAt)}`) : '', i === 0 && ps.length > 1 && p.remaining > 0 ? (zh ? '先扣' : 'used first') : ''].filter(Boolean).join(' · ')}</em>
            </div>
          ))}
        </div>
      </>)}
    </div>
  );
};

/* 签到七天 (周一 → 周日): 连签的打勾, 今天没签 = 「+N」圈, 之后空圈; 右边连签几天 + 签到 (在客户端里签) */
export const CheckinWeek: React.FC<{ checkedIn: boolean; credit: number; streak: number; zh: boolean; onCheckin?: () => void }> = ({ checkedIn, credit, streak, zh, onCheckin }) => {
  const today = (new Date().getDay() + 6) % 7;
  const doneFrom = today - (checkedIn ? streak - 1 : streak);
  return (
    <div className="nx-ck7">
      {(zh ? '一二三四五六日' : 'MTWTFSS').split('').map((d, i) => {
        const done = i >= doneFrom && (i < today || (i === today && checkedIn));
        return (
          <span key={i} className={done ? 'is-done' : i === today ? 'is-today' : ''}>
            <i>{done ? <svg viewBox="0 0 12 12" width="11" height="11" aria-hidden><path d="m2.5 6.2 2.3 2.3 4.7-4.9" /></svg> : i === today ? `+${credit}` : null}</i>
            <em>{d}</em>
          </span>
        );
      })}
      <div className="nx-ck7-t">
        <b>{zh ? `连签 ${streak} 天` : `${streak}-day streak`}</b>
        <span>{checkedIn ? (zh ? '今天签过了' : 'Checked in today') : (zh ? `今天签到 +${credit}` : `+${credit} today`)}</span>
        {!checkedIn && onCheckin && <button type="button" className="nx-hb-btn2" onClick={onCheckin}>{zh ? '去签到' : 'Check in'}</button>}
      </div>
    </div>
  );
};

/* ── 11-28 设计稿 · 余额跑道 (钱包 / 中转令牌): 每天最后的余额连成线, 充值点标 ^, 按近 7 天均速虚线推到 0 ── */
export type Runway = { pts: Array<{ i: number; v: number }>; perDay: number | null; daysLeft: number | null; topups: number[] };
export function runwayModel(hist: Array<number | null> | undefined, amount: number): Runway {
  const h = [...(hist ?? [])];
  if (!h.length) h.push(amount); else h[h.length - 1] = amount;
  const pts = h.map((v, i) => (v == null ? null : { i, v })).filter((p): p is { i: number; v: number } => !!p);
  const topups: number[] = [];
  for (let k = 1; k < pts.length; k++) if (pts[k].v > pts[k - 1].v + 0.005) topups.push(pts[k].i);
  /* 近 7 天的花费 = 相邻两笔之间往下掉的加起来 (充值不算), 除以这些点覆盖的天数 */
  const last = h.length - 1;
  const win = pts.filter((p) => p.i >= last - 7);
  let spent = 0;
  for (let k = 1; k < win.length; k++) spent += Math.max(0, win[k - 1].v - win[k].v);
  const span = win.length > 1 ? win[win.length - 1].i - win[0].i : 0;
  const perDay = span > 0 && spent > 0 ? spent / span : null;
  return { pts, perDay, daysLeft: perDay ? Math.max(0, amount / perDay) : null, topups };
}
const moneyOf = (n: number, cur: string) => `${cur === 'CNY' ? '¥' : cur === 'USD' ? '$' : ''}${n.toFixed(2)}${cur !== 'CNY' && cur !== 'USD' ? ` ${cur}` : ''}`;
export const WalletCard: React.FC<{ amount: number; currency: string; history?: Array<number | null>; cap?: number | null; capNote?: string; site?: string; zh: boolean }> = ({ amount, currency, history, cap, capNote, site, zh }) => {
  const box = React.useRef<HTMLDivElement>(null);
  const W = useWidth(box);
  const m = runwayModel(history, amount);
  const n = Math.max(2, (history?.length ?? 1));
  const proj = m.daysLeft != null ? Math.min(14, Math.max(1, m.daysLeft)) : 0;
  const H = 110, top = 14, base = H - 18;
  const max = Math.max(...m.pts.map((p) => p.v), cap ?? 0, amount, 0.01) * 1.12;
  const sx = (i: number) => (i / (n - 1 + proj)) * (W - 8);
  const sy = (v: number) => base - (v / max) * (base - top);
  const line = m.pts.map((p, k) => `${k ? 'L' : 'M'}${sx(p.i).toFixed(1)},${sy(p.v).toFixed(1)}`).join('');
  const lp = m.pts[m.pts.length - 1];
  const zx = sx(n - 1 + proj);
  const md2 = (t: number) => { const d = new Date(t); return `${d.getMonth() + 1}/${d.getDate()}`; };
  const zeroAt = m.daysLeft != null ? Date.now() + m.daysLeft * DAY : null;
  const soon = m.daysLeft != null && m.daysLeft < 7;
  const paceText = m.daysLeft == null ? null : m.daysLeft < 1.5 ? (zh ? '明天用完' : 'empty tomorrow') : m.daysLeft > 60 ? (zh ? '够用 60 天以上' : '60+ days left') : (zh ? `约 ${Math.round(m.daysLeft)} 天后用完` : `~${Math.round(m.daysLeft)} days left`);
  return (
    <div className={`nx-wl${soon ? ' is-soon' : ''}`}>
      <div className="nx-cr-big">
        <b><RollingNumber value={amount} format={(v) => moneyOf(v, currency)} /></b>
        <span>{zh ? (cap ? '剩' : '余额') : 'left'}{capNote && <em>{capNote}</em>}</span>
        <span className="nx-hub-sp" />
        {site && <button type="button" className="nx-hb-btn2" onClick={() => void (window as unknown as { neox?: { surfaceOpenExternal?: (u: string) => unknown } }).neox?.surfaceOpenExternal?.(site)}>{zh ? '充值 ↗' : 'Top up ↗'}</button>}
      </div>
      {m.pts.length > 1 && (
        <div className="nx-wl-c" ref={box}>
          {W > 0 && (
            <svg width={W} height={H} aria-hidden>
              <defs><linearGradient id="nx-wl-g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" className="g0" /><stop offset="1" className="g1" /></linearGradient></defs>
              {cap != null && <><line x1={0} x2={W} y1={sy(cap)} y2={sy(cap)} className="cap" /><text x={W - 2} y={sy(cap) - 4} className="t" textAnchor="end">{zh ? '上限' : 'cap'}</text></>}
              <path d={`${line}L${sx(lp.i).toFixed(1)},${base}L${sx(m.pts[0].i).toFixed(1)},${base}Z`} fill="url(#nx-wl-g)" />
              <path d={line} className="line" pathLength={1} />
              {m.topups.map((i) => <text key={i} x={sx(i)} y={sy(m.pts.find((p) => p.i === i)!.v) - 6} className="up" textAnchor="middle">^</text>)}
              {proj > 0 && (<>
                <line x1={sx(lp.i)} y1={sy(lp.v)} x2={zx} y2={base} className="proj" />
                <circle cx={zx} cy={base} r={3} className="zero" />
                {zeroAt && <text x={Math.min(W - 2, zx)} y={base - 8} className="zt" textAnchor="end">{m.daysLeft! < 1.5 ? (zh ? '明天用完' : 'tomorrow') : (zh ? `约 ${md2(zeroAt)} 用完` : `~${md2(zeroAt)}`)}</text>}
              </>)}
              <circle cx={sx(lp.i)} cy={sy(lp.v)} r={3} className="now" />
              <text x={0} y={H - 3} className="t">{zh ? `${n - 1} 天前` : `${n - 1}d ago`}</text>
              <text x={sx(lp.i)} y={H - 3} className="t is-now" textAnchor="middle">{zh ? '今天' : 'Today'}</text>
            </svg>
          )}
        </div>
      )}
      <div className="nx-wc-f">
        <span>{m.perDay != null ? (zh ? `近 7 天平均 ${moneyOf(m.perDay, currency)} / 天` : `${moneyOf(m.perDay, currency)}/day (7d)`) : m.pts.length > 1 ? (zh ? '近 7 天没花' : 'No spend in 7 days') : (zh ? '攒几天记录后画走势' : 'Trend shows after a few days')}</span>
        <span className="nx-hub-sp" />
        {paceText && <span className={`nx-wc-pace is-${soon ? 'warn' : 'ok'}`}>{paceText}</span>}
      </div>
    </div>
  );
};

/* 余额用完: 钱包泥塑 + 一句后果 + 充值 / 先不派活; 下面「先换别家接活」列还有额度的家 (点了去那家) */
export const WalletEmpty: React.FC<{
  art: string; site?: string; zh: boolean; paused: boolean; onPause: () => void;
  alts: Array<{ id: string; name: string; sub?: string; left: string; onOpen: () => void; logo: React.ReactNode }>;
}> = ({ art, site, zh, paused, onPause, alts }) => (
  <>
    <div className="nx-wl-out">
      <img src={art} alt="" draggable={false} />
      <div>
        <b>{zh ? '余额用完了' : 'Out of balance'}</b>
        <span>{paused ? (zh ? '已停止派活给它' : 'No longer taking tasks') : (zh ? '派给它的活会直接失败' : 'Tasks sent to it will fail')}</span>
        <div>
          {site && <button type="button" className="nx-hb-btn2 is-pri" onClick={() => void (window as unknown as { neox?: { surfaceOpenExternal?: (u: string) => unknown } }).neox?.surfaceOpenExternal?.(site)}>{zh ? '充值 ↗' : 'Top up ↗'}</button>}
          {!paused && <button type="button" className="nx-wl-ghost" onClick={onPause}>{zh ? '先不派活' : 'Pause tasks'}</button>}
        </div>
      </div>
    </div>
    {alts.length > 0 && (<>
      <div className="nx-ha3-sec"><span>{zh ? '先换别家接活' : 'Use another agent'}</span><span className="nx-hub-sp" /><small>{zh ? '还有额度的' : 'with quota left'}</small></div>
      <div className="nx-ha3-plate">
        {alts.map((x) => (
          <div key={x.id} role="button" tabIndex={0} className="nx-ha3-row" onClick={x.onOpen} onKeyDown={(e) => { if (e.key === 'Enter') x.onOpen(); }}>
            {x.logo}
            <div className="nx-ha3-who"><b><span>{x.name}</span></b>{x.sub && <span>{x.sub}</span>}</div>
            <div className="nx-ha3-end"><div className="nx-ha3-q"><b>{x.left}</b></div></div>
          </div>
        ))}
      </div>
    </>)}
  </>
);

/* ── 11-28 设计稿 · 不限量: 大字「不限量」· 到期前随便用 · 几号到期还有几天; 一个月的日子一格一格 (过去的淡、今天实心) ── */
export const UnlimitedCard: React.FC<{ expiresAt?: number | null; zh: boolean; now?: number }> = ({ expiresAt, zh, now = Date.now() }) => {
  const md2 = (t: number) => { const d = new Date(t); return `${d.getMonth() + 1}/${d.getDate()}`; };
  const days = expiresAt && expiresAt > now ? Math.ceil((expiresAt - now) / DAY) : null;
  const span = 30;
  const start = expiresAt ? expiresAt - span * DAY : null;
  const today = start != null ? Math.floor((now - start) / DAY) : -1;
  return (
    <div className="nx-ul">
      <div className="nx-cr-big"><b>{zh ? '不限量' : 'Unlimited'}</b><span>{zh ? '到期前随便用' : 'No cap until it ends'}<em>{expiresAt ? (zh ? `${md2(expiresAt)} 到期${days != null ? ` · 还有 ${days} 天` : ''}` : `ends ${md2(expiresAt)}${days != null ? ` · ${days}d left` : ''}`) : (zh ? '没给到期日' : 'No end date given')}</em></span></div>
      {start != null && today >= 0 && today < span && (<>
        <div className="nx-ul-days">{Array.from({ length: span }, (_, i) => <i key={i} className={i < today ? 'is-gone' : i === today ? 'is-now' : ''} />)}</div>
        <div className="nx-wc-f"><span>{zh ? `${md2(start)} 开始` : `from ${md2(start)}`}</span><span className="nx-hub-sp" /><span>{zh ? `${md2(expiresAt!)} 到期` : `ends ${md2(expiresAt!)}`}</span></div>
      </>)}
    </div>
  );
};

/* ── 查不到额度: 钥匙泥塑 + 一句原因 + 能做的动作 (填查询 Key / 打开中转站 / 重新登录 / 刷新) ── */
export const QuotaNone: React.FC<{ art: string; title: string; hint?: string; actions: Array<{ label: string; onClick: () => void; pri?: boolean }> }> = ({ art, title, hint, actions }) => (
  <div className="nx-wl-out is-none">
    <img src={art} alt="" draggable={false} />
    <div>
      <b>{title}</b>
      {hint && <span>{hint}</span>}
      {actions.length > 0 && <div>{actions.map((x, i) => (x.pri || i === 0
        ? <button key={x.label} type="button" className="nx-hb-btn2" onClick={x.onClick}>{x.label}</button>
        : <button key={x.label} type="button" className="nx-wl-ghost" onClick={x.onClick}>{x.label}</button>))}</div>}
    </div>
  </div>
);

export const WinCard: React.FC<{
  name: string; kind?: string; sub?: string; usedPercent: number; resetsAt: number | null; minutes: number | null; zh: boolean; estimated?: boolean;
}> = ({ name, kind, sub, usedPercent, resetsAt, minutes, zh, estimated }) => {
  const left = Math.max(0, Math.round(100 - usedPercent));
  const p = winPace({ usedPercent, resetsAt, minutes }, zh);
  const tone = left < 5 ? 'bad' : left < 20 || p.tone === 'warn' ? 'warn' : '';
  const { n, major } = segs(minutes);
  /* 一点没用 = 还没开始计 (有的家第一次用才开窗口, 重置时间是「现在 + 一整窗」, 写出来反而误导) */
  const foot = usedPercent <= 0 ? (zh ? '未开始' : 'not started')
    : [p.elapsedMs > 0 ? (zh ? `已过 ${durText(p.elapsedMs, zh)}` : `${durText(p.elapsedMs, zh)} in`) : '', resetsAt ? resetAt(resetsAt, zh) : ''].filter(Boolean).join(' · ');
  return (
    <div className={`nx-wc${tone ? ` is-${tone}` : ''}`}>
      <div className="nx-wc-h">
        <b>{name}</b>{kind && <span className="nx-wc-kind">{kind}</span>}
        <span className="nx-hub-sp" />
        <b className="nx-wc-n">{estimated ? <small className="est">{zh ? '约' : '~'}</small> : null}{left}<small>%</small></b>
      </div>
      {sub && <div className="nx-wc-sub">{sub}</div>}
      <div className="nx-wc-dual">
        <span>{zh ? '时间' : 'Time'}</span><Track n={n} frac={p.time} major={major} cls="is-t" />
        <span>{zh ? '额度' : 'Used'}</span><Track n={n} frac={p.used} major={major} cls="is-u" />
      </div>
      <div className="nx-wc-f"><span>{foot}</span><span className="nx-hub-sp" />{p.text && <span className={`nx-wc-pace is-${p.tone}`}>{p.text}</span>}</div>
    </div>
  );
};
