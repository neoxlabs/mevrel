import React from 'react';
import { createPortal } from 'react-dom';
import { hubLogo } from '../../agentHub/hubLogos';
import { HubIcon, resetAt } from './hubControls';
import { usePersistedState, oneOf } from './usePersistedState';
import { curSym, rowGauge } from './hubAcctModel';

type Win = { label: string; usedPercent: number; resetsAt: number | null; estimated?: boolean; group?: string; window?: string; models?: string[]; note?: string; windowMinutes?: number; count?: { used: number; total: number; unit?: string } };
export type RosterRow = {
  agentId: string; plan?: string; usedPercent: number | null; resetsAt: number | null; windows: Win[]; hint?: string; pending?: boolean;
  /** 失败时的可执行动作 (去设置 / 打开官网 / 重新登录) */
  action?: { kind: 'open-settings' | 'open-url' | 'relogin' | 'refresh'; label: string; url?: string; agentId?: string };
  accounts?: Array<{ label: string; usedPercent: number | null; windows?: Win[]; plan?: string; active?: boolean }>; at: number; history?: Array<number | null>;
  balance?: { currency: string; amount: number };
  /** 近 30 天每天最后的余额 (余额跑道) */
  balanceHistory?: Array<number | null>;
  /** 积分型 (WorkBuddy): 剩余 / 总量; 有它时总览条显示积分数而不是 % */
  credits?: { remaining: number; total: number; unit: 'credit'; packs?: Array<{ name: string; remaining: number; total: number; expiresAt?: number }> };
};
type Pref = { show: boolean; agent: string; metric?: 'used' | 'left' };
type Api = { agentHubQuotaRoster?: (force?: boolean) => Promise<RosterRow[]>; quotaPopoverPref?: (patch?: Partial<Pref>) => Promise<Pref> };
const api = (): Api => ((window as unknown as { neox?: Api }).neox ?? {});

const NAME: Record<string, string> = { codex: 'Codex', claude_code: 'Claude', antigravity: 'Antigravity', zcode: 'ZCode', workbuddy: 'WorkBuddy', kimi_code: 'Kimi', deepseek_harness: 'DeepSeek' };
const PLAN: Record<string, string> = { plus: 'Plus', pro: 'Pro', team: 'Team', free: 'Free', business: 'Business', enterprise: 'Enterprise', max: 'Max' };
const tone = (p: number | null) => (p === null ? '' : p >= 95 ? ' is-hot' : p >= 80 ? ' is-warn' : '');
const left = (t: number | null, zh: boolean) => resetAt(t, zh);
const ago = (t: number | undefined, zh: boolean) => {
  if (!t) return '';
  const m = Math.max(0, Math.round((Date.now() - t) / 60_000));
  return m < 1 ? (zh ? '刚刚更新' : 'just now') : m < 60 ? (zh ? `${m} 分钟前更新` : `${m}m ago`) : (zh ? `${Math.round(m / 60)} 小时前更新` : `${Math.round(m / 60)}h ago`);
};
const planOf = (p?: string) => (p ? PLAN[p.toLowerCase()] ?? p : '');
/** 积分显示: 上千取整, 小数最多两位 (1993.08000002 → 1,993) */
const creditText = (v: number) => (v >= 100 ? Math.round(v).toLocaleString() : String(Math.round(v * 100) / 100));
/** 一行的「已用 %」: 积分型按总量折算, 只用于排序 / 色调 */
const rowPct = (r: RosterRow): number => r.usedPercent ?? (r.credits && r.credits.total > 0 ? Math.round((1 - r.credits.remaining / r.credits.total) * 100) : -1);
/** 顶栏偏好是「剩余」时把已用 % 反过来显示; Hub 里没偏好就照已用 */
const shownPct = (p: number, pref?: Pref | null) => (pref?.metric === 'left' ? 100 - p : p);
const isRows = (v: unknown): v is RosterRow[] | null => v === null || (Array.isArray(v) && v.every((r) => r && typeof r.agentId === 'string' && Array.isArray(r.windows)));

