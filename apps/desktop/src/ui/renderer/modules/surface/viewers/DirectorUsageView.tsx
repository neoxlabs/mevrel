
import React from 'react';
import { createPortal } from 'react-dom';
import { hubLogo, HUB_NAME } from '../../agentHub/hubLogos';
import { useI18n } from '../../../hooks/useI18n';
import { dispatchHint, dispatchOpFailed } from '../../../components/notifyEvents';
import neoxMark from '../../../assets/brand/mark-ring-96.webp';
import { DASH, fmtMs, formatTokens, NEOX_ACCOUNT, type RunRow } from './directorUsageFormat';
import { RollingNumber } from './useNumberRoll';
import { NeoxIllus } from '../../../media/illus';
import { DirectorUsageAgentPage, RunList } from './DirectorUsageAgentPage';
import { usePersistedState, oneOf } from './usePersistedState';
import { ContextMenu } from './hubControls';
import { HubRangePicker } from './HubRangePicker';
import { RankTable, StackArea, Waffle, type DaySeries } from './UsageHome';
import { isRange, previousRange, rangeLabel, rangeQuery, type UsageRange } from './hubRange';
import './director-usage.css';

type Window = { usedPercent: number; windowMinutes: number | null; resetsAt: number | null } | null;
type AccountUsage = {
  accountId: string;
  vendor: string | null;
  totals: {
    runs: number; ok: number; input: number | null; cachedInput: number | null; output: number | null; reasoning: number | null;
    cacheHitRate: number | null; ttftMedianMs: number | null; decodeMedian: number | null; durationMs: number | null;
    equivalentUsd: number | null; priceIsPlaceholder: boolean;
  };
  daily: Array<{ day: string; output: number; runs: number; tokens?: number; usd?: number }>;
  hourly?: Array<{ tokens: number; usd: number }>;
  rateLimits: { primary: Window; secondary: Window; planType: string | null } | null;
};
type Facets = { accounts: Array<{ accountId: string; vendor: string | null; runs: number }>; models: Array<{ model: string; runs: number }> };
type Bucket = { key: string; cached: number; fresh: number; output: number; usd: number | null; runs: number };
type UsageData = { breakdown?: { byModel: Bucket[]; byAccount: Bucket[] }; days: number; accounts: AccountUsage[]; runs: RunRow[]; runsTotal?: number; facets?: Facets; progress?: { bytesDone: number; bytesTotal: number; done: boolean } | null };
type UsageFilterReq = { accounts?: string[]; status?: 'ok' | 'bad'; model?: string };
type FacetGroup = { key: string; vendor: string | null; accountIds: string[] };
function groupFacets(accs: Facets['accounts']): FacetGroup[] {
  const m = new Map<string, FacetGroup>();
  for (const a of accs) {
    /* Hub 派的命令行 Agent 账本里记成 agent:<id>, 没有 vendor —— 从 id 取 (不然筛选里名字是「—」) */
    const vendor = a.vendor ?? (a.accountId.startsWith('agent:') ? a.accountId.slice(6) : null);
    const key = a.accountId === 'neox' ? 'neox' : (vendor ? ({ codex: 'codex', claude: 'claude_code', antigravity: 'antigravity', kimi: 'kimi_code', opencode: 'opencode', pi: 'pi' } as Record<string, string>)[vendor] ?? vendor : a.accountId);
    const g = m.get(key) ?? { key, vendor, accountIds: [] };
    g.accountIds.push(a.accountId);
    m.set(key, g);
  }
  return [...m.values()];
}
type ExportResult = { ok: boolean; canceled?: boolean; count?: number; error?: string };

type Api = {
  directorUsage?: (o?: { days?: number; end?: number; breakdown?: boolean; filter?: UsageFilterReq; source?: 'local' | 'neox'; page?: number; pageSize?: number }) => Promise<UsageData>;
  directorUsageExport?: (o: { days: number; end?: number; format: 'csv' | 'json'; zh: boolean; filter?: UsageFilterReq; source?: 'local' | 'neox' }) => Promise<ExportResult>;
};
const api = (): Api => ((window as unknown as { neox?: Api }).neox ?? {});

const VENDOR_HUB: Record<string, string> = { codex: 'codex', claude: 'claude_code', antigravity: 'antigravity', kimi: 'kimi_code', opencode: 'opencode', pi: 'pi' };
const hubId = (v: string | null) => (v ? VENDOR_HUB[v] ?? v : '');
const nameOf = (v: string | null, account?: string | null) => (account === NEOX_ACCOUNT ? 'Mevrel' : (HUB_NAME as Record<string, string>)[hubId(v)] ?? v ?? '—');

