/**
 * 用量首页的三块 (11-28 设计稿 · 还原清单 2.1):
 *   ① 总额 + 华夫格 (100 格 = tokens 构成: 缓存命中 / 新输入 / 输出)
 *   ② 平滑堆叠面积 (每天花费, 按家叠: 主力两家各一层, 其余合一层) + 悬停一天的小卡
 *   ③ 排行 (logo · 名字 · 行内走势线 · tokens · 花费), 点一行进那家明细
 * 颜色全走 --hb-c-* (暖纸各家一个色; 黑玻璃各家一档白)。
 */
import React from 'react';
import { HubLogoTile } from './hubControls';

export type DaySeries = { key: string; name: string; logoId: string | null; color: string; days: number[]; usd: number | null; tokens: number };

/** Catmull-Rom → 贝塞尔, 控制点夹在相邻两点之间 (不会冲出基线 / 冲到 0 以下) */
export function smoothPath(p: Array<[number, number]>): string {
  if (!p.length) return '';
  let d = `M${p[0][0].toFixed(1)},${p[0][1].toFixed(1)}`;
  for (let i = 0; i < p.length - 1; i++) {
    const a = p[i - 1] ?? p[i], b = p[i], c = p[i + 1], e = p[i + 2] ?? c;
    const lo = Math.min(b[1], c[1]), hi = Math.max(b[1], c[1]);
    const c1 = [b[0] + (c[0] - a[0]) / 6, Math.min(hi, Math.max(lo, b[1] + (c[1] - a[1]) / 6))];
    const c2 = [c[0] - (e[0] - b[0]) / 6, Math.min(hi, Math.max(lo, c[1] - (e[1] - b[1]) / 6))];
    d += ` C${c1[0].toFixed(1)},${c1[1].toFixed(1)} ${c2[0].toFixed(1)},${c2[1].toFixed(1)} ${c[0].toFixed(1)},${c[1].toFixed(1)}`;
  }
  return d;
}

/** 华夫格: 100 格, 缓存 / 新输入 / 输出按比例 (四舍五入后补齐 100) */
export const Waffle: React.FC<{ cached: number; fresh: number; out: number; zh: boolean; fmt: (n: number) => string }> = ({ cached, fresh, out, zh, fmt }) => {
  const total = Math.max(1, cached + fresh + out);
  let c = Math.round((cached / total) * 100), o = Math.max(out > 0 ? 1 : 0, Math.round((out / total) * 100));
  let n = 100 - c - o; if (n < 0) { c += n; n = 0; }
  const cells = [...Array(c).fill('c'), ...Array(n).fill('n'), ...Array(o).fill('o')];
  const [hot, setHot] = React.useState(false);
  return (
    <div className="nx-uh-waf" onMouseEnter={() => setHot(true)} onMouseLeave={() => setHot(false)}>
      <div className={`nx-uh-waf-g${hot ? ' is-hot' : ''}`} role="img" aria-label={zh ? `缓存命中 ${c}%` : `Cache hit ${c}%`}>{cells.map((k, i) => <i key={i} className={k} />)}</div>
      <div className="nx-uh-waf-k"><span><i className="c" />{zh ? `缓存 ${c}%` : `Cache ${c}%`}</span><span><i className="n" />{zh ? '输入' : 'Input'}</span><span><i className="o" />{zh ? '输出' : 'Output'}</span></div>
      {hot && (
        <div className="nx-uh-tip is-waf">
          <b>{zh ? 'tokens 构成' : 'Token mix'}</b>
          <i className="c" /><span>{zh ? '缓存命中' : 'Cached'}</span><strong>{fmt(cached)}</strong>
          <i className="n" /><span>{zh ? '新输入' : 'Input'}</span><strong>{fmt(fresh)}</strong>
          <i className="o" /><span>{zh ? '输出' : 'Output'}</span><strong>{fmt(out)}</strong>
        </div>
      )}
    </div>
  );
};

