import React from 'react';
import { HubIcon, HubLogoTile } from './hubControls';
import { confirmAsync } from '../../../components/confirmEvents';
import { refreshCliUpdates, type CliUpdate } from './useCliUpdates';
import type { HubAgentStatus } from './AgentHubSurfaceViewer';

type Result =
  | { ok: true; id: string; from: string; to: string }
  | { ok: false; id: string; from: string; reason: string; message: string; manual: string; tail: string[] };
type RowState = { phase: 'idle' | 'queued' | 'running' | 'done' | 'failed'; line?: string; result?: Result };
type Notes = { repo: string | null; url: string | null; notes: Array<{ version: string; date?: string; lines: string[] }> };
type Api = {
  agentHubUpgradeOne?: (id: string) => Promise<Result>;
  agentHubChangelog?: (id: string) => Promise<Notes | null>;
  onAgentHubUpgradeLine?: (cb: (p: { id: string; line: string }) => void) => () => void;
};
const api = () => ((window as unknown as { neox?: Api }).neox ?? {}) as Api;

export const HubUpgradePage: React.FC<{
  items: Array<{ a: HubAgentStatus; u: CliUpdate; running: number }>;
  zh: boolean;
  onBack: () => void;
  onDone: () => void;
}> = ({ items, zh, onBack, onDone }) => {
  const [pick, setPick] = React.useState<Set<string>>(() => new Set(items.map((x) => x.a.id)));
  const [state, setState] = React.useState<Record<string, RowState>>({});
  const [busy, setBusy] = React.useState(false);
  const [openTail, setOpenTail] = React.useState<string | null>(null);
  const [copied, setCopied] = React.useState<string | null>(null);
  const set = (id: string, s: RowState) => setState((m) => ({ ...m, [id]: s }));
  const [notes, setNotes] = React.useState<Record<string, Notes | 'loading' | null>>({});
  const [openNotes, setOpenNotes] = React.useState<string | null>(null);
  React.useEffect(() => {
    let live = true;
    for (const { a } of items) {
      setNotes((m) => ({ ...m, [a.id]: 'loading' }));
      void (api().agentHubChangelog?.(a.id) ?? Promise.resolve(null)).catch(() => null).then((n) => { if (live) setNotes((m) => ({ ...m, [a.id]: n })); });
    }
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  React.useEffect(() => api().onAgentHubUpgradeLine?.((p) => setState((m) => (m[p.id]?.phase === 'running' ? { ...m, [p.id]: { ...m[p.id], line: p.line } } : m))), []);

  const chosen = items.filter((x) => pick.has(x.a.id));
  const finished = Object.values(state).filter((s) => s.phase === 'done' || s.phase === 'failed').length;
  const total = Object.values(state).filter((s) => s.phase !== 'idle').length;
  const allDone = total > 0 && finished === total && !busy;
  const okN = Object.values(state).filter((s) => s.phase === 'done').length;

  const start = async (list = chosen) => {
    if (!list.length || busy) return;
    const runningOnes = list.filter((x) => x.running > 0);
    const ok = await confirmAsync({
      title: zh ? `升级 ${list.length} 家?` : `Update ${list.length}?`,
      message: (
        <div className="nx-upg-confirm">
          {list.map((x) => <div key={x.a.id}><b>{x.a.name}</b><code>{x.u.current} → {x.u.latest}</code></div>)}
        </div>
      ),
      description: runningOnes.length
        ? (zh ? `${runningOnes.map((x) => x.a.name).join('、')} 正在跑: 已开着的会话不受影响, 新开的会话才用新版。` : 'Running sessions keep the old version; new sessions use the update.')
        : (zh ? '用 npm 装到全局, 跟在终端里自己升级一样。' : 'Installs globally with npm, same as updating in a terminal.'),
      icon: HubIcon.up,
      confirmLabel: zh ? '升级' : 'Update',
      cancelLabel: zh ? '先不' : 'Cancel',
    });
    if (!ok) return;
    setBusy(true);
    setOpenTail(null);
    setState((m) => { const n = { ...m }; for (const x of list) n[x.a.id] = { phase: 'queued' }; return n; });
    for (const x of list) {
      set(x.a.id, { phase: 'running' });
      let r: Result;
      try {
        r = (await api().agentHubUpgradeOne?.(x.a.id)) ?? { ok: false, id: x.a.id, from: x.u.current, reason: 'exit', message: zh ? '这个版本的客户端不支持在这里升级' : 'Not supported in this build', manual: x.u.command, tail: [] };
      } catch (e) {
        r = { ok: false, id: x.a.id, from: x.u.current, reason: 'exit', message: String((e as Error)?.message ?? e), manual: x.u.command, tail: [] };
      }
      set(x.a.id, { phase: r.ok ? 'done' : 'failed', result: r });
    }
    setBusy(false);
    refreshCliUpdates();
    onDone();
  };

  const copy = (id: string, text: string) => { void navigator.clipboard?.writeText(text); setCopied(id); window.setTimeout(() => setCopied((c) => (c === id ? null : c)), 1400); };
  const failed = items.filter((x) => state[x.a.id]?.phase === 'failed');

  return (
    <div className="nx-hub nx-upg nx-page-in">
      <div className="nx-upg-hd">
        <button type="button" className="nx-hub-ic" onClick={onBack} disabled={busy} aria-label={zh ? '返回' : 'Back'} title={zh ? '返回' : 'Back'}>
          <svg width="14" height="14" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><path d="M7.5 2.5 4 6l3.5 3.5" /></svg>
        </button>
        <b>{zh ? '更新' : 'Updates'}</b>
        <em>{items.length}</em>
        <span className="nx-hub-sp" />
        {!busy && !total && items.length > 1 && (
          <button type="button" className="nx-upg-all" onClick={() => setPick(pick.size === items.length ? new Set() : new Set(items.map((x) => x.a.id)))}>
            {pick.size === items.length ? (zh ? '全不选' : 'Select none') : (zh ? '全选' : 'Select all')}
          </button>
        )}
      </div>

      {total > 0 && (
        <div className={`nx-upg-bar${allDone ? ' is-done' : ''}`} role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={finished}>
          <i style={{ transform: `scaleX(${total ? Math.max(finished / total, busy ? 0.04 : 0) : 0})` }} />
          <span>{allDone ? (zh ? `${okN} 家已升级${failed.length ? ` · ${failed.length} 家没成` : ''}` : `${okN} updated${failed.length ? ` · ${failed.length} failed` : ''}`) : (zh ? `正在升级 ${Math.min(finished + 1, total)} / ${total}` : `Updating ${Math.min(finished + 1, total)} / ${total}`)}</span>
        </div>
      )}

      <div className="nx-hb-plate nx-upg-list">
        {items.map(({ a, u, running }) => {
          const s = state[a.id] ?? { phase: 'idle' as const };
          const r = s.result;
          const on = pick.has(a.id);
          return (
            <div key={a.id} className={`nx-upg-row is-${s.phase}`}>
              <button type="button" role="checkbox" aria-checked={on} className={`nx-upg-ck${on ? ' is-on' : ''}`} disabled={busy || s.phase === 'done'}
                onClick={() => setPick((p) => { const n = new Set(p); if (n.has(a.id)) n.delete(a.id); else n.add(a.id); return n; })}
                aria-label={a.name}>{on && HubIcon.check}</button>
              <HubLogoTile id={a.id} />
              <div className="nx-upg-main">
                <div className="nx-upg-l1">
                  <b>{a.name}</b>
                  {s.phase === 'done' && r?.ok
                    ? <code className="is-ok">{r.to}</code>
                    : <code>{u.current} <span>→</span> {u.latest}</code>}
                  {running > 0 && s.phase !== 'done' && <span className="nx-upg-run" title={zh ? '已开着的会话不受影响, 新开的会话才用新版' : 'Running sessions keep the old version'}>{zh ? `${running} 个在跑` : `${running} running`}</span>}
                </div>
                {(() => {
                  const n = notes[a.id];
                  if (n === 'loading' || n === undefined) return <div className="nx-upg-notes-sum is-loading">{zh ? '正在读更新说明…' : 'Loading release notes…'}</div>;
                  if (!n || !n.notes.length) {
                    return (
                      <div className="nx-upg-notes-sum is-none">
                        {zh ? '没找到更新说明' : 'No release notes found'}
                        {n?.url && <> · <a href={n.url} target="_blank" rel="noreferrer">{zh ? '去仓库看' : 'Open repo'} ↗</a></>}
                      </div>
                    );
                  }
                  const open = openNotes === a.id;
                  return (<>
                    <button type="button" className={`nx-upg-notes-sum${open ? ' is-open' : ''}`} aria-expanded={open} onClick={() => setOpenNotes(open ? null : a.id)}>
                      <span>{zh ? `这次更新 ${n.notes.length} 个版本` : `${n.notes.length} release${n.notes.length > 1 ? 's' : ''}`}</span>
                      {!open && n.notes[0].lines[0] && <em>{n.notes[0].lines[0]}</em>}
                      <svg viewBox="0 0 12 12" width="10" height="10" aria-hidden><path d="m3 4.5 3 3 3-3" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
                    </button>
                    {open && (
                      <div className="nx-upg-notes">
                        {n.notes.map((v) => (
                          <section key={v.version}>
                            <header><b>{v.version}</b>{v.date && <small>{v.date}</small>}</header>
                            <ul>{v.lines.slice(0, 4).map((l, i) => <li key={i}>{l}</li>)}</ul>
                            {v.lines.length > 4 && <small className="nx-upg-notes-more">{zh ? `还有 ${v.lines.length - 4} 条` : `${v.lines.length - 4} more`}</small>}
                          </section>
                        ))}
                        {n.url && <a className="nx-upg-notes-link" href={n.url} target="_blank" rel="noreferrer">{zh ? '全部更新说明' : 'All release notes'} ↗</a>}
                      </div>
                    )}
                  </>);
                })()}
                {s.phase === 'running' && (
                  <div className="nx-upg-prog"><i /><span>{s.line ?? (zh ? '正在下载…' : 'Downloading…')}</span></div>
                )}
                {s.phase === 'queued' && <div className="nx-upg-sub">{zh ? '排队中' : 'Queued'}</div>}
                {s.phase === 'failed' && r && !r.ok && (
                  <div className="nx-upg-fail">
                    <span>{r.message}</span>
                    {r.manual && (
                      <div className="nx-upg-man">
                        <code>{r.manual}</code>
                        <button type="button" onClick={() => copy(a.id, r.manual)}>{copied === a.id ? HubIcon.check : HubIcon.copy}{copied === a.id ? (zh ? '已复制' : 'Copied') : (zh ? '复制命令' : 'Copy')}</button>
                      </div>
                    )}
                    {r.tail.length > 0 && (
                      <button type="button" className="nx-upg-more" onClick={() => setOpenTail(openTail === a.id ? null : a.id)}>{openTail === a.id ? (zh ? '收起输出' : 'Hide output') : (zh ? '看 npm 输出' : 'Show npm output')}</button>
                    )}
                    {openTail === a.id && <pre className="nx-upg-tail">{r.tail.join('\n')}</pre>}
                  </div>
                )}
              </div>
              <span className="nx-upg-st" aria-live="polite">
                {s.phase === 'done' && <span className="is-ok">{HubIcon.check}</span>}
                {s.phase === 'failed' && <span className="is-bad">!</span>}
              </span>
            </div>
          );
        })}
      </div>

      <div className="nx-upg-ft">
        {allDone ? (<>
          {failed.length > 0 && <button type="button" className="nx-hb-btn2" onClick={() => void start(failed)}>{zh ? `重试没成的 ${failed.length} 家` : `Retry ${failed.length}`}</button>}
          <span className="nx-hub-sp" />
          <button type="button" className="nx-hb-pri" onClick={onBack}>{zh ? '完成' : 'Done'}</button>
        </>) : (<>
          <span className="nx-upg-hint">{busy ? (zh ? '升级时别关掉 Mevrel' : 'Keep Mevrel open while updating') : (zh ? `选了 ${chosen.length} 家` : `${chosen.length} selected`)}</span>
          <span className="nx-hub-sp" />
          <button type="button" className="nx-hb-pri" disabled={busy || !chosen.length} onClick={() => void start()}>
            {busy ? (zh ? '升级中…' : 'Updating…') : (zh ? `升级所选 (${chosen.length})` : `Update selected (${chosen.length})`)}
          </button>
        </>)}
      </div>
    </div>
  );
};