/* 中文按 万 / 亿, 英文按 K / M / B (出海) —— 渲染时由页面设一次 */
let tokenZh = true;
export const fmtTokens = (n: number | null, zh = tokenZh): string => formatTokens(n, zh);
const fmtUsdBig = (u: number | null) => (u == null ? DASH : u >= 1000 ? `$${Math.round(u).toLocaleString()}` : u >= 100 ? `$${Math.round(u)}` : `$${u.toFixed(2)}`);
const fmtUsdAxis = (u: number) => (u >= 1000 ? `$${(u / 1000).toFixed(u >= 10000 ? 0 : 1)}k` : `$${Math.round(u)}`);
const fmtUsd = (u: number | null) => (u == null ? DASH : u >= 100 ? `$${Math.round(u)}` : `$${u.toFixed(u >= 10 ? 1 : 2)}`);
const fmtClock = (t: number) => { const d = new Date(t); return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
const pctText = (r: number | null) => (r == null ? DASH : `${Math.round(r * 100)}%`);
const untilText = (t: number | null, zh: boolean) => {
  if (!t) return '';
  const m = Math.max(0, Math.round((t - Date.now()) / 60_000));
  const s = m >= 1440 ? `${Math.round(m / 1440)}${zh ? ' 天' : 'd'}` : m >= 60 ? `${Math.round(m / 60)}${zh ? ' 小时' : 'h'}` : `${m}${zh ? ' 分钟' : 'm'}`;
  return zh ? `${s}后重置` : `resets in ${s}`;
};
const PAGE = 8;

/** 账号的短名: claude:~/.claude-bnb3 → claude-bnb3, codex:~/.codex-a6 → codex-a6; 档位有就带上 */
export function accountLabel(a: { accountId: string; rateLimits?: { planType: string | null } | null }): string {
  const tail = a.accountId.includes(':') ? a.accountId.slice(a.accountId.indexOf(':') + 1) : a.accountId;
  const short = tail.replace(/^~\//, '').replace(/^\./, '').split('/').filter(Boolean).pop() || tail;
  return a.rateLimits?.planType ? `${short} · ${a.rateLimits.planType}` : short;
}

export type Group = { key: string; vendor: string | null; accounts: AccountUsage[]; usd: number | null; placeholder: boolean; cached: number; fresh: number; out: number; cacheRate: number | null; runs: number; ok: number };
/** 按家合并 (Neox 自己单独一家); 按花费从高到低 */
export function groupAccounts(accounts: AccountUsage[]): Group[] {
  const m = new Map<string, Group>();
  for (const a of accounts) {
    /* Hub 派的命令行 Agent (Pi / OpenCode / ZCode …) 账本里记成 agent:<id>, 没有 vendor —— 从 id 取, 不然 logo 和名字都是空的 */
    const vendor = a.vendor ?? (a.accountId.startsWith('agent:') ? a.accountId.slice(6) : null);
    const key = a.accountId === NEOX_ACCOUNT ? 'neox' : hubId(vendor) || a.accountId;
    const g = m.get(key) ?? { key, vendor, accounts: [], usd: null, placeholder: false, cached: 0, fresh: 0, out: 0, cacheRate: null, runs: 0, ok: 0 };
    g.accounts.push(a);
    if (a.totals.equivalentUsd != null) g.usd = (g.usd ?? 0) + a.totals.equivalentUsd;
    g.placeholder ||= a.totals.priceIsPlaceholder;
    const c = a.totals.cachedInput ?? 0;
    g.cached += c; g.fresh += Math.max(0, (a.totals.input ?? 0) - c); g.out += a.totals.output ?? 0;
    g.runs += a.totals.runs; g.ok += a.totals.ok;
    m.set(key, g);
  }
  for (const g of m.values()) g.cacheRate = g.cached + g.fresh > 0 ? g.cached / (g.cached + g.fresh) : null;
  return [...m.values()].sort((a, b) => (b.usd ?? 0) - (a.usd ?? 0) || (b.out - a.out));
}

/* ── 定制组件 ─────────────────────────────────────────────────────────── */

const Logo: React.FC<{ vendor: string | null; account?: string | null; size?: number }> = ({ vendor, account, size = 20 }) => {
  if (account === NEOX_ACCOUNT) return <img className="nx-du-logo is-neox" src={neoxMark} width={size} height={size} alt="" draggable={false} />;
  const src = hubLogo(hubId(vendor));
  return src ? <img className="nx-du-logo" src={src} width={size} height={size} alt="" draggable={false} data-hub-logo={hubId(vendor)} /> : <i className="nx-du-logo is-blank" style={{ width: size, height: size }} />;
};

/* 三类 token 的图标 (气泡里用图标不用字): 缓存 = 叠层, 新输入 = 箭头进, 输出 = 箭头出 */
const KIND_ICON: Record<'cached' | 'fresh' | 'out', React.ReactNode> = {
  cached: <svg viewBox="0 0 14 14" width="13" height="13" aria-hidden><ellipse cx="7" cy="3.6" rx="4.6" ry="1.8" /><path d="M2.4 3.6v3.4c0 1 2 1.8 4.6 1.8s4.6-.8 4.6-1.8V3.6M2.4 7v3.4c0 1 2 1.8 4.6 1.8s4.6-.8 4.6-1.8V7" /></svg>,
  fresh: <svg viewBox="0 0 14 14" width="13" height="13" aria-hidden><path d="M7 1.8v6.4M4.4 5.8 7 8.4l2.6-2.6M2.2 9.4v2.4h9.6V9.4" /></svg>,
  out: <svg viewBox="0 0 14 14" width="13" height="13" aria-hidden><path d="M7 8.4V2M4.4 4.6 7 2l2.6 2.6M2.2 9.4v2.4h9.6V9.4" /></svg>,
};

/** 悬停 / 聚焦出气泡, 点一下钉住 (再点或点外面收起); 气泡挂 body, 在目标上方居中 */
const Tip: React.FC<{ tip: React.ReactNode; className?: string; style?: React.CSSProperties; label: string; children?: React.ReactNode }> = ({ tip, className, style, label, children }) => {
  const ref = React.useRef<HTMLSpanElement>(null);
  const [hover, setHover] = React.useState(false);
  const [pinned, setPinned] = React.useState(false);
  const [pos, setPos] = React.useState<{ x: number; y: number } | null>(null);
  const show = hover || pinned;
  React.useLayoutEffect(() => {
    if (!show || !ref.current) { setPos(null); return; }
    const b = ref.current.getBoundingClientRect();
    setPos({ x: Math.max(70, Math.min(window.innerWidth - 70, b.left + b.width / 2)), y: b.top - 8 });
  }, [show]);
  React.useEffect(() => {
    if (!pinned) return;
    const down = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setPinned(false); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setPinned(false); };
    window.addEventListener('mousedown', down, true); window.addEventListener('keydown', key);
    return () => { window.removeEventListener('mousedown', down, true); window.removeEventListener('keydown', key); };
  }, [pinned]);
  return (
    <span ref={ref} className={`nx-du-tipt${pinned ? ' is-pinned' : ''}${className ? ` ${className}` : ''}`} style={style}
      role="button" tabIndex={0} aria-label={label}
      onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)} onFocus={() => setHover(true)} onBlur={() => { setHover(false); setPinned(false); }}>
      {children}
      {show && pos && createPortal(<div className="nx-du-tip" role="tooltip" style={{ left: pos.x, top: pos.y }}>{tip}</div>, document.body)}
    </span>
  );
};

const Composition: React.FC<{ cached: number; fresh: number; out: number; zh: boolean }> = ({ cached, fresh, out, zh }) => {
  const total = cached + fresh + out;
  const seg = (k: 'cached' | 'fresh' | 'out', v: number, label: string) => v > 0 && (
    <Tip key={k} className={`is-${k}`} style={{ flexGrow: v }} label={`${label} ${fmtTokens(v)}`}
      tip={<><i className={`nx-du-tip-ic is-${k}`}>{KIND_ICON[k]}</i><b>{fmtTokens(v)}</b><em>{Math.round((v / Math.max(1, total)) * 100)}%</em></>} />
  );
  return (
    <div className="nx-du-comp is-one">
      <div className="nx-du-comp-track">
        <div className="nx-du-comp-bar">
          {seg('cached', cached, zh ? '缓存命中' : 'Cached')}
          {seg('fresh', fresh, zh ? '新输入' : 'Input')}
          {seg('out', out, zh ? '输出' : 'Output')}
        </div>
      </div>
      <em className="nx-du-comp-total">{fmtTokens(total)}</em>
    </div>
  );
};



