
import React from 'react';
import { createPortal } from 'react-dom';
import { hubLogo, HUB_NAME } from '../../agentHub/hubLogos';
import neoxMark from '../../../assets/brand/mark-ring-96.webp';
import { DASH, fmtMs, formatTokens, NEOX_ACCOUNT, type RunRow } from './directorUsageFormat';
import { DirectorRunDetail } from './DirectorRunDetail';
import { usePersistedState, oneOf } from './usePersistedState';
/* 自己带样式: 在 Agent Hub 详情页的「用量」里单独打开时, 外面的用量总览 (原本带这份样式) 可能还没加载过 */
import './director-usage.css';
import { HubRangePicker } from './HubRangePicker';
import { isRange, rangeLabel, rangeQuery, type UsageRange } from './hubRange';

type Bucket = { key: string; cached: number; fresh: number; output: number; usd: number | null; runs: number };
type Breakdown = { daily: Bucket[]; byModel: Bucket[]; byWorkspace: Bucket[]; byAccount: Bucket[]; placeholder: boolean };
type Resp = { runs: RunRow[]; runsTotal?: number; breakdown?: Breakdown; progress?: { done: boolean } | null };
type Api = { directorUsage?: (o: Record<string, unknown>) => Promise<Resp> };
const api = (): Api => ((window as unknown as { neox?: Api }).neox ?? {});