/* C-25 列表行尾的小额度条跟总览条共用一份: 总览条每次取到就发给各行 */
let shared: RosterRow[] | null = null;
const rowSubs = new Set<(v: RosterRow[] | null) => void>();
const publish = (v: RosterRow[] | null) => { shared = v; rowSubs.forEach((f) => f(v)); };
/** 总览那份的全部行 (余额用完时列「先换别家接活」用) */
export function useQuotaRows(): RosterRow[] | null {
  const [v, setV] = React.useState<RosterRow[] | null>(shared);
  React.useEffect(() => { rowSubs.add(setV); setV(shared); return () => { rowSubs.delete(setV); }; }, []);
  return v;
}

export function useQuotaRow(agentId: string): RosterRow | null {
  const [v, setV] = React.useState<RosterRow[] | null>(shared);
  React.useEffect(() => { rowSubs.add(setV); setV(shared); return () => { rowSubs.delete(setV); }; }, []);
  return v?.find((r) => r.agentId === agentId) ?? null;
}

/** C-25 行尾: 最紧窗口的细条 + %, 悬停出这家每个窗口 (几点重置) */
export const RowQuota: React.FC<{ agentId: string; zh: boolean; onOpen: () => void }> = ({ agentId, zh, onOpen }) => {
  const r = useQuotaRow(agentId);
  /* 11-28 设计稿: 行尾 ④ 是一个迷你仪表 ——
   *   窗口 / 次数 → 迷你双轨 (上 = 窗口时间过了多少, 下 = 还剩多少) + %; 积分 → 迷你包条 + %; 钱包 / 令牌 → 金额 (见底红); 查不到 → —
   * 宽 96 固定, 每行都在, 一列对齐。点它 = 额度小卡 (按类型列每个窗口 / 积分包 / 次数), 卡底「打开详情」才跳页 */
  const g = r ? rowGauge(r, zh) : ({ kind: 'none', hint: '' } as const);
  const tone = g.kind === 'window' || g.kind === 'credits' ? (g.tone === 'hot' ? ' is-hot' : g.tone === 'warn' ? ' is-warn' : '') : g.kind === 'money' && g.low ? ' is-hot' : '';
  const label = g.kind === 'window' || g.kind === 'credits' ? `${zh ? '剩余' : 'Left'} ${g.left}%` : g.kind === 'money' ? g.text : g.hint;
  const btn = React.useRef<HTMLButtonElement>(null);
  const [at, setAt] = React.useState<{ x: number; y: number } | null>(null);
  return (
    <>
      <button ref={btn} type="button" className={`nx-mg${tone}${g.kind === 'none' ? ' is-none' : ''}${at ? ' is-on' : ''}`}
        onClick={(e) => { e.stopPropagation(); if (!r) { onOpen(); return; } const b = btn.current!.getBoundingClientRect(); setAt(at ? null : { x: Math.max(8, b.right - 260), y: b.bottom + 6 }); }}
        aria-label={label} aria-haspopup="dialog" aria-expanded={!!at} title={label}>
        {(g.kind === 'window' || g.kind === 'credits') && (
          <svg className="nx-mg-ring" viewBox="0 0 16 16" width="15" height="15" aria-hidden>
            <circle cx="8" cy="8" r="6" className="bg" />
            {g.left > 0 && <circle cx="8" cy="8" r="6" className="fg" pathLength={100} strokeDasharray="100 100" style={{ strokeDashoffset: 100 - Math.max(3, g.left) }} transform="rotate(-90 8 8)" />}
          </svg>
        )}
        <b>{g.kind === 'window' || g.kind === 'credits' ? `${g.left}%` : g.kind === 'money' ? g.text : ''}</b>
      </button>
      {at && r && <QuotaCard r={r} zh={zh} at={at} anchor={btn} onClose={() => setAt(null)} onOpen={() => { setAt(null); onOpen(); }} />}
    </>
  );
};

