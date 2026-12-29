/**
 * Agent Hub 详情页的「账号」卡 (G-06): Codex / Claude Code 同一家多个订阅。
 *   每个账号一行: 状态点 · 目录短名 · 档位; 非默认的可以删 (只删登记, 不动目录)。
 *   「加一个账号」= 开 ~/.codex-2 这种新目录 + 在终端里拉起它的官方登录; 登好自动刷新。
 *   按仓库用哪个账号在对话里说 (director_lineup pin), 这里不放开关。
 */

import React from 'react';

type Row = { id: string; configDir: string; isDefault: boolean; label?: string; loggedIn: 'yes' | 'no' | 'unknown'; plan: string | null; authKind: string; planSource?: string; planKnown?: boolean };
type Resp = { ok: boolean; error?: string; gate?: boolean; accounts: Row[]; multi?: boolean; planOptions?: Array<{ id: string; label: string }> };
type Api = {
  directorAccounts?: (req: { agent: string; action?: 'add' | 'remove' | 'plan'; id?: string; planId?: string }) => Promise<Resp>;
  onDirectorLoginDone?: (cb: (p: { status: string }) => void) => () => void;
};
const api = (): Api => ((window as unknown as { neox?: Api }).neox ?? {});
const short = (p: string) => p.replace(/^.*[\\/]/, '');

/** 档位高低: 按选项顺序画 1~4 格 (Free 一格 … Enterprise 满格), 一眼看出是哪一档 */
const Tier: React.FC<{ i: number; n: number }> = ({ i, n }) => {
  const lv = n <= 1 ? 4 : Math.max(1, Math.round(((i + 1) / n) * 4));
  return <span className="nx-plan-tier" aria-hidden>{[0, 1, 2, 3].map((k) => <i key={k} className={k < lv ? 'is-on' : ''} style={{ height: 4 + k * 2 }} />)}</span>;
};