/** 账号叠放头像 (最多 3 个 + N); 点开弹层逐个账号: 花费 · 额度 · 可点只看它 */
const AccountStack: React.FC<{ accounts: AccountUsage[]; only: string | null; onOnly: (id: string | null) => void; zh: boolean }> = ({ accounts, only, onOnly, zh }) => {
  const [open, setOpen] = React.useState(false);
  const ref = React.useRef<HTMLDivElement>(null);
  const popRef = React.useRef<HTMLDivElement>(null);
  const [pos, setPos] = React.useState<{ left: number; top: number } | null>(null);
  React.useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node) && !popRef.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    const scroll = (e: Event) => { if (!popRef.current?.contains(e.target as Node)) setOpen(false); };
    window.addEventListener('mousedown', down, true); window.addEventListener('keydown', key); window.addEventListener('scroll', scroll, true);
    return () => { window.removeEventListener('mousedown', down, true); window.removeEventListener('keydown', key); window.removeEventListener('scroll', scroll, true); };
  }, [open]);
  /* 挂到 body 上按视口定位 (卡片 / 面板会裁), 右边放不下就往左让 */
  React.useLayoutEffect(() => {
    if (!open || !ref.current) { setPos(null); return; }
    const b = ref.current.getBoundingClientRect();
    const w = popRef.current?.offsetWidth ?? 280;
    setPos({ left: Math.max(8, Math.min(b.left, window.innerWidth - w - 8)), top: b.bottom + 6 });
  }, [open]);
  return (
    <div className="nx-du-stack" ref={ref} onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
      <button type="button" className={`nx-du-stack-btn${open ? ' is-open' : ''}`} aria-expanded={open} title={zh ? `${accounts.length} 个账号` : `${accounts.length} accounts`} onClick={() => setOpen((o) => !o)}>
        {accounts.slice(0, 3).map((a) => <i key={a.accountId}>{accountLabel(a).slice(0, 1).toUpperCase()}</i>)}
        {accounts.length > 3 && <i className="is-more">+{accounts.length - 3}</i>}
      </button>
      {open && createPortal(
        <div className="nx-du-stack-pop" role="menu" ref={popRef} style={pos ? { left: pos.left, top: pos.top } : { visibility: 'hidden', left: 0, top: 0 }}>
          {accounts.map((a) => {
            const on = only === a.accountId;
            const rl = a.rateLimits;
            return (
              <button key={a.accountId} type="button" role="menuitemcheckbox" aria-checked={on} className={on ? 'is-on' : ''} title={a.accountId}
                onClick={() => { onOnly(on ? null : a.accountId); setOpen(false); }}>
                <i className="nx-du-stack-av">{accountLabel(a).slice(0, 1).toUpperCase()}</i>
                <span className="nx-du-stack-name">{accountLabel(a)}</span>
                {(rl?.primary || rl?.secondary) && (
                  <span className="nx-du-stack-q">
                    <Quota w={rl?.primary ?? null} label={zh ? '5时' : '5h'} zh={zh} />
                    <Quota w={rl?.secondary ?? null} label={zh ? '周' : 'wk'} zh={zh} />
                  </span>
                )}
                <b>{fmtUsd(a.totals.equivalentUsd)}</b>
              </button>
            );
          })}
        </div>,
        document.body,
      )}
    </div>
  );
};

/** 订阅额度: 一条细条, 满了变色 */
const Quota: React.FC<{ w: Window; label: string; zh: boolean }> = ({ w, label, zh }) => {
  const p = w ? Math.max(0, Math.min(100, w.usedPercent)) : null;
  return (
    <div className={`nx-du-quota${p == null ? ' is-none' : p >= 95 ? ' is-hot' : p >= 80 ? ' is-warn' : ''}`} title={w ? `${Math.round(w.usedPercent)}% · ${untilText(w.resetsAt, zh)}` : (zh ? '暂无额度' : 'No quota yet')}>
      <span>{label}</span><i><b style={{ transform: `scaleX(${(p ?? 0) / 100})` }} /></i><em>{p == null ? DASH : `${Math.round(p)}%`}</em>
    </div>
  );
};

/** tokens 分段条 (明细行用): 缓存 / 新输入 / 输出 */
const TokenBar: React.FC<{ r: RunRow; max: number; zh: boolean }> = ({ r, max, zh }) => {
  const cached = r.cachedInput ?? 0;
  const fresh = Math.max(0, (r.input ?? 0) - cached);
  const out = r.output ?? 0;
  if (r.input == null && r.output == null) return <span className="nx-du-tbar is-none">{DASH}</span>;
  const w = (n: number) => `${(n / Math.max(1, max)) * 100}%`;
  const title = `${zh ? '缓存' : 'cached'} ${fmtTokens(cached)} · ${zh ? '新输入' : 'input'} ${fmtTokens(fresh)} · ${zh ? '输出' : 'output'} ${fmtTokens(out)}${r.reasoning ? ` (${zh ? '推理' : 'reasoning'} ${fmtTokens(r.reasoning)})` : ''}`;
  return (
    <span className="nx-du-tbar" title={title}>
      <i className="is-cached" style={{ width: w(cached) }} /><i className="is-fresh" style={{ width: w(fresh) }} /><i className="is-out" style={{ width: w(out) }} />
      <em>{fmtTokens(cached + fresh + out)}</em>
    </span>
  );
};