const VENDOR_HUB: Record<string, string> = { codex: 'codex', claude: 'claude_code', antigravity: 'antigravity', kimi: 'kimi_code', opencode: 'opencode', pi: 'pi' };
const fmtUsd = (u: number | null) => (u == null ? DASH : u >= 100 ? `$${Math.round(u).toLocaleString()}` : `$${u.toFixed(u >= 10 ? 1 : 2)}`);
const tot = (b: Bucket) => b.cached + b.fresh + b.output;
/** O-13 柱子画哪个指标: 花费 / 总 token / 输入 (不含缓存) / 输出 / 缓存读 / 次数 */
export type Metric = 'usd' | 'tok' | 'in' | 'out' | 'cache' | 'runs';
const METRICS: Metric[] = ['usd', 'tok', 'in', 'out', 'cache', 'runs'];
const metricVal = (m: Metric, b: Bucket) => (m === 'usd' ? b.usd ?? 0 : m === 'tok' ? tot(b) : m === 'in' ? b.fresh : m === 'out' ? b.output : m === 'cache' ? b.cached : b.runs);
const metricFmt = (m: Metric, v: number | null, zh: boolean) => (m === 'usd' ? fmtUsd(v) : m === 'runs' ? `${v ?? 0}${zh ? ' 次' : ''}` : formatTokens(v ?? 0, zh));
const metricName = (m: Metric, zh: boolean) => ({ usd: zh ? '花费' : 'Cost', tok: 'Token', in: zh ? '输入' : 'Input', out: zh ? '输出' : 'Output', cache: zh ? '缓存读' : 'Cache read', runs: zh ? '次数' : 'Runs' })[m];
const METRIC_CLASS: Record<Metric, string> = { usd: 'is-usd', tok: '', in: 'is-fresh', out: 'is-out', cache: 'is-cached', runs: 'is-usd' };
const fmtClock = (t: number) => { const d = new Date(t); return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
const PAGE = 10;
const RANK_ROWS = 5;

export const UsageLogo: React.FC<{ vendor: string | null; account?: string | null; size?: number }> = ({ vendor, account, size = 20 }) => {
  if (account === NEOX_ACCOUNT) return <img className="nx-du-logo is-neox" src={neoxMark} width={size} height={size} alt="" draggable={false} />;
  /* M-01 只有本机一份的几家: 账号 = agent:<id> */
  const id = vendor ? VENDOR_HUB[vendor] ?? vendor : account?.startsWith('agent:') ? account.slice(6) : '';
  const src = hubLogo(id);
  return src ? <img className="nx-du-logo" src={src} width={size} height={size} alt="" draggable={false} data-hub-logo={id} /> : <i className="nx-du-logo is-blank" style={{ width: size, height: size }} />;
};

/** tokens 分段条 (明细行用) */
const TokenBar: React.FC<{ r: RunRow; max: number; zh: boolean }> = ({ r, max, zh }) => {
  const cached = r.cachedInput ?? 0;
  const fresh = Math.max(0, (r.input ?? 0) - cached);
  const out = r.output ?? 0;
  if (r.input == null && r.output == null) return <span className="nx-du-tbar is-none">{DASH}</span>;
  const w = (n: number) => `${(n / Math.max(1, max)) * 100}%`;
  return (
    <span className="nx-du-tbar" title={`${zh ? '缓存' : 'cached'} ${formatTokens(cached, zh)} · ${zh ? '新输入' : 'input'} ${formatTokens(fresh, zh)} · ${zh ? '输出' : 'output'} ${formatTokens(out, zh)}`}>
      <i className="is-cached" style={{ width: w(cached) }} /><i className="is-fresh" style={{ width: w(fresh) }} /><i className="is-out" style={{ width: w(out) }} />
      <em>{formatTokens(cached + fresh + out, zh)}</em>
    </span>
  );
};

/** 明细列表 (总览页和详情页共用): 一行一次 / 一个会话, 点开看分项; 分页由外面给 */
export const RunList: React.FC<{ runs: RunRow[]; zh: boolean; page: number; pages: number; total: number; onPage: (p: number) => void; title: React.ReactNode }> = ({ runs, zh, page, pages, total, onPage, title }) => {
  const [open, setOpen] = React.useState<string | null>(null);
  React.useEffect(() => { setOpen(null); }, [page]);
  const max = Math.max(1, ...runs.map((r) => (r.input ?? 0) + (r.output ?? 0)));
  if (!runs.length) return null;
  return (
    <section className="nx-du-runbox">
      <header>
        <b>{title}</b>
        <em className="nx-du-runbox-n">{total.toLocaleString()}</em>
        <span className="nx-du-pager">
          <button type="button" disabled={page === 0} onClick={() => onPage(page - 1)} aria-label={zh ? '上一页' : 'Previous'}><svg viewBox="0 0 10 10" width="10" height="10" aria-hidden><path d="M6.5 2 3.5 5l3 3" /></svg></button>
          <em>{page + 1} / {pages}</em>
          <button type="button" disabled={page >= pages - 1} onClick={() => onPage(page + 1)} aria-label={zh ? '下一页' : 'Next'}><svg viewBox="0 0 10 10" width="10" height="10" aria-hidden><path d="M3.5 2 6.5 5l-3 3" /></svg></button>
        </span>
      </header>
      <ol className="nx-du-runs" key={page}>
        {runs.map((r) => {
          const isOpen = open === r.id;
          return (
            <li key={r.id} className={`${r.ok ? '' : 'is-bad'}${isOpen ? ' is-open' : ''}`}>
              <button type="button" className="nx-du-run" aria-expanded={isOpen} title={r.error ?? undefined} onClick={() => setOpen(isOpen ? null : r.id)}>
                <time>{fmtClock(r.at)}</time>
                <UsageLogo vendor={r.vendor} account={r.accountId} size={14} />
                <span className="nx-du-model">{r.model ?? (r.accountId === NEOX_ACCOUNT ? 'Mevrel' : DASH)}</span>
                <TokenBar r={r} max={max} zh={zh} />
                <span className="nx-du-num is-ttft" title={zh ? "首字时间" : "Time to first token"}>{fmtMs(r.ttftMs)}</span>
                <span className="nx-du-num is-tps" title={zh ? "生成速度" : "Decode speed"}>{r.decodeTokPerSec == null ? DASH : Math.round(r.decodeTokPerSec)}</span>
                <span className="nx-du-num" title={zh ? '总耗时' : 'Duration'}>{fmtMs(r.durationMs)}</span>
                <svg className="nx-du-chev" viewBox="0 0 10 10" width="10" height="10" aria-hidden><path d="M3.5 2 6.5 5l-3 3" /></svg>
              </button>
              {isOpen && <DirectorRunDetail r={r} zh={zh} />}
            </li>
          );
        })}
      </ol>
    </section>
  );
};

/** 按周合并 (周一开头) */
function toWeeks(daily: Bucket[]): Bucket[] {
  const m = new Map<string, Bucket>();
  for (const d of daily) {
    const t = new Date(`${d.key}T00:00:00`);
    const dow = (t.getDay() + 6) % 7;
    t.setDate(t.getDate() - dow);
    const k = `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
    const b = m.get(k) ?? { key: k, cached: 0, fresh: 0, output: 0, usd: null, runs: 0 };
    b.cached += d.cached; b.fresh += d.fresh; b.output += d.output; b.runs += d.runs;
    if (d.usd != null) b.usd = (b.usd ?? 0) + d.usd;
    m.set(k, b);
  }
  return [...m.values()];
}

const dayLabel = (k: string) => { const [, m, d] = k.split('-'); return `${Number(m)}/${Number(d)}`; };
/** 按周的标签写成区间 (10/26–11/1), 一眼看出是一周不是一天 (11-26 用户看按周以为 30 天只有 5 天) */
const weekLabel = (k: string) => { const t = new Date(`${k}T00:00:00`); const e = new Date(t); e.setDate(e.getDate() + 6); return `${t.getMonth() + 1}/${t.getDate()}–${e.getMonth() + 1}/${e.getDate()}`; };

/** 柱状图: 每根可悬停 (日期 · 花费 · tokens · 次数), 按天时可点 → 当天页 */
const Bars: React.FC<{ buckets: Bucket[]; metric: Metric; unit: 'day' | 'week'; zh: boolean; onPick?: (day: string) => void }> = ({ buckets, metric, unit, zh, onPick }) => {
  const [hi, setHi] = React.useState<number | null>(null);
  const val = (b: Bucket) => metricVal(metric, b);
  const max = Math.max(...buckets.map(val), 0) || 1;
  const today = (() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; })();
  const label = unit === 'week' ? weekLabel : dayLabel;
  const every = unit === 'week' ? 1 : Math.ceil(buckets.length / 8);
  const h = hi != null ? buckets[hi] : null;
  const clickable = unit === 'day' && !!onPick;
  /* 整段都是 0: 别画一个孤零零的「1」刻度和空柱子, 照实说没用过 */
  if (!buckets.some((b) => val(b) > 0)) {
    return <div className={`nx-dua-chart is-${unit} is-empty`}><span>{zh ? '这段时间没用过' : 'No usage in this range'}</span></div>;
  }
  return (
    <div className={`nx-dua-chart is-${unit}`}>
      <div className="nx-dua-chart-hd">
        <b>{metricFmt(metric, max, zh)}</b>
      </div>
      {/* 11-28 设计稿: 悬停一天 = 柱子上方一张小卡 (日期 周几 · 花费 | 缓存命中 / 新输入 / 输出 / 运行 | 点开看当天) */}
      {h && hi != null && (
        <div className="nx-dua-tip" style={{ left: `${((hi + 0.5) / buckets.length) * 100}%` }} data-edge={hi < buckets.length * 0.2 ? 'l' : hi > buckets.length * 0.8 ? 'r' : undefined}>
          <div className="nx-dua-tip-h"><b>{unit === 'week' ? label(h.key) : `${label(h.key)} ${zh ? `周${'日一二三四五六'[new Date(`${h.key}T00:00:00`).getDay()]}` : ''}`}</b><em>{fmtUsd(h.usd)}</em></div>
          <span>{zh ? '缓存命中' : 'Cached'}</span><b>{formatTokens(h.cached, zh)}</b>
          <span>{zh ? '新输入' : 'Input'}</span><b>{formatTokens(h.fresh, zh)}</b>
          <span>{zh ? '输出' : 'Output'}</span><b>{formatTokens(h.output, zh)}</b>
          <span>{zh ? '运行' : 'Runs'}</span><b>{h.runs}{zh ? ' 次' : ''}</b>
          {clickable && h.runs > 0 && <small>{zh ? '点开看当天 ›' : 'Open day ›'}</small>}
        </div>
      )}
      <div className="nx-dua-bars" onMouseLeave={() => setHi(null)}>
        {buckets.map((b, i) => {
          const v = val(b);
          const hgt = (v / max) * 100;
          const isToday = unit === 'day' && b.key === today;
          const can = clickable && b.runs > 0;
          return (
            <div key={b.key} className={`nx-dua-col${hi === i ? ' is-hi' : ''}${isToday ? ' is-today' : ''}${can ? ' is-click' : ''}`}
              onMouseEnter={() => setHi(i)} onClick={can ? () => onPick!(b.key) : undefined}
              role={can ? 'button' : undefined} tabIndex={can ? 0 : undefined} aria-label={can ? `${label(b.key)} ${fmtUsd(b.usd)}` : undefined}
              onKeyDown={can ? (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onPick!(b.key); } } : undefined}>
              {unit === 'week' && v > 0 && <span className="nx-dua-v">{metricFmt(metric, v, zh)}</span>}
              <div className="nx-dua-stack" style={{ height: `${Math.max(v > 0 ? 2 : 0, hgt)}%`, animationDelay: `${i * 12}ms` }}>
                {metric !== 'tok'
                  ? <i className={METRIC_CLASS[metric]} style={{ flexGrow: 1 }} />
                  : <>
                    {b.output > 0 && <i className="is-out" style={{ flexGrow: b.output }} />}
                    {b.fresh > 0 && <i className="is-fresh" style={{ flexGrow: b.fresh }} />}
                    {b.cached > 0 && <i className="is-cached" style={{ flexGrow: b.cached }} />}
                  </>}
              </div>
              {/* 最后一根总标, 但离上一个标签太近 (半个间隔内) 时上一个让掉 —— 不叠字 */}
              <span className="nx-dua-x">{(i % every === 0 && !(buckets.length - 1 - i < every / 2 && i !== buckets.length - 1)) || i === buckets.length - 1 ? label(b.key) : ''}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
};

/** 一列排行: 一行一根横条 (按花费, 没价目按 tokens); 给了 onPick 就整行可点 → 下钻页。超过 8 行可展开 */
const Rank: React.FC<{ title: string; icon: React.ReactNode; rows: Bucket[]; zh: boolean; name?: (k: string) => React.ReactNode; tip?: (k: string) => string; onPick?: (k: string) => void }> = ({ title, icon, rows, zh, name, tip, onPick }) => {
  const [pg, setPg] = React.useState(0);
  React.useEffect(() => { setPg(0); }, [rows.length]);
  if (!rows.length) return null;
  const byUsd = rows.some((r) => (r.usd ?? 0) > 0);
  const v = (r: Bucket) => (byUsd ? r.usd ?? 0 : tot(r));
  const max = Math.max(...rows.map(v), 0) || 1;
  const pages = Math.ceil(rows.length / RANK_ROWS);
  const shown = rows.slice(pg * RANK_ROWS, pg * RANK_ROWS + RANK_ROWS);
  return (
    <section className="nx-dua-rank">
      <header>
        {icon}<b>{title}</b>
        {pages > 1
          ? (
            <span className="nx-du-pager nx-dua-rank-pager">
              <button type="button" disabled={pg === 0} onClick={() => setPg(pg - 1)} aria-label={zh ? '上一页' : 'Previous'}><svg viewBox="0 0 10 10" width="9" height="9" aria-hidden><path d="M6.5 2 3.5 5l3 3" /></svg></button>
              <em>{pg + 1}/{pages}</em>
              <button type="button" disabled={pg >= pages - 1} onClick={() => setPg(pg + 1)} aria-label={zh ? '下一页' : 'Next'}><svg viewBox="0 0 10 10" width="9" height="9" aria-hidden><path d="M3.5 2 6.5 5l-3 3" /></svg></button>
            </span>
          )
          : <em>{rows.length}</em>}
      </header>
      <ol key={pg}>
        {shown.map((r) => {
          const body = (<>
            <span className="nx-dua-rank-n">{name ? name(r.key) : r.key}</span>
            <span className="nx-dua-rank-bar"><i style={{ transform: `scaleX(${v(r) / max})` }} /></span>
            <b>{byUsd ? fmtUsd(r.usd) : formatTokens(tot(r), zh)}</b>
            {onPick && <svg className="nx-dua-rank-go" viewBox="0 0 10 10" width="9" height="9" aria-hidden><path d="M3.5 2 6.5 5l-3 3" /></svg>}
          </>);
          return (
            <li key={r.key} title={tip?.(r.key) ?? r.key}>
              {onPick ? <button type="button" onClick={() => onPick(r.key)}>{body}</button> : body}
            </li>
          );
        })}
        {Array.from({ length: RANK_ROWS - shown.length }, (_, i) => <li key={`pad${i}`} className="is-pad" aria-hidden />)}
      </ol>
    </section>
  );
};

/** 分享卡弹窗: 主进程离屏渲染 → 预览 → 复制 / 保存 / 分享到 X (界面沿用回复分享卡那套浮动工具条) */
const UsageShare: React.FC<{ req: Record<string, unknown>; zh: boolean; onClose: () => void }> = ({ req, zh, onClose }) => {
  type N = { renderUsageShareCard?: (r: unknown) => Promise<{ ok: boolean; dataUrl?: string; error?: string }>; copyShareCard?: (d: string) => Promise<{ ok: boolean }>; saveShareCard?: (d: string) => Promise<{ ok: boolean; error?: string }>; shareCardToX?: (d: string, t?: string) => Promise<{ ok: boolean }> };
  const n = (window as unknown as { neox?: N }).neox ?? {};
  const [theme, setTheme] = React.useState<'dark' | 'light'>(() => (document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark'));
  const [img, setImg] = React.useState<string | null>(null);
  const [err, setErr] = React.useState<string | null>(null);
  const [toast, setToast] = React.useState<string | null>(null);
  React.useEffect(() => {
    let live = true; setImg(null); setErr(null);
    void n.renderUsageShareCard?.({ ...req, theme, zh }).then((r) => { if (!live) return; if (r?.ok && r.dataUrl) setImg(r.dataUrl); else setErr(r?.error ?? 'RENDER_FAILED'); }).catch((e) => live && setErr(String(e?.message ?? e)));
    return () => { live = false; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [theme]);
  React.useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } }; window.addEventListener('keydown', k, true); return () => window.removeEventListener('keydown', k, true); }, [onClose]);
  const flash = (m: string) => { setToast(m); window.setTimeout(() => setToast(null), 1600); };
  return createPortal(
    <div className="atl-share-mask" onClick={onClose} role="dialog" aria-modal="true" aria-label={zh ? '分享用量' : 'Share usage'}>
      <div className="atl-share-panel" onClick={(e) => e.stopPropagation()}>
        <button type="button" className="atl-share-x" onClick={onClose} aria-label={zh ? '关闭' : 'Close'}>
          <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden><path d="M4 4l8 8M12 4l-8 8" /></svg>
        </button>
        <div className="atl-share-preview">
          {!img && !err && <div className="atl-share-hint">{zh ? '正在生成卡片…' : 'Rendering card…'}</div>}
          {err && <div className="atl-share-hint atl-share-hint--err">{zh ? '生成失败：' : 'Failed: '}{err}</div>}
          {img && <img src={img} alt="" className="atl-share-img" />}
        </div>
        <div className="atl-share-bar">
          <div className="atl-share-themes" role="group">
            {(['dark', 'light'] as const).map((t) => <button key={t} type="button" className={`atl-share-theme${theme === t ? ' is-on' : ''}`} onClick={() => setTheme(t)}>{t === 'dark' ? (zh ? '深色' : 'Dark') : (zh ? '浅色' : 'Light')}</button>)}
          </div>
          <span className="atl-share-bar__sep" aria-hidden />
          <button type="button" className="atl-share-btn" disabled={!img} onClick={async () => { const r = await n.shareCardToX?.(img!); flash(r?.ok ? (zh ? '图已复制, 在 X 里粘贴' : 'Copied — paste in X') : (zh ? '打开 X 失败' : 'Failed')); }}>
            <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden><path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" /></svg>
            {zh ? '分享到 X' : 'Share to X'}
          </button>
          <button type="button" className="atl-share-btn" disabled={!img} onClick={async () => { const r = await n.saveShareCard?.(img!); if (r?.error !== 'CANCELED') flash(r?.ok ? (zh ? '已保存' : 'Saved') : (zh ? '保存失败' : 'Save failed')); }}>{zh ? '保存 PNG' : 'Save PNG'}</button>
          <button type="button" className="atl-share-btn atl-share-btn--primary" disabled={!img} onClick={async () => { const r = await n.copyShareCard?.(img!); flash(r?.ok ? (zh ? '已复制图片' : 'Image copied') : (zh ? '复制失败' : 'Copy failed')); }}>{zh ? '复制图片' : 'Copy image'}</button>
        </div>
        {toast && <div className="atl-share-toast" role="status">{toast}</div>}
      </div>
    </div>,
    document.body,
  );
};

/** 分享卡要的 logo (转 data URL: 离屏页加载不了应用资源) 和标签 (Max 订阅 / API Key / BYOK / N 个账号) */
async function shareExtras(vendor: string | null, accountIds: string[], zh: boolean): Promise<{ logo: string | null; tags: string[] }> {
  const id = vendor ? VENDOR_HUB[vendor] ?? vendor : null;
  const src = accountIds[0] === NEOX_ACCOUNT ? neoxMark : id ? hubLogo(id) : null;
  let logo: string | null = null;
  if (src) {
    try {
      const blob = await (await fetch(src)).blob();
      logo = await new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = rej; r.readAsDataURL(blob); });
    } catch { logo = null; }
  }
  const tags: string[] = [];
  if (accountIds[0] === NEOX_ACCOUNT) tags.push('BYOK');
  else if (id) {
    type Row = { plan: string | null; authKind: string; loggedIn: string };
    const fn = (window as unknown as { neox?: { directorAccounts?: (r: { agent: string }) => Promise<{ accounts?: Row[] }> } }).neox?.directorAccounts;
    const rows = (await fn?.({ agent: id }).catch(() => null))?.accounts ?? [];
    const sub = rows.find((r) => r.authKind === 'subscription');
    const PLAN: Record<string, string> = { max: 'Max', pro: 'Pro', plus: 'Plus', team: 'Team', enterprise: 'Enterprise', free: 'Free', prolite: 'Pro Lite' };
    if (sub) tags.push(`${sub.plan ? `${PLAN[sub.plan.toLowerCase()] ?? sub.plan} ` : ''}${zh ? '官方订阅' : 'subscription'}`);
    else if (rows.some((r) => r.authKind === 'apiKey')) tags.push('API Key');
    if (accountIds.length > 1) tags.push(zh ? `${accountIds.length} 个账号` : `${accountIds.length} accounts`);
  }
  return { logo, tags };
}

export const ShareIcon = () => <svg viewBox="0 0 14 14" width="13" height="13" aria-hidden><path d="M7 1.8v7.4M4.2 4.6 7 1.8l2.8 2.8M2.5 7.5v4h9v-4" /></svg>;
export { UsageShare };

type Drill = { kind: 'day' | 'model' | 'workspace'; value: string };
const ICON = {
  model: <svg viewBox="0 0 14 14" width="13" height="13" aria-hidden><path d="M7 1.5 12 4.2v5.6L7 12.5 2 9.8V4.2z M2 4.2 7 7l5-2.8M7 7v5.5" /></svg>,
  workspace: <svg viewBox="0 0 14 14" width="13" height="13" aria-hidden><path d="M1.8 3.5h3.6l1.2 1.4h5.6v6.6H1.8z" /></svg>,
  account: <svg viewBox="0 0 14 14" width="13" height="13" aria-hidden><circle cx="7" cy="5" r="2.4" /><path d="M2.5 12c.6-2.3 2.4-3.6 4.5-3.6s3.9 1.3 4.5 3.6" /></svg>,
  day: <svg viewBox="0 0 14 14" width="13" height="13" aria-hidden><rect x="2" y="2.8" width="10" height="9.2" rx="1.6" /><path d="M2 5.8h10M5 1.6v2.4M9 1.6v2.4" /></svg>,
};
const base = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;

const FunnelIcon = <svg viewBox="0 0 14 14" width="13" height="13" aria-hidden><path d="M2 3h10L8.2 7.6V11L5.8 12V7.6z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" /></svg>;
const UsageFilter: React.FC<{
  zh: boolean; metric: Metric; setMetric: (m: Metric) => void; bd: Breakdown | null;
  stack: Drill[]; push: (d: Drill) => void; clear: () => void;
  account: string | null; setAccount: (a: string | null) => void;
}> = ({ zh, metric, setMetric, bd, stack, push, clear, account, setAccount }) => {
  const [open, setOpen] = React.useState(false);
  const t = React.useRef<number | null>(null);
  const enter = () => { if (t.current) window.clearTimeout(t.current); setOpen(true); };
  const leave = () => { t.current = window.setTimeout(() => setOpen(false), 200); };
  const active = stack.filter((d) => d.kind !== 'day').length + (account ? 1 : 0);
  const chip = (on: boolean, label: React.ReactNode, onClick: () => void, key: string, title?: string) => (
    <button key={key} type="button" className={`nx-duf-chip${on ? ' is-on' : ''}`} onClick={onClick} title={title}>{label}</button>
  );
  const sel = (k: Drill['kind']) => stack.find((d) => d.kind === k)?.value;
  return (
    <div className="nx-duf" onMouseEnter={enter} onMouseLeave={leave}>
      {/* 11-28 设计稿: 只留漏斗图标 (有条件带数), 跟用量首页一样 */}
      <button type="button" className={`nx-duf-btn is-icon${active ? ' is-active' : ''}`} aria-expanded={open} aria-label={zh ? '筛选' : 'Filter'} title={zh ? '筛选' : 'Filter'} onClick={() => setOpen(!open)}>
        {FunnelIcon}{active > 0 && <em>{active}</em>}
      </button>
      {open && (
        <div className="nx-duf-panel" role="dialog">
          <section><h4>{zh ? '指标' : 'Metric'}</h4><div>{METRICS.map((m) => chip(metric === m, metricName(m, zh), () => setMetric(m), m))}</div></section>
          {bd && bd.byModel.length > 0 && (
            <section><h4>{ICON.model}{zh ? '模型' : 'Model'}</h4><div>{bd.byModel.slice(0, 8).map((r) => chip(sel('model') === r.key, r.key, () => push({ kind: 'model', value: r.key }), r.key))}</div></section>
          )}
          {bd && bd.byWorkspace.length > 0 && (
            <section><h4>{ICON.workspace}{zh ? '工作区' : 'Workspace'}</h4><div>{bd.byWorkspace.slice(0, 6).map((r) => chip(sel('workspace') === r.key, base(r.key), () => push({ kind: 'workspace', value: r.key }), r.key, r.key))}</div></section>
          )}
          {bd && bd.byAccount.length > 1 && (
            <section><h4>{ICON.account}{zh ? '账号' : 'Account'}</h4><div>
              {chip(!account, zh ? '全部' : 'All', () => setAccount(null), '__all')}
              {bd.byAccount.map((r) => chip(account === r.key, r.key.replace(/^[^:]+:/, '').replace(/^~\//, ''), () => setAccount(r.key), r.key, r.key))}
            </div></section>
          )}
          {active > 0 && <button type="button" className="nx-duf-clear" onClick={() => { clear(); setAccount(null); }}>{zh ? '清除筛选' : 'Clear filters'}</button>}
        </div>
      )}
    </div>
  );
};

export const DirectorUsageAgentPage: React.FC<{
  vendor: string | null; accountIds: string[]; name: string; source: 'local' | 'neox'; zh: boolean; onBack?: () => void;
  /** 嵌在 Agent Hub 详情页的「用量」页签里: 顶层没有返回键 (下钻后才有) */
  embedded?: boolean;
  /** H-01 从外面点了某一天 (Agent Hub 概览的 7 天柱): 直接下钻到那天; n 变了就再跳一次 */
  jumpDay?: { day: string; n: number } | null;
}> = ({ vendor, accountIds, name, source, zh, onBack, embedded, jumpDay }) => {
  /* 11-28 设计稿: 跟用量首页同一个时间范围选择 (预设 + 日历自选), 不再只有 7 / 30 / 90 */
  const [range, setRange] = usePersistedState<UsageRange>('usage:agent-range', { preset: '30d' }, isRange);
  const rq = rangeQuery(range);
  const days = rq.days;
  const [unit, setUnit] = usePersistedState<'day' | 'week'>('usage:agent-unit', 'day', oneOf('day', 'week'));
  const [metric, setMetric] = usePersistedState<Metric>('usage:agent-metric', 'usd', oneOf(...METRICS));
  /* O-13 只看其中一个账号 (多账号的家) */
  const [account, setAccount] = usePersistedState<string | null>(`usage:acct:${accountIds.join(',')}`, null, (v): v is string | null => v === null || typeof v === 'string');
  const [stack, setStack] = usePersistedState<Drill[]>(`usage:drill:${accountIds.join(',')}`, [], (v): v is Drill[] => Array.isArray(v) && v.every((d) => d && typeof d.value === 'string' && ['day', 'model', 'workspace'].includes(d.kind)));
  const drill = stack[stack.length - 1] ?? null;
  const [page, setPage] = React.useState(0);
  const [data, setData] = React.useState<Resp | null>(null);
  const [tick, setTick] = React.useState(0);
  const [share, setShare] = React.useState<Record<string, unknown> | null>(null);
  const push = (d: Drill) => setStack((s) => [...s.filter((x) => x.kind !== d.kind), d]);
  const back = React.useCallback(() => { if (stack.length) setStack((s) => s.slice(0, -1)); else onBack?.(); }, [stack.length, onBack, setStack]);
  React.useEffect(() => { setPage(0); }, [days, drill?.kind, drill?.value]);
  /* eslint-disable-next-line react-hooks/exhaustive-deps -- 只在外面点了新的一天时跳 */
  React.useEffect(() => { if (jumpDay?.day) setStack([{ kind: 'day', value: jumpDay.day }]); }, [jumpDay?.n]);
  const filter = React.useMemo(() => {
    const f: Record<string, unknown> = { accounts: account && accountIds.includes(account) ? [account] : accountIds };
    for (const d of stack) f[d.kind] = d.value;
    return f;
  }, [accountIds, stack, account]);
  /* 当天页: 窗口取 90 天保证包含那天; 明细按 token 从多到少 (当天的 token 排行) */
  const isDay = stack.some((d) => d.kind === 'day');
  React.useEffect(() => {
    let live = true;
    void api().directorUsage?.({ days: isDay ? 90 : days, ...(!isDay && rq.end ? { end: rq.end } : {}), source, filter, breakdown: true, page, pageSize: PAGE, ...(drill ? { sort: 'tokens' } : {}) }).then((d) => { if (live) setData(d); });
    return () => { live = false; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [days, rq.end, source, page, tick, JSON.stringify(filter)]);
  React.useEffect(() => {
    if (!data?.progress || data.progress.done) return;
    const t = window.setTimeout(() => setTick((n) => n + 1), 2000);
    return () => window.clearTimeout(t);
  }, [data]);
  /* Esc = 返回一层 (弹层 / 菜单 / 分享开着时不抢) */
  React.useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape' && !share && !document.querySelector('.nx-du-tip, .nx-sel-menu, .atl-share-mask')) back(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [back, share]);

  const bd = data?.breakdown;
  const daily = bd ? (isDay ? bd.daily.filter((b) => b.key === stack.find((d) => d.kind === 'day')!.value) : bd.daily) : [];
  const buckets = unit === 'week' ? toWeeks(daily) : daily;
  const usd = bd ? daily.reduce((a, b) => a + (b.usd ?? 0), 0) : null;
  const anyUsd = daily.some((b) => b.usd != null);
  const tokens = bd ? daily.reduce((a, b) => a + tot(b), 0) : null;
  const cached = daily.reduce((a, b) => a + b.cached, 0);
  const input = daily.reduce((a, b) => a + b.cached + b.fresh, 0);
  const total = data?.runsTotal ?? 0;
  const seg = <T extends string>(v: T, set: (x: T) => void, opts: Array<[T, string]>) => (
    <div className="nx-du-seg" role="tablist">{opts.map(([k, l]) => <button key={k} type="button" role="tab" aria-selected={v === k} className={v === k ? 'is-on' : ''} onClick={() => set(k)}>{l}</button>)}</div>
  );
  const crumb = (d: Drill) => (d.kind === 'day' ? dayLabel(d.value) : d.kind === 'workspace' ? base(d.value) : d.value);
  const rangeText = isDay ? dayLabel(stack.find((d) => d.kind === 'day')!.value) : rangeLabel(range, zh);
  const shareReq = {
    range: rangeText,
    scope: [name, ...stack.filter((d) => d.kind === 'model').map((d) => d.value)].join(' · '),
    usd: anyUsd ? usd : null, tokens: tokens ?? 0, cacheRate: input > 0 ? cached / input : null, sessions: total,
    daily: daily.map((b) => (anyUsd ? b.usd ?? 0 : tot(b))),
    top: (bd?.byModel ?? []).slice(0, 3).map((m) => { const all = (bd?.byModel ?? []).reduce((a, x) => a + (anyUsd ? x.usd ?? 0 : tot(x)), 0) || 1; const v = anyUsd ? m.usd ?? 0 : tot(m); return [m.key, v / all, anyUsd ? fmtUsd(m.usd) : formatTokens(tot(m), zh)] as [string, number, string]; }),
    topTitle: zh ? '主力模型' : 'Top models',
    from: daily[0] ? dayLabel(daily[0].key) : undefined,
    to: daily.length ? dayLabel(daily[daily.length - 1].key) : undefined,
  };
  const openShare = async () => { const ex = await shareExtras(vendor, accountIds, zh); setShare({ ...shareReq, ...ex }); };

  return (
    /* 11-28 设计稿: 暖纸下柱子 / 排行条用这家的品牌色 (黑玻璃下 --hb-c-* 都是不同深浅的白) */
    <div className="nx-du nx-dua" key={stack.map((d) => d.value).join('|')}
      style={{ ['--au-c' as string]: `var(--hb-c-${/claude/.test(vendor ?? '') ? 'claude' : /codex/.test(vendor ?? '') ? 'codex' : /antigravity|agy/.test(vendor ?? '') ? 'agy' : accountIds[0] === NEOX_ACCOUNT ? 'neox' : 'rest'})` }}>
      <div className="nx-dua-hd">
        {(!embedded || stack.length > 0) && (
          <button type="button" className="nx-dua-back" onClick={back} aria-label={zh ? '返回' : 'Back'} title={zh ? '返回 (Esc)' : 'Back (Esc)'}>
            <svg viewBox="0 0 12 12" width="13" height="13" aria-hidden><path d="M7.5 2.5 4 6l3.5 3.5" /></svg>
          </button>
        )}
        <UsageLogo vendor={vendor} account={accountIds[0]} size={24} />
        <div className="nx-dua-title">
          <b>{drill ? crumb(drill) : name}</b>
          {stack.length > 0 && (
            <nav className="nx-dua-crumbs" aria-label={zh ? '位置' : 'Path'}>
              <button type="button" onClick={() => setStack([])}>{name}</button>
              {stack.slice(0, -1).map((d, i) => <React.Fragment key={d.kind}><i>/</i><button type="button" onClick={() => setStack(stack.slice(0, i + 1))}>{ICON[d.kind]}{crumb(d)}</button></React.Fragment>)}
            </nav>
          )}
        </div>
        <span className="nx-dua-sum">
          <strong>{anyUsd ? fmtUsd(usd) : DASH}</strong>
          <em>{tokens == null ? DASH : formatTokens(tokens, zh)} tok</em>
        </span>
        <button type="button" className="nx-dua-share" onClick={() => void openShare()} disabled={!bd} title={zh ? '生成分享卡片' : 'Share card'}>
          <ShareIcon />{zh ? '分享' : 'Share'}
        </button>
      </div>
      {!isDay && (
        <div className="nx-dua-ctl">
          <HubRangePicker value={range} onChange={setRange} zh={zh} />
          {seg(unit, setUnit, [['day', zh ? '按天' : 'Daily'], ['week', zh ? '按周' : 'Weekly']])}
          {seg(metric === 'usd' || metric === 'tok' ? metric : ('' as Metric), setMetric, [['usd', '$'], ['tok', 'tokens']])}
          <UsageFilter zh={zh} metric={metric} setMetric={setMetric} bd={bd ?? null} stack={stack} push={push} clear={() => setStack(stack.filter((d) => d.kind === 'day'))} account={account} setAccount={setAccount} />
        </div>
      )}
      {!isDay && (!bd ? <div className="nx-dua-chart is-skel" /> : <Bars buckets={buckets} metric={!anyUsd && metric === 'usd' ? 'tok' : metric} unit={unit} zh={zh} onPick={(day) => push({ kind: 'day', value: day })} />)}
      {bd && (
        <div className="nx-dua-ranks">
          {drill?.kind !== 'model' && <Rank title={zh ? '模型' : 'Models'} zh={zh} rows={bd.byModel} icon={ICON.model} name={(k) => k.replace(/^claude-/, '')} onPick={(k) => push({ kind: 'model', value: k })} />}
          {drill?.kind !== 'workspace' && <Rank title={zh ? '工作区' : 'Workspaces'} zh={zh} rows={bd.byWorkspace} name={base} tip={(k) => k} icon={ICON.workspace} onPick={(k) => push({ kind: 'workspace', value: k })} />}
          {bd.byAccount.length > 1 && <Rank title={zh ? '账号' : 'Accounts'} zh={zh} rows={bd.byAccount} name={(k) => k.replace(/^[^:]+:/, '').replace(/^~\//, '')} icon={ICON.account} />}
        </div>
      )}
      {data && (
        <RunList runs={data.runs} zh={zh} page={page} pages={Math.max(1, Math.ceil(total / PAGE))} total={total} onPage={setPage}
          title={drill ? (zh ? 'token 排行' : 'Top by tokens') : source === 'local' && vendor && vendor !== 'neox' ? (zh ? '会话' : 'Sessions') : (zh ? '运行' : 'Runs')} />
      )}
      {share && <UsageShare req={share} zh={zh} onClose={() => setShare(null)} />}
    </div>
  );
};

export const hubNameOf = (vendor: string | null, account?: string | null) =>
  account === NEOX_ACCOUNT ? 'Mevrel' : (HUB_NAME as Record<string, string>)[vendor ? VENDOR_HUB[vendor] ?? vendor : ''] ?? vendor ?? '—';

export default DirectorUsageAgentPage;