const PlanPicker: React.FC<{ value: string; options: Array<{ id: string; label: string }>; isZh: boolean; disabled?: boolean; onPick: (id: string) => void }> = ({ value, options, isZh, disabled, onPick }) => {
  const [open, setOpen] = React.useState(false);
  const [hi, setHi] = React.useState(0);
  const ref = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    if (!open) return;
    setHi(Math.max(0, options.findIndex((o) => o.id === value)));
    const down = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
      else if (e.key === 'ArrowDown') { e.preventDefault(); setHi((h) => Math.min(options.length - 1, h + 1)); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); setHi((h) => Math.max(0, h - 1)); }
      else if (e.key === 'Enter') { e.preventDefault(); setHi((h) => { const o = options[h]; if (o) { setOpen(false); if (o.id !== value) onPick(o.id); } return h; }); }
    };
    window.addEventListener('mousedown', down, true);
    window.addEventListener('keydown', key);
    return () => { window.removeEventListener('mousedown', down, true); window.removeEventListener('keydown', key); };
  }, [open, options, value, onPick]);
  const curIdx = options.findIndex((o) => o.id === value);
  const cur = options[curIdx];
  return (
    <div className="nx-plan" ref={ref}>
      <button type="button" className={`nx-plan-btn${cur ? '' : ' is-empty'}${open ? ' is-open' : ''}`} disabled={disabled} aria-haspopup="listbox" aria-expanded={open}
        title={isZh ? '认不出档位，选一次' : 'Plan not detected — pick it once'} onClick={() => setOpen((o) => !o)}>
        {cur ? <Tier i={curIdx} n={options.length} /> : <i className="nx-plan-dot" aria-hidden />}
        <span>{cur?.label ?? (isZh ? '选档位' : 'Pick plan')}</span>
        <svg width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden><path d="M3 4.5 6 7.5l3-3" /></svg>
      </button>
      {open && (
        <div className="nx-plan-menu" role="listbox">
          {options.map((o, i) => (
            <button key={o.id} type="button" role="option" aria-selected={o.id === value} className={`${o.id === value ? 'is-on' : ''}${i === hi ? ' is-hi' : ''}`}
              onMouseEnter={() => setHi(i)} onClick={() => { setOpen(false); if (o.id !== value) onPick(o.id); }}>
              <Tier i={i} n={options.length} />
              <span>{o.label}</span>
              {o.id === value && <svg className="nx-plan-ck" width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="m3.5 8.5 3 3 6-7" /></svg>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
};

export const HubAccountsCard: React.FC<{ agentId: string; isZh: boolean }> = ({ agentId, isZh }) => {
  const [rows, setRows] = React.useState<Row[] | null>(null);
  const [meta, setMeta] = React.useState<{ multi: boolean; planOptions: Array<{ id: string; label: string }> }>({ multi: false, planOptions: [] });
  const [err, setErr] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  const run = React.useCallback(async (req?: { action: 'add' | 'remove' | 'plan'; id?: string; planId?: string }) => {
    const fn = api().directorAccounts;
    if (!fn) return;
    setBusy(!!req);
    try {
      const r = await fn({ agent: agentId, ...(req ?? {}) });
      setRows(r.accounts);
      setMeta({ multi: !!r.multi, planOptions: r.planOptions ?? [] });
      setErr(r.ok ? null : r.error ?? null);
    } catch { setErr(isZh ? '读不到账号' : 'Could not read accounts'); } finally { setBusy(false); }
  }, [agentId, isZh]);

  React.useEffect(() => { void run(); }, [run]);
  React.useEffect(() => api().onDirectorLoginDone?.(() => { void run(); }), [run]);

  if (!api().directorAccounts || !rows) return null;
  return (
    <section className="nx-hub-card nx-hub-accts">
      <header>
        <b>{isZh ? '账号' : 'Accounts'}</b>
        <span className="nx-hub-sp" />
        {meta.multi && (
          <button type="button" className="nx-hub-btn" disabled={busy} onClick={() => void run({ action: 'add' })}>
            {isZh ? '加一个账号' : 'Add account'}
          </button>
        )}
      </header>
      {err && <div className="nx-hub-err-inline">{err}</div>}
      {rows.map((r, i) => (
        <div key={r.id} className={`nx-hub-acct-row is-${r.loggedIn}`} style={{ animationDelay: `${i * 30}ms` }}>
          {/* key 跟着登录状态: 状态一变点重挂, 淡入新颜色 */}
          <i key={r.loggedIn} aria-hidden />
          <span className="nx-hub-acct-dir" title={r.configDir}>{r.label ?? short(r.configDir)}{r.isDefault && <em>{isZh ? '默认' : 'default'}</em>}</span>
          {/* B-09: 订阅登录了却认不出档位 (或之前是手选的) → 手选一次, 额度预警和主力推断才算得出来 */}
          {meta.planOptions.length > 0 && r.loggedIn !== 'no' && r.authKind !== 'apiKey' && (!r.planKnown || r.planSource === 'user') ? (
            <PlanPicker
              value={r.planSource === 'user' ? meta.planOptions.find((p) => p.label === r.plan)?.id ?? '' : ''}
              options={meta.planOptions}
              isZh={isZh}
              disabled={busy}
              onPick={(planId) => void run({ action: 'plan', id: r.id, planId })}
            />
          ) : (
            <span className="nx-hub-acct-plan">{r.loggedIn === 'no' ? (isZh ? '未登录' : 'Signed out') : r.plan ?? (r.authKind === 'apiKey' ? 'API Key' : '')}</span>
          )}
          {!r.isDefault && (
            <button type="button" className="nx-hub-ic" aria-label={isZh ? '移除' : 'Remove'} title={isZh ? '移除 (不删目录)' : 'Remove (keeps the folder)'} onClick={() => void run({ action: 'remove', id: r.id })}>
              <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round"><path d="M3 3l6 6M9 3l-6 6" /></svg>
            </button>
          )}
        </div>
      ))}
    </section>
  );
};

export default HubAccountsCard;