/** 整页筛选 (挨着时间范围): 漏斗按钮 (有条件时带数, 选了一家显示它的 logo) → 弹层: 哪家 / 哪个账号 · 结果 · 模型; 一键清除 */
/** 整页筛选 (11-28 设计稿): 一个漏斗图标 (有条件时带数), 弹层 = 来源 · Agent · 账号 · 结果 · 模型 + 底栏 (多少次 · 清除 · 完成) */
const FILTER_ICO = <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden><path d="M2.5 4h11M4.5 8h7M6.5 12h3" /></svg>;
const RunFilter: React.FC<{
  zh: boolean; groups: FacetGroup[]; only: string | null; setOnly: (v: string | null) => void;
  status: 'all' | 'ok' | 'bad'; setStatus: (v: 'all' | 'ok' | 'bad') => void;
  models: Array<{ model: string; runs: number }>; model: string | null; setModel: (v: string | null) => void; count: number;
  accounts: Facets['accounts']; source: 'local' | 'neox'; setSource: (s: 'local' | 'neox') => void;
}> = ({ zh, groups, only, setOnly, status, setStatus, models, model, setModel, count, accounts, source, setSource }) => {
  const [at, setAt] = React.useState<{ x: number; y: number } | null>(null);
  const btn = React.useRef<HTMLButtonElement>(null);
  const pop = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    if (!at) return;
    const down = (e: MouseEvent) => { if (!pop.current?.contains(e.target as Node) && !btn.current?.contains(e.target as Node)) setAt(null); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setAt(null); };
    window.addEventListener('mousedown', down, true); window.addEventListener('keydown', key);
    return () => { window.removeEventListener('mousedown', down, true); window.removeEventListener('keydown', key); };
  }, [at]);
  const active = (only ? 1 : 0) + (status !== 'all' ? 1 : 0) + (model ? 1 : 0) + (source === 'neox' ? 1 : 0);
  /* 选了一家: 列这家的账号; 没选: 列多账号的家的账号 */
  const pickedGroup = only?.startsWith('g:') ? groups.find((g) => g.key === only.slice(2)) : groups.find((g) => g.accountIds.includes(only ?? ''));
  const accRows = accounts.filter((a) => a.accountId !== 'neox' && (pickedGroup ? pickedGroup.accountIds.includes(a.accountId) && pickedGroup.accountIds.length > 1 : groups.find((g) => g.accountIds.includes(a.accountId))!.accountIds.length > 1));
  const clear = () => { setOnly(null); setStatus('all'); setModel(null); setSource('local'); };
  return (
    <>
      <button ref={btn} type="button" className={`nx-hb-icb${active || at ? ' is-on' : ''}${active ? ' is-wide' : ''}`} aria-haspopup="dialog" aria-expanded={!!at}
        title={zh ? '筛选' : 'Filter'} aria-label={zh ? '筛选' : 'Filter'}
        onClick={() => { const r = btn.current!.getBoundingClientRect(); setAt(at ? null : { x: Math.max(8, Math.min(r.right - 312, window.innerWidth - 320)), y: r.bottom + 6 }); }}>
        {FILTER_ICO}{active > 0 && <b>{active}</b>}
      </button>
      {at && createPortal(
        <div ref={pop} className="nx-hb-fp" role="dialog" aria-label={zh ? '筛选运行' : 'Filter runs'} style={{ left: at.x, top: at.y }}>
          <div className="nx-hb-fp-c">{zh ? '来源' : 'Source'}</div>
          <span className="nx-hub-seg"><button type="button" className={source === 'local' ? 'is-on' : ''} onClick={() => setSource('local')}>{zh ? '本机全部' : 'This machine'}</button><button type="button" className={source === 'neox' ? 'is-on' : ''} onClick={() => setSource('neox')}>{zh ? 'Mevrel 派的' : 'Via Mevrel'}</button></span>
          <div className="nx-hb-fp-c">Agent</div>
          <div className="nx-hb-fp-chips">
            {groups.map((g) => {
              const on = only === `g:${g.key}` || (!!pickedGroup && pickedGroup.key === g.key && !only?.startsWith('g:'));
              return (
                <button key={g.key} type="button" className={`nx-hb-fc${on ? ' is-on' : ''}`} onClick={() => { setOnly(on ? null : `g:${g.key}`); }} title={nameOf(g.vendor, g.accountIds[0])}>
                  <Logo vendor={g.vendor} account={g.accountIds[0]} size={14} />{nameOf(g.vendor, g.accountIds[0]).replace(' Harness', '')}
                </button>
              );
            })}
          </div>
          {accRows.length > 0 && (<>
            <div className="nx-hb-fp-c">{zh ? '账号' : 'Account'}{pickedGroup ? ` · ${nameOf(pickedGroup.vendor, pickedGroup.accountIds[0])}` : ''}</div>
            <div className="nx-hb-fp-chips">
              {accRows.map((a) => {
                const on = only === a.accountId;
                return (
                  <button key={a.accountId} type="button" className={`nx-hb-fc${on ? ' is-on' : ''}`} title={a.accountId} onClick={() => setOnly(on ? (pickedGroup ? `g:${pickedGroup.key}` : null) : a.accountId)}>
                    <i className="nx-hb-av">{accountLabel({ accountId: a.accountId }).slice(0, 1).toUpperCase()}</i>{accountLabel({ accountId: a.accountId })}
                  </button>
                );
              })}
            </div>
          </>)}
          <div className="nx-hb-fp-c">{zh ? '结果' : 'Result'}</div>
          <span className="nx-hub-seg">
            {([['all', zh ? '全部' : 'All'], ['ok', zh ? '成功' : 'OK'], ['bad', zh ? '失败' : 'Failed']] as const).map(([k, label]) => (
              <button key={k} type="button" className={status === k ? 'is-on' : ''} onClick={() => setStatus(k)}>{label}</button>
            ))}
          </span>
          {models.length > 1 && (<>
            <div className="nx-hb-fp-c">{zh ? '模型' : 'Model'}</div>
            <div className="nx-hb-fp-models">
              {models.slice(0, 8).map((m) => (
                <button key={m.model} type="button" className={model === m.model ? 'is-on' : ''} onClick={() => setModel(model === m.model ? null : m.model)}>
                  <span>{m.model}</span><em>{zh ? `${m.runs} 次` : `${m.runs}`}</em>
                  <i>{model === m.model && <svg viewBox="0 0 12 12" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="m2.5 6.3 2.3 2.2 4.7-5" /></svg>}</i>
                </button>
              ))}
            </div>
          </>)}
          <footer>
            <span>{zh ? `${count} 次` : `${count} runs`}</span><span className="nx-hub-sp" />
            {active > 0 && <button type="button" className="is-ghost" onClick={clear}>{zh ? '清除' : 'Clear'}</button>}
            <button type="button" className="nx-hb-pri" onClick={() => setAt(null)}>{zh ? '完成' : 'Done'}</button>
          </footer>
        </div>,
        document.body,
      )}
    </>
  );
};

/** 筛选后的 chip 一排 (每个条件一颗, × 去掉这一条) */
const FilterChips: React.FC<{ zh: boolean; groups: FacetGroup[]; only: string | null; setOnly: (v: string | null) => void; status: 'all' | 'ok' | 'bad'; setStatus: (v: 'all' | 'ok' | 'bad') => void; model: string | null; setModel: (v: string | null) => void; source: 'local' | 'neox'; setSource: (s: 'local' | 'neox') => void }> = ({ zh, groups, only, setOnly, status, setStatus, model, setModel, source, setSource }) => {
  const g = only?.startsWith('g:') ? groups.find((x) => x.key === only.slice(2)) : groups.find((x) => x.accountIds.includes(only ?? ''));
  const chips: Array<{ k: string; node: React.ReactNode; off: () => void }> = [];
  if (source === 'neox') chips.push({ k: 'src', node: zh ? 'Mevrel 派的' : 'Via Mevrel', off: () => setSource('local') });
  if (g) chips.push({ k: 'g', node: <><Logo vendor={g.vendor} account={g.accountIds[0]} size={13} />{nameOf(g.vendor, g.accountIds[0])}{only && !only.startsWith('g:') ? ` · ${accountLabel({ accountId: only })}` : ''}</>, off: () => setOnly(null) });
  if (status !== 'all') chips.push({ k: 'st', node: status === 'ok' ? (zh ? '成功' : 'OK') : (zh ? '失败' : 'Failed'), off: () => setStatus('all') });
  if (model) chips.push({ k: 'm', node: <span className="mono">{model}</span>, off: () => setModel(null) });
  if (!chips.length) return null;
  return (
    <div className="nx-uh-chips">
      {chips.map((c) => <span key={c.k} className="nx-uh-chip">{c.node}<button type="button" aria-label={zh ? '去掉' : 'Remove'} onClick={c.off}>×</button></span>)}
      {chips.length > 1 && <button type="button" className="nx-uh-clr" onClick={() => { setOnly(null); setStatus('all'); setModel(null); setSource('local'); }}>{zh ? '清除' : 'Clear'}</button>}
    </div>
  );
};