/** ④ 的额度小卡: 按类型列 —— 窗口 (几点重置 · 剩 %) / 积分包 (过期 · 剩多少) / 次数 (剩几次); 底下一句提醒 + 打开详情 */
const QuotaCard: React.FC<{ r: RosterRow; zh: boolean; at: { x: number; y: number }; anchor: React.RefObject<HTMLElement | null>; onClose: () => void; onOpen: () => void }> = ({ r, zh, at, anchor, onClose, onOpen }) => {
  const ref = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    const down = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node) && !anchor.current?.contains(e.target as Node)) onClose(); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('mousedown', down, true); window.addEventListener('keydown', key);
    return () => { window.removeEventListener('mousedown', down, true); window.removeEventListener('keydown', key); };
  }, [anchor, onClose]);
  const kind = r.credits ? (zh ? '积分' : 'credits') : r.windows.some((w) => /余 \d/.test(w.note ?? '')) ? (zh ? '次数' : 'counts') : r.balance ? (zh ? '余额' : 'balance') : '';
  const rows = r.windows.slice(0, 6).map((w) => {
    const count = w.note?.match(/余\s*([\d.,]+)/)?.[1];
    const left = Math.max(0, 100 - Math.round(w.usedPercent));
    const n = count ? Number(count.replace(/,/g, '')) : null;
    const num = n === null ? null : (n >= 100 ? Math.round(n).toLocaleString() : String(Math.round(n * 100) / 100));
    const total = w.note?.match(/\/\s*([\d.,]+)/)?.[1];
    const value = r.credits ? (num ?? `${left}%`) : num ? `${num}${zh ? ' 次' : ''}` : `${w.estimated ? '~' : ''}${left}%`;
    /* 小字: 有重置时间写重置; 积分 / 次数写「共 N」; 都没有才写「还没开始计」 */
    const sub = resetAt(w.resetsAt, zh) || (total ? (zh ? `共 ${Math.round(Number(total.replace(/,/g, ''))).toLocaleString()}` : `of ${total}`) : r.credits ? '' : (zh ? '未开始' : 'not started'));
    return { label: w.group ? `${w.group} · ${w.window ?? ''}` : w.label, sub, value, tone: tone(w.usedPercent) };
  });
  const tight = r.windows.length ? r.windows.reduce((a, w) => (w.usedPercent > a.usedPercent ? w : a)) : null;
  const foot = r.balance ? (r.balance.amount <= 0 ? (zh ? '余额用完了, 派活会失败' : 'Out of balance') : r.balance.amount < 1 ? (zh ? '余额快用完了' : 'Balance nearly empty') : '')
    : tight && tight.usedPercent >= 80 ? (zh ? `${tight.label}只剩 ${100 - Math.round(tight.usedPercent)}%` : `${tight.label}: ${100 - Math.round(tight.usedPercent)}% left`) : r.hint ?? '';
  return createPortal(
    <div ref={ref} className="nx-qc" role="dialog" style={{ left: at.x, top: at.y }} onClick={(e) => e.stopPropagation()}>
      <div className="nx-qc-h"><b>{NAME[r.agentId] ?? r.agentId}</b><em>{[planOf(r.plan), kind, ago(r.at, zh)].filter(Boolean).join(' · ')}</em></div>
      {r.balance && <div className="nx-qc-r"><span>{zh ? '余额' : 'Balance'}</span><small /><b className={r.balance.amount < 1 ? 'is-hot' : ''}>{curSym(r.balance.currency)}{r.balance.amount.toFixed(2)}</b></div>}
      {rows.map((x, i) => <div key={i} className="nx-qc-r"><span>{x.label}</span><small>{x.sub}</small><b className={x.tone.trim()}>{x.value}</b></div>)}
      {!rows.length && !r.balance && <div className="nx-qc-r"><span>{r.hint ?? (zh ? '暂无额度信息' : 'No quota info')}</span><small /><b>—</b></div>}
      <div className="nx-qc-f"><span className={foot && !r.hint ? 'is-warn' : ''}>{foot}</span><span className="nx-hub-sp" /><button type="button" onClick={onOpen}>{zh ? '打开详情' : 'Details'} ›</button></div>
    </div>,
    document.body,
  );
};

const Bar: React.FC<{ p: number }> = ({ p }) => (
  <i className="nx-qs-bar" aria-hidden><b style={{ transform: `scaleX(${Math.max(0.02, Math.min(1, p / 100))})` }} /></i>
);