/** 平滑堆叠面积: 层 = 前两家 + 其余; 右边留 30 给刻度字; 悬停一天出小卡, 点一天回调 */
export const StackArea: React.FC<{
  series: DaySeries[]; dayLabels: string[]; zh: boolean; money: (v: number) => string;
  focus?: string | null; onPickDay?: (i: number) => void; picked?: number | null;
  /** 对比上一段: 每天的总数, 画一条虚线 (不叠) */
  prev?: number[] | null;
  /** 按小时画今天时: 现在几点 (之后留白) */
  now?: number | null;
}> = ({ series, dayLabels, zh, money, focus, onPickDay, picked, prev, now }) => {
  const W = 384, H = 112, PW = W - 30, top = 8, base = H - 2;
  const n = dayLabels.length;
  const layers = React.useMemo(() => {
    const main = series.slice(0, 2);
    const rest = series.slice(2);
    const restDays = Array.from({ length: n }, (_, i) => rest.reduce((s, x) => s + (x.days[i] ?? 0), 0));
    return [...main, ...(rest.length ? [{ key: '__rest', name: zh ? '其他' : 'Others', logoId: null, color: 'var(--hb-c-rest)', days: restDays, usd: null, tokens: 0 }] : [])];
  }, [series, n, zh]);
  /* 悬停的那家不在前两层 → 高亮「其他」那层 (不然整张图都变淡) */
  if (focus && !layers.some((l) => l.key === focus) && layers.some((l) => l.key === '__rest')) focus = '__rest';
  const tot = Array.from({ length: n }, (_, i) => layers.reduce((s, l) => s + (l.days[i] ?? 0), 0));
  const max = Math.max(1e-9, ...tot, ...(prev ?? [])) * 1.08;
  const sx = (i: number) => (n <= 1 ? PW / 2 : (i / (n - 1)) * PW), sy = (v: number) => base - (v / max) * (base - top);
  const step = Math.pow(10, Math.floor(Math.log10(max / 3)));
  const grid = [1, 2, 3].map((k) => k * Math.ceil(max / 4 / step) * step).filter((v) => v < max);
  const [hi, setHi] = React.useState<number | null>(null);
  const ref = React.useRef<SVGSVGElement>(null);
  let acc = Array(n).fill(0) as number[];
  const shapes = layers.map((l) => {
    const lower = acc.slice(); acc = acc.map((x, i) => x + (l.days[i] ?? 0));
    const up = smoothPath(acc.map((y, i) => [sx(i), sy(y)] as [number, number]));
    const lo = smoothPath(lower.map((y, i) => [sx(i), sy(y)] as [number, number]).reverse()).replace(/^M/, 'L');
    return { l, up, area: `${up} ${lo} Z` };
  });
  const move = (e: React.MouseEvent) => {
    const r = ref.current?.getBoundingClientRect(); if (!r) return;
    const x = ((e.clientX - r.left) / r.width) * W;
    setHi(Math.max(0, Math.min(n - 1, Math.round((x / PW) * (n - 1)))));
  };
  const mark = picked ?? hi;
  return (
    <div className="nx-uh-chart">
      <svg ref={ref} viewBox={`0 0 ${W} ${H}`} width="100%" height={H} preserveAspectRatio="none" onMouseMove={move} onMouseLeave={() => setHi(null)}
        onClick={() => { if (hi != null && onPickDay) onPickDay(hi); }} role="img" aria-label={zh ? '每天花费' : 'Daily spend'}>
        <defs>{shapes.map(({ l }) => (
          <linearGradient key={l.key} id={`uh-g-${l.key}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor={l.color} stopOpacity={focus === l.key ? 0.7 : 0.42} /><stop offset="1" stopColor={l.color} stopOpacity={0.05} />
          </linearGradient>
        ))}</defs>
        {grid.map((v) => (<g key={v}><line x1={0} x2={W} y1={sy(v)} y2={sy(v)} className="gl" /><text x={W} y={sy(v) - 3} textAnchor="end" className="gt">{money(v)}</text></g>))}
        {shapes.map(({ l, up, area }) => (
          <g key={l.key} opacity={focus && focus !== l.key ? 0.22 : 1} className="lay">
            <path d={area} fill={`url(#uh-g-${l.key})`} />
            <path d={up} fill="none" stroke={l.color} strokeWidth={focus === l.key ? 2 : l === layers[0] ? 1.5 : 1} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
          </g>
        ))}
        {mark != null && (
          <g>
            {picked != null && <rect x={sx(mark) - PW / (n - 1) / 2} y={top - 6} width={PW / Math.max(1, n - 1)} height={base - top + 6} className="pick" rx={2} />}
            <line x1={sx(mark)} x2={sx(mark)} y1={top - 6} y2={base} className={picked != null ? 'mk is-pick' : 'mk'} vectorEffect="non-scaling-stroke" />
            <circle cx={sx(mark)} cy={sy(tot[mark])} r={3.5} className="dot" vectorEffect="non-scaling-stroke" />
          </g>
        )}
        {prev && prev.length > 1 && (
          <path d={smoothPath(prev.slice(-n).map((v, i, a) => [a.length <= 1 ? 0 : (i / (a.length - 1)) * PW, sy(v)] as [number, number]))} className="prev" fill="none" vectorEffect="non-scaling-stroke" />
        )}
        {now != null && n > 1 && (
          <g>
            <rect x={sx(Math.min(n - 1, now))} y={top - 4} width={Math.max(0, PW - sx(Math.min(n - 1, now)))} height={base - top + 4} className="after" rx={3} />
            <line x1={sx(Math.min(n - 1, now))} x2={sx(Math.min(n - 1, now))} y1={top - 6} y2={base} className="mk is-pick" vectorEffect="non-scaling-stroke" />
            <text x={sx(Math.min(n - 1, now)) + 6} y={top + 6} className="nowt">{zh ? '现在' : 'Now'} {String(Math.floor(now)).padStart(2, '0')}:{String(Math.round((now % 1) * 60)).padStart(2, '0')}</text>
          </g>
        )}
        <line x1={0} x2={PW} y1={base} y2={base} className="base" vectorEffect="non-scaling-stroke" />
      </svg>
      {hi != null && picked == null && (
        <div className="nx-uh-tip" style={{ left: `${Math.min(62, Math.max(0, (sx(hi) / W) * 100 - 18))}%` }}>
          <b>{dayLabels[hi]}<em>{money(tot[hi])}</em></b>
          {layers.filter((l) => (l.days[hi] ?? 0) > 0).map((l) => (<React.Fragment key={l.key}><i style={{ background: l.color }} /><span>{l.name}</span><strong>{money(l.days[hi])}</strong></React.Fragment>))}
          {onPickDay && <small>{zh ? '只看当天' : 'Click to focus this day'}</small>}
        </div>
      )}
    </div>
  );
};

/** 行内走势线 (72 × 20) */
export const Spark: React.FC<{ days: number[]; color: string; mark?: number | null }> = ({ days, color, mark }) => {
  const W = 72, H = 20, m = Math.max(1e-9, ...days);
  const pts = days.map((y, i) => [days.length <= 1 ? W : (i / (days.length - 1)) * W, H - 2 - (y / m) * (H - 5)] as [number, number]);
  const d = smoothPath(pts);
  return (
    <svg width={W} height={H} className="nx-uh-spk" aria-hidden>
      <path d={`${d} L${W},${H} L0,${H} Z`} fill={color} opacity={0.16} />
      <path d={d} fill="none" stroke={color} strokeWidth={1.2} strokeLinejoin="round" />
      {mark != null && pts[mark] ? (<><line x1={pts[mark][0]} x2={pts[mark][0]} y1={0} y2={H} className="mk" /><circle cx={pts[mark][0]} cy={pts[mark][1]} r={2} className="mkd" /></>)
        : pts.length ? <circle cx={pts[pts.length - 1][0]} cy={pts[pts.length - 1][1]} r={1.8} fill={color} /> : null}
    </svg>
  );
};

/** 排行: 列头可点 (花费 / tokens), 悬停一行回调 (图里那层高亮), 点一行进那家 */
export const RankTable: React.FC<{
  rows: DaySeries[]; zh: boolean; money: (v: number | null) => string; tok: (n: number) => string;
  sort: 'usd' | 'tokens'; onSort: (s: 'usd' | 'tokens') => void; onHover: (k: string | null) => void; onOpen: (k: string) => void;
  colLabel: string; mark?: number | null; valueFor?: (r: DaySeries) => { usd: number | null; tokens: number };
  /** 第一列的列头 (默认 Agent) / 名字用等宽 (模型名) */
  head?: string; mono?: boolean;
}> = ({ rows, zh, money, tok, sort, onSort, onHover, onOpen, colLabel, mark, valueFor, head, mono }) => {
  const [hov, setHov] = React.useState<string | null>(null);
  return (
    <div className="nx-uh-rank" onMouseLeave={() => { setHov(null); onHover(null); }}>
      <div className="nx-uh-rk-h">
        <span /><span>{head ?? 'Agent'}</span><span>{colLabel}</span>
        <button type="button" className={sort === 'tokens' ? 'is-on' : ''} onClick={() => onSort('tokens')}>tokens{sort === 'tokens' ? ' ↓' : ''}</button>
        <button type="button" className={sort === 'usd' ? 'is-on' : ''} onClick={() => onSort('usd')}>{zh ? '花费' : 'Spend'}{sort === 'usd' ? ' ↓' : ''}</button>
      </div>
      <div className="nx-hb-plate">
        {rows.map((r) => {
          const v = valueFor ? valueFor(r) : { usd: r.usd, tokens: r.tokens };
          const dim = hov && hov !== r.key;
          return (
            <button key={r.key} type="button" className={`nx-uh-rk${hov === r.key ? ' is-hov' : ''}${dim ? ' is-dim' : ''}`}
              onMouseEnter={() => { setHov(r.key); onHover(r.key); }} onClick={() => onOpen(r.key)}>
              {r.logoId ? <HubLogoTile id={r.logoId} size={22} /> : <i className="nx-uh-dot" style={{ background: r.color }} />}
              <span className={`n${mono ? ' mono' : ''}`} title={r.name}>{r.name}</span>
              {r.days.length ? <Spark days={r.days} color={r.color} mark={mark} /> : <span />}
              <span className="t">{v.tokens > 0 ? tok(v.tokens) : '—'}</span>
              <span className={`m${(v.usd ?? 0) <= 0 ? ' no' : (v.usd ?? 0) < 1 ? ' lo' : ''}`}>{(v.usd ?? 0) > 0 ? money(v.usd) : '—'}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
};