const Ico = {
  down: <svg viewBox="0 0 12 12" width="11" height="11" aria-hidden><path d="M6 1.5v6M3.5 5 6 7.5 8.5 5M2 10.5h8" /></svg>,
  prev: <svg viewBox="0 0 10 10" width="10" height="10" aria-hidden><path d="M6.5 2 3.5 5l3 3" /></svg>,
  next: <svg viewBox="0 0 10 10" width="10" height="10" aria-hidden><path d="M3.5 2 6.5 5l-3 3" /></svg>,
};

type LiveQuota =
  | { vendor: 'codex'; ok: true; rateLimits: { primary: Window; secondary: Window; planType: string | null; credits?: { hasCredits: boolean; unlimited: boolean; balance: string | null } | null }; at: number }
  | { vendor: 'antigravity'; ok: true; tier: { id: string; name: string; upgradeUri: string | null }; at: number }
  | { vendor: 'codex' | 'antigravity'; ok: false; error: string; at: number };

const shareTone = (key: string) => (['claude_code', 'antigravity', 'codex', 'neox'].includes(key) ? key : 'other');

export const SpendShare: React.FC<{ groups: Group[]; total: number; zh: boolean; onOpen: (g: Group) => void }> = ({ groups, total, zh, onOpen }) => {
  const [hot, setHot] = React.useState<string | null>(null);
  const paid = groups.filter((g) => (g.usd ?? 0) > 0);
  if (!paid.length || total <= 0) return null;
  const pct = (g: Group) => ((g.usd ?? 0) / total) * 100;
  const pctText = (p: number) => (p >= 10 ? `${Math.round(p)}%` : p >= 1 ? `${p.toFixed(1)}%` : '<1%');
  return (
    <div className={`nx-du-share-wrap${hot ? ' has-hot' : ''}`} onMouseLeave={() => setHot(null)}>
      <div className="nx-du-share" role="img" aria-label={zh ? '各 Agent 花费占比' : 'Spend share by agent'}>
        {paid.map((g) => (
          <button key={g.key} type="button" className={`nx-du-share-seg is-${shareTone(g.key)}${hot === g.key ? ' is-hot' : ''}`} style={{ flexGrow: pct(g) }}
            aria-label={`${nameOf(g.vendor, g.accounts[0].accountId)} ${fmtUsd(g.usd)} ${pctText(pct(g))}`} title={`${nameOf(g.vendor, g.accounts[0].accountId)} ${fmtUsd(g.usd)} · ${pctText(pct(g))}`}
            onMouseEnter={() => setHot(g.key)} onFocus={() => setHot(g.key)} onClick={() => onOpen(g)} />
        ))}
      </div>
      {/* 11-28: 图例 (每家名字 · 金额 · 占比) 撤掉 —— 下面每家一张卡已经写了金额; 条上每段颜色 = 卡头 logo 前的色点 */}
    </div>
  );
};


/* ── 页 ───────────────────────────────────────────────────────────────── */