/** 明细里的一条窗口: 名字 / 几点重置 · 细条 · 已用 % (反重力多一行组里的模型) */
const WinRow: React.FC<{ w: Win; zh: boolean; title?: string; metric?: 'used' | 'left' }> = ({ w, zh, title, metric = 'used' }) => (
  <div className={`nx-qs-win${tone(w.usedPercent)}`}>
    <div className="nx-qs-win-top">
      <b>{title ?? w.label}</b>
      <small>{left(w.resetsAt, zh) || (zh ? '未开始' : 'not started')}</small>
      <span className="nx-hub-sp" />
      <em>{w.estimated ? '~' : ''}{metric === 'left' ? 100 - w.usedPercent : w.usedPercent}%</em>
    </div>
    <i className="nx-qs-win-bar" aria-hidden><b style={{ transform: `scaleX(${Math.max(0.015, Math.min(1, w.usedPercent / 100))})` }} /></i>
    {w.note && <small className="nx-qs-win-models">{w.note}</small>}
    {w.models && w.models.length > 0 && <small className="nx-qs-win-models">{w.models.join(' · ')}</small>}
  </div>
);

/** C-09 近 7 / 30 / 90 天每天最紧窗口的峰值: 小柱 (今天实色), 悬停看那天几 % */
const History: React.FC<{ h: Array<number | null>; zh: boolean }> = ({ h, zh }) => {
  const [days, setDays] = React.useState<7 | 30 | 90>(7);
  const data = h.slice(-days);
  const day = (i: number) => { const d = new Date(); d.setDate(d.getDate() - (data.length - 1 - i)); return d; };
  const wk = zh ? '日一二三四五六' : 'SMTWTFS';
  return (
    <div className="nx-qs-week">
      <div className="nx-qs-hist-hd">
        <small>{zh ? '每天峰值' : 'Daily peak'}</small>
        {([7, 30, 90] as const).map((d) => (
          <button key={d} type="button" className={days === d ? 'is-on' : ''} onClick={() => setDays(d)}>{zh ? `${d}天` : `${d}d`}</button>
        ))}
      </div>
      <div className={`nx-qs-week-bars${days > 7 ? ' is-long' : ''}`}>
        {data.map((p, i) => (
          <span key={i} className={`nx-qs-wk${i === data.length - 1 ? ' is-today' : ''}${tone(p)}`} title={`${day(i).getMonth() + 1}/${day(i).getDate()} · ${p === null ? (zh ? '没记录' : 'no data') : `${p}%`}`}>
            <i style={{ transform: `scaleY(${p === null ? 0 : Math.max(0.04, p / 100)})`, animationDelay: `${i * 30}ms` }} />
            {days === 7 && <em>{wk[day(i).getDay()]}</em>}
          </span>
        ))}
      </div>
    </div>
  );
};

export function useQuotaRoster(publishRows: boolean): { rows: RosterRow[] | null; busy: boolean; load: (force?: boolean) => Promise<void> } {
  const [rows, setRows] = usePersistedState<RosterRow[] | null>('hub:quota:rows', null, isRows);
  const [busy, setBusy] = React.useState(false);
  const load = React.useCallback(async (force = false) => {
    setBusy(true);
    try {
      const r = await Promise.race([api().agentHubQuotaRoster?.(force), new Promise<null>((ok) => window.setTimeout(() => ok(null), force ? 45_000 : 15_000))]);
      if (r) setRows(r);
    } finally { setBusy(false); }
  }, [setRows]);
  /* 已关闭每分钟后台轮询，仅在打开时读一次本地估算或手动点击刷新 */
  React.useEffect(() => { void load(); }, [load]);
  React.useEffect(() => { if (publishRows) publish(rows); }, [rows, publishRows]);
  return { rows, busy, load };
}