export const DirectorUsageView: React.FC = () => {
  const { isZh: zh } = useI18n();
  tokenZh = zh;
  const [data, setData] = React.useState<UsageData | null>(null);
  /* 11-28 时间范围: 一个范围按钮 (常用范围 + 日历自定义 + 对比上一段), 不再写死 今天 / 7 / 30 天 */
  const [range, setRange] = usePersistedState<UsageRange>('usage:range', { preset: '30d' }, isRange);
  const [compare, setCompare] = usePersistedState<boolean>('usage:compare', false, (v): v is boolean => typeof v === 'boolean');
  const rq = rangeQuery(range);
  const days = rq.days;
  const rangeKey = `${rq.days}:${rq.end ?? ''}`;
  const [err, setErr] = React.useState(false);
  const [open, setOpen] = React.useState<string | null>(null);
  const [only, setOnly] = React.useState<string | null>(null);
  const [page, setPage] = React.useState(0);
  const [exporting, setExporting] = React.useState(false);
  const [hoverKey, setHoverKey] = React.useState<string | null>(null);
  /* 点了图里的一天: 总额 / 排行都换成那天 (chip 上的 × 回到整段) */
  const [pickDay, setPickDay] = React.useState<number | null>(null);
  const [rankSort, setRankSort] = usePersistedState<'usd' | 'tokens'>('usage:rank-sort', 'usd', oneOf('usd', 'tokens'));
  const [exportMenu, setExportMenu] = React.useState<{ x: number; y: number } | null>(null);
  const [status, setStatus] = React.useState<'all' | 'ok' | 'bad'>('all');
  const [model, setModel] = React.useState<string | null>(null);
  const [facets, setFacets] = React.useState<Facets | null>(null);
  /* 筛选项按家归组 (用没筛过的选项, 选了一家其它家还在) */
  const facetGroups = React.useMemo(() => groupFacets(facets?.accounts ?? []), [facets]);
  /* 整页筛选 → 主进程先筛记录再汇总 (总览 / 卡片 / 明细 / 导出同一个口径) */
  const filter = React.useMemo<UsageFilterReq | undefined>(() => {
    const accounts = !only ? undefined : only.startsWith('g:') ? facetGroups.find((g) => g.key === only.slice(2))?.accountIds : [only];
    const f: UsageFilterReq = { ...(accounts?.length ? { accounts } : {}), ...(status !== 'all' ? { status } : {}), ...(model ? { model } : {}) };
    return Object.keys(f).length ? f : undefined;
  }, [only, status, model, facetGroups]);
  const filterKey = JSON.stringify(filter ?? null);

  /* 数据来源 (11-26 用户「用量不准」): 本机全部 (读各家 CLI 自己的会话记录) / Neox 派的 (账本) */
  const [source, setSource] = usePersistedState<'local' | 'neox'>('usage:source', 'local', oneOf('local', 'neox'));
  const [tick, setTick] = React.useState(0);
  React.useEffect(() => {
    let live = true;
    const fn = api().directorUsage;
    if (!fn) { setErr(true); return; }
    fn({ ...rq, source, page, pageSize: PAGE, ...(filter ? { filter } : {}), ...(only ? { breakdown: true } : {}) }).then((d) => { if (live) { setData(d); setErr(false); if (d.facets) setFacets(d.facets); } }).catch(() => { if (live) setErr(true); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rangeKey, filterKey, source, tick, page]);
  /* 11-28 对比上一段: 同样长度、紧挨在前的一段 (只要总数和每天的线, 一页 1 条明细就够) */
  const [prev, setPrev] = React.useState<UsageData | null>(null);
  React.useEffect(() => {
    if (!compare) { setPrev(null); return; }
    let live = true;
    const p = previousRange(range);
    const end = p.to;
    const days2 = Math.round((p.to - p.from) / 86_400_000) + 1;
    void api().directorUsage?.({ days: days2, end, source, page: 0, pageSize: 1, ...(filter ? { filter } : {}) }).then((d) => { if (live) setPrev(d); }).catch(() => { if (live) setPrev(null); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [compare, rangeKey, filterKey, source, tick]);
  /* 本机记录第一次要读几个 GB: 没读完就每 2 秒再取一次, 读完停 */
  React.useEffect(() => {
    if (!data?.progress || data.progress.done) return;
    const t = window.setTimeout(() => setTick((n) => n + 1), 2000);
    return () => window.clearTimeout(t);
  }, [data]);
  React.useEffect(() => { setPage(0); setOpen(null); setPickDay(null); }, [filterKey, rangeKey, source]);

  /* 实时额度: Codex 每个账号问一次 app-server, 反重力问一次档位 (主进程缓存 2 分钟) */
  const [live, setLive] = React.useState<Record<string, LiveQuota | 'loading'>>({});
  const quotaKey = (data?.accounts ?? []).filter((a) => a.vendor === 'codex' || a.vendor === 'antigravity').map((a) => a.accountId).sort().join('|');
  React.useEffect(() => {
    const fn = (window as unknown as { neox?: { agentHubLiveQuota?: (v: string, dir: string) => Promise<LiveQuota | null> } }).neox?.agentHubLiveQuota;
    if (!fn || !quotaKey) return;
    let alive = true;
    for (const id of quotaKey.split('|')) {
      const [vendor, dir] = [id.slice(0, id.indexOf(':')), id.slice(id.indexOf(':') + 1)];
      setLive((m) => (m[id] ? m : { ...m, [id]: 'loading' }));
      fn(vendor, dir).then((q) => { if (alive && q) setLive((m) => ({ ...m, [id]: q })); }).catch(() => {});
    }
    return () => { alive = false; };
  }, [quotaKey]);

  /* 日历上每天的小点: 按那天输出 tokens 分三档 (只有当前范围里的天有数) */
  const dayLevels = React.useMemo(() => {
    const per = new Map<number, number>();
    for (const a of data?.accounts ?? []) for (const d of a.daily) { const [y, m, dd] = d.day.split('-').map(Number); const t = new Date(y, m - 1, dd).getTime(); per.set(t, (per.get(t) ?? 0) + d.output); }
    const max = Math.max(1, ...per.values());
    return new Map([...per].map(([t, v]) => [t, (v <= 0 ? 0 : v < max / 4 ? 1 : v < max / 1.6 ? 2 : 3) as 0 | 1 | 2 | 3]));
  }, [data]);
  const accounts = React.useMemo(
    () => [...(data?.accounts ?? [])].map((a) => {
      /* 实时额度比会话记录里的新: 盖上去 (账号弹层里逐个账号的额度条也跟着变) */
      const q = live[a.accountId];
      return q && q !== 'loading' && q.ok && q.vendor === 'codex' ? { ...a, rateLimits: q.rateLimits } : a;
    }).sort((a, b) => (b.totals.equivalentUsd ?? 0) - (a.totals.equivalentUsd ?? 0) || (b.totals.output ?? 0) - (a.totals.output ?? 0)),
    [data, live],
  );
  /* 同一家多个账号 (Claude Code 多个配置目录 / Codex 多个 CODEX_HOME / 反重力多个 Google 账号…) 收进一张卡, 卡里逐个账号 */
  const groups = React.useMemo(() => groupAccounts(accounts), [accounts]);
  const sum = React.useMemo(() => {
    let usd = 0, cached = 0, input = 0, out = 0, tok = 0, placeholder = false, anyUsd = false;
    for (const a of accounts) {
      if (a.totals.equivalentUsd != null) { usd += a.totals.equivalentUsd; anyUsd = true; }
      placeholder ||= a.totals.priceIsPlaceholder;
      cached += a.totals.cachedInput ?? 0; input += a.totals.input ?? 0; out += a.totals.output ?? 0; tok += (a.totals.input ?? 0) + (a.totals.output ?? 0);
    }
    return { usd: anyUsd ? usd : null, placeholder, tok, cached, fresh: Math.max(0, input - cached), out, cacheRate: input > 0 ? cached / input : null };
  }, [accounts]);
  const runs = data?.runs ?? [];
  const runsTotal = data?.runsTotal ?? runs.length;
  const models = (facets?.models ?? []).map((m) => m.model);
  const pages = Math.max(1, Math.ceil(runsTotal / PAGE));
  const [detail, setDetail] = usePersistedState<{ vendor: string | null; accountIds: string[]; name: string } | null>('usage:detail', null,
    (v): v is { vendor: string | null; accountIds: string[]; name: string } | null => v === null || (typeof v === 'object' && Array.isArray((v as { accountIds?: unknown }).accountIds) && typeof (v as { name?: unknown }).name === 'string'));
  const openDetail = (g: Group) => setDetail({ vendor: g.accounts[0].accountId === NEOX_ACCOUNT ? null : g.vendor, accountIds: g.accounts.map((a) => a.accountId), name: nameOf(g.vendor, g.accounts[0].accountId) });

  const doExport = (format: 'csv' | 'json') => {
    const fn = api().directorUsageExport;
    if (!fn || exporting) return;
    setExporting(true);
    fn({ ...rq, format, zh, source, ...(filter ? { filter } : {}) })
      .then((r) => {
        if (r.ok) dispatchHint(zh ? `已导出 ${r.count ?? 0} 次运行` : `Exported ${r.count ?? 0} runs`, 'success');
        else if (!r.canceled) dispatchOpFailed({ op: zh ? '导出用量' : 'Export usage', message: r.error ?? '' });
      })
      .catch((e) => dispatchOpFailed({ op: zh ? '导出用量' : 'Export usage', message: String(e?.message ?? e) }))
      .finally(() => setExporting(false));
  };

  if (detail) return <DirectorUsageAgentPage {...detail} source={source} zh={zh} onBack={() => setDetail(null)} />;
  if (err) return <div className="nx-du-empty">{zh ? '读不到本机用量' : 'Could not read local usage'}</div>;
  if (!data) return <div className="nx-du"><div className="nx-uh-skel"><i /><i /><i /></div></div>;
  /* 这段时间一条都没有: 顶栏照留 (好换范围), 日历泥塑 + 一句 + 一键回到近 30 天 */
  if (!data.accounts.length && !filter && !(data.progress && !data.progress.done)) {
    return (
      <div className="nx-du">
        <div className="nx-du-top"><div className="nx-du-top-l"><HubRangePicker value={range} onChange={setRange} compare={compare} onCompare={setCompare} zh={zh} /></div></div>
        <div className="nx-uh-note">
          <img src={NeoxIllus.useCalendar} alt="" draggable={false} />
          <b>{zh ? '这几天没用过' : 'No usage in this range'}</b>
          <span>{zh ? `${rangeLabel(range, zh)}没有任何运行` : 'No runs in this range'}</span>
          {range.preset !== '30d' && <button type="button" className="nx-hb-btn2" onClick={() => setRange({ preset: '30d' })}>{zh ? '看近 30 天' : 'Show last 30 days'}</button>}
        </div>
      </div>
    );
  }

  /* 用量首页: 每家一条每天的序列 (有价目按花费, 整段都没价目按 tokens) */
  const useUsd = groups.some((g) => g.accounts.some((a) => a.daily.some((d) => (d.usd ?? 0) > 0)));
  /* 范围只有一天 (今天 / 昨天 / 某一天): 按小时画, 现在之后留白 */
  const hourly = days === 1 && groups.some((g) => g.accounts.some((a) => a.hourly));
  const series: DaySeries[] = groups.map((g) => {
    const n = hourly ? 24 : g.accounts[0]?.daily.length ?? 0;
    const days = Array.from({ length: n }, (_, i) => g.accounts.reduce((acc, a) => acc + ((hourly ? (useUsd ? a.hourly?.[i]?.usd : a.hourly?.[i]?.tokens) : useUsd ? a.daily[i]?.usd : a.daily[i]?.tokens ?? a.daily[i]?.output) ?? 0), 0));
    const logoId = g.key === 'neox' ? 'neox' : hubId(g.vendor) || null;
    const tone = ({ claude_code: 'claude', antigravity: 'agy', codex: 'codex', neox: 'neox' } as Record<string, string>)[g.key] ?? 'rest';
    return { key: g.key, name: nameOf(g.vendor, g.accounts[0].accountId), logoId, color: `var(--hb-c-${tone})`, days, usd: g.usd, tokens: g.cached + g.fresh + g.out };
  });
  const prevDays = prev ? Array.from({ length: prev.accounts[0]?.daily.length ?? 0 }, (_, i) => prev.accounts.reduce((acc, a) => acc + ((useUsd ? a.daily[i]?.usd : a.daily[i]?.tokens ?? a.daily[i]?.output) ?? 0), 0)) : null;
  const prevUsd = prev ? prev.accounts.reduce((acc, a) => acc + (a.totals.equivalentUsd ?? 0), 0) : null;
  const delta = prevUsd && sum.usd != null && prevUsd > 0 ? Math.round(((sum.usd - prevUsd) / prevUsd) * 100) : null;
  const prevLabel = (() => { const p = previousRange(range); return rangeLabel({ preset: 'custom', from: p.from, to: p.to }, zh); })();
  const picked = pickDay != null && pickDay < (series[0]?.days.length ?? 0) ? pickDay : null;
  const pickTotal = picked != null ? series.reduce((acc, x) => acc + (x.days[picked] ?? 0), 0) : null;
  const pickTokens = picked != null ? groups.reduce((acc, g) => acc + g.accounts.reduce((t, a) => t + (a.daily[picked]?.tokens ?? a.daily[picked]?.output ?? 0), 0), 0) : null;
  const pickRuns = picked != null ? groups.reduce((acc, g) => acc + g.accounts.reduce((t, a) => t + (a.daily[picked]?.runs ?? 0), 0), 0) : null;
  const rankRows = rankSort === 'tokens' ? [...series].sort((a, b) => b.tokens - a.tokens) : series;
  const dayKeys = groups[0]?.accounts[0]?.daily.map((d) => d.day) ?? [];
  const WEEK = zh ? '日一二三四五六' : 'SMTWTFS';
  const nowHour = range.preset === 'today' ? new Date().getHours() + new Date().getMinutes() / 60 : null;
  const dayLabels = hourly ? Array.from({ length: 24 }, (_, h) => `${String(h).padStart(2, '0')}:00`) : dayKeys.map((k) => { const [y, m, d] = k.split('-').map(Number); const t = new Date(y, m - 1, d); return zh ? `${m}/${d} 周${WEEK[t.getDay()]}` : `${m}/${d}`; });
  const axisTicks = hourly ? (zh ? ['0 时', '6', '12', '18', '24'] : ['0h', '6', '12', '18', '24']) : dayKeys.length <= 1 ? dayLabels.map((l) => l.split(' ')[0]) : [0, 0.25, 0.5, 0.75, 1].map((f) => { const k = dayKeys[Math.round(f * (dayKeys.length - 1))]; const [, m, d] = k.split('-').map(Number); return f === 1 ? (zh ? '今天' : 'Today') : `${m}/${d}`; });
  const usdTotal = sum.usd ?? 0;
  const filterProps = { zh, groups: facetGroups, only, setOnly, status, setStatus, models: facets?.models ?? [], model, setModel, count: runsTotal, accounts: facets?.accounts ?? [], source, setSource };
  const chipProps = { zh, groups: facetGroups, only, setOnly, status, setStatus, model, setModel, source, setSource };
  return (
    <div className="nx-du">
      <div className="nx-du-top">
        <div className="nx-du-top-l">
          <HubRangePicker value={range} onChange={setRange} compare={compare} onCompare={setCompare} levels={dayLevels} zh={zh} />
        </div>
        <span className="nx-hub-sp" />
        <RunFilter {...filterProps} />
        {/* 11-28 减元件: CSV / JSON 两颗按钮合成一个下载图标, 点开选格式 */}
        {api().directorUsageExport && (
          <button type="button" className={`nx-hb-icb${exportMenu ? ' is-on' : ''}`} disabled={exporting} aria-busy={exporting} aria-haspopup="menu"
            title={zh ? '导出这个范围内的全部运行' : 'Export every run in this range'} aria-label={zh ? '导出' : 'Export'}
            onClick={(e) => { const r = (e.currentTarget as HTMLElement).getBoundingClientRect(); setExportMenu({ x: r.right - 160, y: r.bottom + 4 }); }}>
            {Ico.down}
          </button>
        )}
        {exportMenu && (
          <ContextMenu at={exportMenu} onClose={() => setExportMenu(null)} items={[
            { key: 'csv', label: 'CSV', hint: zh ? '表格' : 'Spreadsheet', onSelect: () => doExport('csv') },
            { key: 'json', label: 'JSON', hint: zh ? '每次运行原始记录' : 'Raw runs', onSelect: () => doExport('json') },
            { key: 's', sep: true as const },
            /* 导出的范围一眼说清: 时间 · 来源 · 筛选 · 多少次 */
            { key: 'scope', label: [rangeLabel(range, zh), source === 'neox' ? (zh ? 'Mevrel 派的' : 'Via Mevrel') : (zh ? '本机' : 'Local'), filter ? (zh ? '已筛选' : 'Filtered') : '', zh ? `${runsTotal} 次` : `${runsTotal} runs`].filter(Boolean).join(' · '), disabled: true, onSelect: () => undefined },
          ]} />
        )}
      </div>

      <FilterChips {...chipProps} />
      {picked != null && (
        <div className="nx-uh-chips"><span className="nx-uh-chip">{dayLabels[picked]}<button type="button" aria-label={zh ? '回到整段' : 'Clear'} onClick={() => setPickDay(null)}>×</button></span></div>
      )}
      {/* 11-28 设计稿 · 用量首页: ① 总额 + 华夫格 ② 平滑堆叠面积 ③ 排行 (行内走势线); 逐次明细在那家的页里 */}
      {/* 筛完没东西: 同一个页面结构 (顶栏 / 筛选弹层不重挂, 正在改的筛选不会被关掉), 内容换成漏斗泥塑 + 一句 + 清除 */}
      {!data.accounts.length ? (
        <div className="nx-uh-note">
          <img src={NeoxIllus.useFunnel} alt="" draggable={false} />
          <b>{zh ? '无匹配记录' : 'No matching runs'}</b>
          <span>{zh ? `${rangeLabel(range, zh)}里没有符合这些条件的记录` : 'Nothing matches these filters in this range'}</span>
          <button type="button" className="nx-hb-btn2" onClick={() => { setOnly(null); setStatus('all'); setModel(null); setSource('local'); }}>{zh ? '清除筛选' : 'Clear filters'}</button>
        </div>
      ) : (<>
      <section className="nx-uh-hero nx-hb-plate">
        {data.progress && !data.progress.done && data.progress.bytesTotal > 0 && (
          /* 第一次读本机会话记录: 泥塑 + 一句 + 进度 (之后只读新增的) */
          <div className="nx-uh-scan">
            <img src={NeoxIllus.useScan} alt="" draggable={false} />
            <div>
              <b>{zh ? '第一次读取本机会话记录' : 'Reading local session logs'}</b>
              <span>{zh ? '之后只读新增的, 这一次稍慢' : 'Only new entries after this; first pass is slower'}</span>
              <i className="bar"><s style={{ transform: `scaleX(${data.progress.bytesDone / data.progress.bytesTotal})` }} /></i>
              <small>{(data.progress.bytesDone / 1e9).toFixed(1)} / {(data.progress.bytesTotal / 1e9).toFixed(1)} GB</small>
            </div>
          </div>
        )}
        <div className="nx-uh-top">
          <div>
            <div className="nx-uh-big" title={sum.placeholder ? (zh ? '部分价格还是估计值, 按 API 价折算' : 'Some prices are estimates (API prices)') : (zh ? '按 API 价折算' : 'At API prices')}>
              {picked != null && pickTotal != null
                ? <>{useUsd ? fmtUsdBig(pickTotal) : fmtTokens(pickTotal)}{useUsd && <sup>≈</sup>}</>
                : <><RollingNumber value={sum.usd} format={fmtUsdBig} empty={DASH} />{sum.usd != null && <sup>≈</sup>}</>}
            </div>
            <div className="nx-uh-sub">
              {picked != null
                ? <><b>{dayLabels[picked]}</b> · {fmtTokens(pickTokens ?? 0)} tokens · {zh ? `${pickRuns} 次` : `${pickRuns} runs`}</>
                : compare && delta != null
                ? <><span className={`nx-uh-dlt${delta > 0 ? ' is-up' : delta < 0 ? ' is-down' : ''}`}>{delta === 0 ? (zh ? '持平' : 'Flat') : `${delta > 0 ? '↑' : '↓'} ${Math.abs(delta)}%`}</span>{zh ? `上一段 ${fmtUsdBig(prevUsd)}` : `prev ${fmtUsdBig(prevUsd)}`}</>
                : <>{fmtTokens(sum.tok)} tokens · {zh ? `${runsTotal} 次运行` : `${runsTotal} runs`}</>}
            </div>
          </div>
          <Waffle cached={sum.cached} fresh={sum.fresh} out={sum.out} zh={zh} fmt={(n) => fmtTokens(n)} />
        </div>
        <StackArea series={series} dayLabels={dayLabels} zh={zh} money={(v) => (useUsd ? fmtUsdAxis(v) : fmtTokens(v))} focus={hoverKey} prev={compare && !hourly ? prevDays : null} now={nowHour} picked={picked} onPickDay={hourly ? undefined : (i) => setPickDay(picked === i ? null : i)} />
        <div className="nx-uh-x">{axisTicks.map((t, i) => <span key={i}>{t}</span>)}</div>
        {compare && prevDays && (
          <div className="nx-uh-lgd"><span><i className="ln" />{rangeLabel(range, zh)}</span><span><i className="ln is-prev" />{prevLabel}</span></div>
        )}
      </section>
      {only && data.breakdown ? (() => {
        const g0 = groups[0];
        const color = series[0]?.color ?? 'var(--hb-c-rest)';
        const toRow = (b: Bucket, logo: string | null): DaySeries => ({ key: b.key, name: b.key.replace(/^[^:]+:/, '').replace(/^~\//, ''), logoId: logo, color, days: [], usd: b.usd, tokens: b.cached + b.fresh + b.output });
        const models = data.breakdown.byModel.slice(0, 6).map((b) => toRow(b, g0 ? hubId(g0.vendor) : null));
        const accs = data.breakdown.byAccount.length > 1 ? data.breakdown.byAccount.map((b) => toRow(b, null)) : [];
        return (<>
          <RankTable rows={models} zh={zh} money={fmtUsd} tok={(n) => fmtTokens(n)} sort={rankSort} onSort={setRankSort} onHover={() => undefined} onOpen={(k) => setModel(k)} colLabel="" head={zh ? '模型' : 'Model'} mono />
          {accs.length > 0 && <RankTable rows={accs} zh={zh} money={fmtUsd} tok={(n) => fmtTokens(n)} sort={rankSort} onSort={setRankSort} onHover={() => undefined} onOpen={(k) => setOnly(k)} colLabel="" head={zh ? '账号' : 'Account'} />}
        </>);
      })() : <RankTable rows={rankRows} zh={zh} money={fmtUsd} tok={(n) => fmtTokens(n)} sort={rankSort} onSort={setRankSort}
        onHover={setHoverKey} onOpen={(k) => { const g = groups.find((x) => x.key === k); if (g) openDetail(g); }}
        mark={picked} valueFor={picked != null ? (r) => { const g = groups.find((x) => x.key === r.key); const v = r.days[picked] ?? 0; const t = g ? g.accounts.reduce((acc, a) => acc + (a.daily[picked]?.tokens ?? a.daily[picked]?.output ?? 0), 0) : 0; return useUsd ? { usd: v, tokens: t } : { usd: null, tokens: t }; } : undefined}
        colLabel={picked != null ? dayLabels[picked].split(' ')[0] : hourly ? (zh ? '今天' : 'Today') : range.preset === 'custom' ? (zh ? `这 ${days} 天` : `${days}d`) : (zh ? `近 ${days} 天` : `${days}d`)} />}
      </>)}
    </div>
  );
};

export default DirectorUsageView;