/** standalone = Mac 顶栏面板窗口里: 没有条, 面板一直开着铺满小窗, 不会悬停关 */
export const HubQuotaStrip: React.FC<{ zh: boolean; onOpen: (agentId: string) => void; standalone?: boolean }> = ({ zh, onOpen, standalone }) => {
  const { rows, busy, load } = useQuotaRoster(!standalone);
  const [open, setOpen] = React.useState(!!standalone);
  const [detail, setDetail] = React.useState<string | null>(null);
  const [sort, setSort] = usePersistedState<'used' | 'name'>('hub:quota:sort', 'used', oneOf('used', 'name'));
  /* D-05 顶栏面板里: 顶栏显不显示 % / 钉哪一家 (只在顶栏面板里给, Hub 里的条不需要) */
  const [pref, setPref] = React.useState<Pref | null>(null);
  React.useEffect(() => { if (standalone) void api().quotaPopoverPref?.().then(setPref).catch(() => {}); }, [standalone]);
  const patchPref = (p: Partial<Pref>) => { setPref((o) => (o ? { ...o, ...p } : o)); void api().quotaPopoverPref?.(p).then(setPref).catch(() => {}); };
  /* 悬停开, 离开 220ms 后关 (移到面板上不关); 关了回到列表页 */
  const closeT = React.useRef<number | null>(null);
  const [pinned, setPinned] = React.useState(false);
  const [minH, setMinH] = React.useState<number | undefined>(undefined);
  const panelRef = React.useRef<HTMLDivElement>(null);
  const enter = () => { if (closeT.current) window.clearTimeout(closeT.current); setOpen(true); };
  const leave = () => { if (pinned || standalone) return; closeT.current = window.setTimeout(() => { setOpen(false); setDetail(null); }, 260); };
  const close = React.useCallback(() => { if (standalone) { setDetail(null); return; } setOpen(false); setDetail(null); setPinned(false); setMinH(undefined); }, [standalone]);
  /* 失败动作: 打开官网 / 跳到那家的设置 (详情页里有设置入口) */
  const runAction = (a: NonNullable<RosterRow['action']>) => {
    if (a.kind === 'open-url' && a.url) { void (window as unknown as { neox?: { surfaceOpenExternal?: (u: string) => unknown } }).neox?.surfaceOpenExternal?.(a.url); return; }
    if (a.agentId) { close(); onOpen(a.agentId); }
  };
  /* 顶栏面板每次弹出: 回到列表页, 现取一次 */
  React.useEffect(() => {
    if (!standalone) return;
    return (window as unknown as { neox?: { onQuotaPopoverShown?: (cb: () => void) => () => void } }).neox?.onQuotaPopoverShown?.(() => { setDetail(null); void load(); });
  }, [standalone, load]);
  const openDetail = (id: string) => { setMinH(panelRef.current?.offsetHeight); setPinned(true); setDetail(id); };
  React.useEffect(() => {
    if (!pinned) return;
    const out = (e: MouseEvent) => { if (!panelRef.current?.parentElement?.contains(e.target as Node)) close(); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    window.addEventListener('mousedown', out); window.addEventListener('keydown', esc);
    return () => { window.removeEventListener('mousedown', out); window.removeEventListener('keydown', esc); };
  }, [pinned, close]);
  if (!rows || rows.length === 0) return null;
  const sorted = [...rows].sort((a, b) => (sort === 'name' ? (NAME[a.agentId] ?? a.agentId).localeCompare(NAME[b.agentId] ?? b.agentId) : rowPct(b) - rowPct(a)));
  const d = detail ? rows.find((r) => r.agentId === detail) ?? null : null;
  /* 11-28 对齐 Orca: 有 ≥80% 的家就在面板顶部提示 */
  const near = rows.filter((r) => r.usedPercent !== null && r.usedPercent >= 80).length;

  return (
    <div className={`nx-qs${standalone ? ' is-standalone' : ''}`} onMouseEnter={enter} onMouseLeave={leave}>
      {!standalone && <button type="button" className="nx-qs-strip" aria-expanded={open} onClick={() => (open ? close() : setOpen(true))} title={zh ? '各家额度' : 'Quota'}>
        {sorted.map((r) => (
          <span key={r.agentId} className={`nx-qs-chip${tone(r.usedPercent)}${r.pending ? ' is-pending' : ''}`}>
            <img src={hubLogo(r.agentId)} alt="" draggable={false} />
            {r.usedPercent !== null ? <b>{shownPct(r.usedPercent, pref)}<small>%</small></b>
              /* 积分型 (WorkBuddy): 直接显示剩余积分数 */
              : r.credits ? <b><small>{zh ? '积分 ' : 'cr '}</small>{creditText(r.credits.remaining)}</b>
              /* B-05 钱包型直接显示余额 (¥ / $ 按币种), 不到 1 块标红 */
              : r.balance ? <b className={r.balance.amount < 1 ? 'is-low' : ''}><small>{curSym(r.balance.currency)}</small>{r.balance.amount >= 100 ? Math.round(r.balance.amount) : r.balance.amount.toFixed(r.balance.amount >= 10 ? 0 : 2)}</b>
              : <em aria-label={r.hint}>—</em>}
          </span>
        ))}
      </button>}
      {open && (
        <div className="nx-qs-panel" role="dialog" ref={panelRef} style={minH ? { minHeight: minH } : undefined}>
          {!d ? (
            <div className="nx-qs-page" key="list">
              <header>
                <b>{zh ? '使用量' : 'Usage'}</b><small>{zh ? '· 所有 Agent' : '· all agents'}</small>
                {near > 0 && <span className="nx-qs-near" title={zh ? '有家额度已用 80% 以上' : 'At least one agent is above 80%'}>⚠ {near}</span>}
                <button type="button" className={`nx-qs-ic${busy ? ' is-busy' : ''}`} disabled={busy} title={zh ? '现在问一遍' : 'Refresh now'} onClick={() => void load(true)}>{HubIcon.resume}</button>
                <span className="nx-hub-sp" />
                {standalone && pref && (
                  <button type="button" className={`nx-qs-mb${pref.show ? ' is-on' : ''}`} onClick={() => patchPref({ show: !pref.show })}
                    title={pref.show ? (zh ? '顶栏图标旁显示已用 % (点了关掉)' : 'Showing % in the menu bar') : (zh ? '顶栏只留图标 (点了显示 %)' : 'Icon only')}>
                    <svg viewBox="0 0 14 14" width="12" height="12" aria-hidden><rect x="1.5" y="2.5" width="11" height="9" rx="2" fill="none" stroke="currentColor" strokeWidth="1.2" /><path d="M1.5 5h11" stroke="currentColor" strokeWidth="1.2" /></svg>
                    {pref.show ? '%' : (zh ? '关' : 'Off')}
                  </button>
                )}
                {standalone && pref && (
                  <button type="button" className={`nx-qs-mb${(pref.metric ?? 'used') === 'left' ? ' is-on' : ''}`} onClick={() => patchPref({ metric: (pref.metric ?? 'used') === 'used' ? 'left' : 'used' })}
                    title={zh ? '切换显示「已用 %」还是「剩余 %」' : 'Show used or left percent'}>
                    {(pref.metric ?? 'used') === 'left' ? (zh ? '剩余' : 'Left') : (zh ? '已用' : 'Used')}
                  </button>
                )}
                <button type="button" className="nx-qs-sort" onClick={() => setSort(sort === 'used' ? 'name' : 'used')} title={zh ? '切换排序' : 'Sort'}>
                  {sort === 'used' ? (zh ? '已用' : 'Used') : (zh ? '名字' : 'Name')}
                  <svg viewBox="0 0 12 12" width="11" height="11" aria-hidden><path d="M4 2v8M2 8l2 2 2-2M8 10V2M6 4l2-2 2 2" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" /></svg>
                </button>
              </header>
              <div className="nx-qs-list">
                {sorted.map((r, i) => (
                  <button key={r.agentId} type="button" className="nx-qs-row" style={{ animationDelay: `${i * 25}ms` }} onClick={() => openDetail(r.agentId)}>
                    <img src={hubLogo(r.agentId)} alt="" draggable={false} />
                    <span className="nx-qs-name">{NAME[r.agentId] ?? r.agentId}{planOf(r.plan) && <small> · {planOf(r.plan)}</small>}</span>
                    {r.usedPercent !== null ? (
                      <span className={`nx-qs-val${tone(r.usedPercent)}`}>
                        <small>{left(r.resetsAt, zh)}</small><Bar p={r.usedPercent} /><b>{shownPct(r.usedPercent, pref)}%</b>
                      </span>
                    ) : r.credits ? (
                      <span className={`nx-qs-val${tone(rowPct(r))}`}>
                        <small>{zh ? `剩 ${creditText(r.credits.remaining)} / ${creditText(r.credits.total)}` : `${creditText(r.credits.remaining)} of ${creditText(r.credits.total)}`}</small>
                        <Bar p={rowPct(r)} /><b>{creditText(r.credits.remaining)}</b>
                      </span>
                    ) : <span className={`nx-qs-hint${r.pending ? ' is-pending' : ''}`}>{r.hint}{r.action && <em className="nx-qs-act">{r.action.label} ›</em>}</span>}
                    {standalone && pref?.show && r.usedPercent !== null && (
                      <span role="button" tabIndex={0} className={`nx-qs-pin${pref.agent === r.agentId ? ' is-on' : ''}`}
                        title={pref.agent === r.agentId ? (zh ? '顶栏盯着这家 (点了改回「最紧那家」)' : 'Pinned to menu bar') : (zh ? '顶栏只显示这家' : 'Show this one in the menu bar')}
                        onClick={(e) => { e.stopPropagation(); patchPref({ agent: pref.agent === r.agentId ? 'auto' : r.agentId }); }}
                        onKeyDown={(e) => { if (e.key === 'Enter') { e.stopPropagation(); patchPref({ agent: pref.agent === r.agentId ? 'auto' : r.agentId }); } }}>
                        <svg viewBox="0 0 12 12" width="11" height="11" aria-hidden><path d="M4.5 1.5h3l-.5 3 2 1.5v1H3v-1l2-1.5-.5-3zM6 7v3.5" fill={pref.agent === r.agentId ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.1" strokeLinejoin="round" strokeLinecap="round" /></svg>
                      </span>
                    )}
                    <svg className="nx-qs-go" viewBox="0 0 12 12" width="10" height="10" aria-hidden><path d="M4.5 3 7.5 6l-3 3" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" /></svg>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="nx-qs-page is-detail" key={d.agentId}>
              <header>
                <button type="button" className="nx-qs-ic" onClick={() => setDetail(null)} aria-label={zh ? '返回' : 'Back'} title={zh ? '返回' : 'Back'}>
                  <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden><path d="M7.5 2.5 4 6l3.5 3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
                </button>
                <img className="nx-qs-dlogo" src={hubLogo(d.agentId)} alt="" draggable={false} />
                <b>{NAME[d.agentId] ?? d.agentId}</b>{planOf(d.plan) && <small>· {planOf(d.plan)}</small>}
                <small className="nx-qs-updated">{ago(d.at, zh)}</small>
                <span className="nx-hub-sp" />
                <button type="button" className={`nx-qs-ic${busy ? ' is-busy' : ''}`} disabled={busy} title={zh ? '现在问一遍' : 'Refresh now'} onClick={() => void load(true)}>{HubIcon.resume}</button>
              </header>
              <div className="nx-qs-dbody">
                {d.accounts && d.accounts.length > 1 ? d.accounts.map((a) => (
                  <section key={a.label} className="nx-qs-acc">
                    <h5>{a.label}{a.active && <em>{zh ? '当前' : 'active'}</em>}{planOf(a.plan) && <small> · {planOf(a.plan)}</small>}</h5>
                    {(a.windows ?? []).length ? a.windows!.map((w) => <WinRow key={w.label} w={w} zh={zh} metric={pref?.metric ?? 'used'} />) : <p className="nx-qs-empty">{zh ? '暂无订阅额度' : 'No plan quota'}</p>}
                  </section>
                )) : d.windows.length ? (
                  /* 反重力: 按组列, 每组下面写共用这份额度的模型 */
                  d.windows.map((w) => <WinRow key={w.label} w={w} zh={zh} metric={pref?.metric ?? 'used'} title={w.group ? `${w.group} · ${w.window}` : undefined} />)
                ) : <p className="nx-qs-empty">{d.hint ?? (zh ? '暂无额度信息' : 'No quota info')}</p>}
                {d.action && <button type="button" className="nx-qs-actbtn" onClick={() => runAction(d.action!)}>{d.action.label} ›</button>}
                {d.history && <History h={d.history} zh={zh} />}
              </div>
              <button type="button" className="nx-qs-open" onClick={() => { close(); onOpen(d.agentId); }}>{standalone ? (zh ? '在 Mevrel 打开' : 'Open in Mevrel') : (zh ? '打开详情' : 'Open details')} ›</button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
