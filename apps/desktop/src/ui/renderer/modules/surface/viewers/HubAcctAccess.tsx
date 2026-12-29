import React from 'react';
import { createPortal } from 'react-dom';
import { HubIcon, Picker, Seg, Spinner, TextField } from './hubControls';
import './hub-acct-access.css';

export type BrowserOpt = { id: string; label: string; sub?: string; group: 'private' | 'default' | 'browser' | 'copy' };
type Probe = { ip: string | null; country: string | null; via: string; proxy: string | null; hops: Array<{ ok: boolean }>; denied?: string };

type AccessApi = {
  directorLoginBrowsers?: (req: { agent: string; configDir?: string; zh?: boolean }) => Promise<{ options: BrowserOpt[]; current: string; pending: { configDir: string; url: string; browser: string } | null }>;
  directorCodexLogin?: (req: { action: 'start' | 'reopen' | 'cancel'; configDir?: string; browser?: string }) => Promise<{ ok: boolean; error?: string; url?: string; opened?: string; proxyNote?: string; blocked?: boolean }>;
  onDirectorLoginDone?: (cb: (p: { status: string; target?: string; error?: string }) => void) => () => void;
  directorAccounts?: (req: Record<string, unknown>) => Promise<{ ok: boolean; error?: string }>;
  agentHubNetProbe?: (agent: string, proxyUrl?: string, configDir?: string) => Promise<Probe | null>;
};
const api = (): AccessApi => ((window as unknown as { neox?: AccessApi }).neox ?? {});

const GROUPS: Array<{ key: BrowserOpt['group']; zh: string; en: string }> = [
  { key: 'private', zh: '隔离更好', en: 'Better isolation' },
  { key: 'default', zh: '系统默认', en: 'System default' },
  { key: 'browser', zh: '已安装的浏览器', en: 'Installed browsers' },
  { key: 'copy', zh: '其它', en: 'Other' },
];

const copyText = (t: string) => { void navigator.clipboard?.writeText(t).catch(() => {}); };

/* ══ Codex 网页授权 ══════════════════════════════════════════════════ */
export const BrowserLoginSheet: React.FC<{
  agent: string; configDir: string; name: string; zh: boolean;
  onClose: () => void; onDone: () => void;
}> = ({ agent, configDir, name, zh, onClose, onDone }) => {
  const [opts, setOpts] = React.useState<BrowserOpt[] | null>(null);
  const [pick, setPick] = React.useState<string>('');
  const [phase, setPhase] = React.useState<'pick' | 'starting' | 'wait'>('pick');
  const [url, setUrl] = React.useState<string | null>(null);
  const [note, setNote] = React.useState<string | null>(null);
  const [err, setErr] = React.useState<string | null>(null);
  const [copied, setCopied] = React.useState(false);
  const waiting = React.useRef(false);

  React.useEffect(() => {
    let live = true;
    void api().directorLoginBrowsers?.({ agent, configDir, zh }).then((r) => {
      if (!live || !r) return;
      setOpts(r.options); setPick(r.current);
      /* 这个号已经在等授权 (关掉页面又回来): 直接回到等待 */
      if (r.pending && r.pending.configDir === configDir) { setUrl(r.pending.url); setPick(r.pending.browser); setPhase('wait'); waiting.current = true; }
    });
    return () => { live = false; };
  }, [agent, configDir, zh]);

  React.useEffect(() => api().onDirectorLoginDone?.((p) => {
    if (!waiting.current || (p.target && p.target !== 'codex')) return;
    if (p.status === 'logged-in') { waiting.current = false; onDone(); onClose(); return; }
    if (p.status === 'failed' || p.status === 'timeout') {
      waiting.current = false; setPhase('pick');
      setErr(p.status === 'timeout' ? (zh ? '等太久了, 再试一次' : 'Timed out, try again') : (zh ? '授权没完成' : 'Sign-in did not finish'));
    }
  }), [onDone, onClose, zh]);

  const label = (id: string) => opts?.find((o) => o.id === id)?.label ?? id;
  const afterOpen = (opened: string | undefined, u: string | undefined) => {
    if (opened === 'copy' && u) { copyText(u); setNote(zh ? '链接已复制, 粘到浏览器里打开' : 'Link copied, paste it into a browser'); }
    else if (opened === 'failed') setNote(zh ? '浏览器没打开, 复制链接自己开' : 'Could not open the browser, copy the link');
    else setNote(null);
  };
  const start = async () => {
    setErr(null); setPhase('starting');
    const r = await api().directorCodexLogin?.({ action: 'start', configDir, browser: pick });
    if (!r?.ok) { setPhase('pick'); setErr(r?.error ?? (zh ? '授权没开起来' : 'Could not start sign-in')); return; }
    waiting.current = true;
    setUrl(r.url ?? null); setPhase('wait');
    afterOpen(r.opened, r.url);
    if (r.proxyNote === 'auth') setNote(zh ? '代理带账号密码, 浏览器走不了, 授权页按系统网络打开' : 'Proxy has credentials; the browser uses the system network');
  };
  const reopen = async (id: string) => {
    setPick(id);
    const r = await api().directorCodexLogin?.({ action: 'reopen', browser: id });
    afterOpen(r?.opened, r?.url ?? url ?? undefined);
  };
  const close = () => {
    if (waiting.current) void api().directorCodexLogin?.({ action: 'cancel' });
    waiting.current = false;
    onClose();
  };
  React.useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }); // eslint-disable-line react-hooks/exhaustive-deps

  const list = (
    <div className="nx-bl-list" role="radiogroup">
      {GROUPS.map((g) => {
        const items = (opts ?? []).filter((o) => o.group === g.key);
        if (!items.length) return null;
        return (
          <React.Fragment key={g.key}>
            <div className="nx-bl-g">{zh ? g.zh : g.en}</div>
            {items.map((o) => (
              <button key={o.id} type="button" role="radio" aria-checked={pick === o.id} className={`nx-bl-o${pick === o.id ? ' is-on' : ''}`}
                onClick={() => (phase === 'wait' ? void reopen(o.id) : setPick(o.id))}>
                <span className="nx-bl-r" aria-hidden />
                <span className="nx-bl-t"><b>{o.label}</b>{o.sub && <small>{o.sub}</small>}</span>
                <code>{o.id}</code>
              </button>
            ))}
          </React.Fragment>
        );
      })}
    </div>
  );

  return createPortal(
    <div className="nx-bl-mask" onMouseDown={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div className="nx-bl" role="dialog" aria-modal="true" aria-label={zh ? '浏览器授权' : 'Browser sign-in'}>
        <div className="nx-bl-hd">
          <div className="nx-bl-ti"><b>{zh ? '浏览器授权' : 'Browser sign-in'}</b><span className="mono">{name}</span></div>
          <button type="button" className="nx-hub-iconbtn" onClick={close} aria-label={zh ? '关闭' : 'Close'}>
            <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><path d="M3 3l6 6M9 3 3 9" /></svg>
          </button>
        </div>
        {phase === 'wait' ? (
          <div className="nx-bl-now is-wait">
            <Spinner />
            <span className="nx-bl-t"><b>{zh ? '在浏览器里完成授权' : 'Finish in the browser'}</b><small>{label(pick)}</small></span>
            <span className="nx-hub-sp" />
            {url && <button type="button" className="nx-hb-btn2" onClick={() => { copyText(url); setCopied(true); window.setTimeout(() => setCopied(false), 1600); }}>{copied ? HubIcon.check : null}{zh ? (copied ? '已复制' : '复制链接') : (copied ? 'Copied' : 'Copy link')}</button>}
          </div>
        ) : (
          <div className="nx-bl-now">
            <span className="nx-bl-k">{zh ? '现在用' : 'Using'}</span>
            <b>{opts ? label(pick) : '…'}</b>
            <span className="nx-hub-sp" />
            <button type="button" className="nx-hb-btn2 is-pri" disabled={!opts || phase === 'starting'} onClick={() => void start()}>
              {phase === 'starting' ? <Spinner /> : HubIcon.login}{zh ? '用它授权' : 'Sign in'}
            </button>
          </div>
        )}
        {(err || note) && <div className={`nx-bl-msg${err ? ' is-bad' : ''}`}>{err ?? note}</div>}
        {opts ? list : <div className="nx-bl-list"><i className="nx-hp-skel" /></div>}
      </div>
    </div>,
    document.body,
  );
};

/* ══ 账号的出口 ═══════════════════════════════════════════════════════ */
export const AcctNet: React.FC<{
  agent: string; agentName: string; accountId: string; configDir: string; zh: boolean;
  mode: 'direct' | 'custom' | null; shown: string | null; onSaved: () => void;
}> = ({ agent, agentName, accountId, configDir, zh, mode, shown, onSaved }) => {
  const [editing, setEditing] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState<string | null>(null);
  const [probe, setProbe] = React.useState<Probe | null>(null);
  const [probing, setProbing] = React.useState(false);
  const cur = editing ? 'custom' : mode ?? 'agent';
  const save = async (req: { proxyMode?: 'direct' | 'custom'; proxyUrl?: string }) => {
    setBusy(true); setErr(null);
    try {
      const r = await api().directorAccounts?.({ agent, action: 'net', id: accountId, ...req });
      if (r && !r.ok) { setErr(r.error ?? (zh ? '没存上' : 'Not saved')); return false; }
      setProbe(null); onSaved(); return true;
    } finally { setBusy(false); }
  };
  /* 填完先测: 拿到出口或任一接口通了才存 */
  const commit = async (u: string) => {
    if (!u) { setEditing(false); return; }
    if (!/^(https?|socks5h?|socks4):\/\/([^@\s/]+@)?[^\s:/]+:\d{1,5}\/?$/i.test(u)) { setErr(zh ? '格式: socks5://主机:端口' : 'Format: socks5://host:port'); return; }
    setBusy(true); setErr(null);
    const r = await api().agentHubNetProbe?.(agent, u).finally(() => setBusy(false));
    if (r?.denied) { setErr(zh ? `出口在 ${r.denied}, 在禁止地区里` : `Exit is in ${r.denied} (denied)`); return; }
    if (!r || (!r.ip && !r.hops.some((h) => h.ok))) { setErr(zh ? '连不上这个代理' : 'Proxy unreachable'); return; }
    if (await save({ proxyMode: 'custom', proxyUrl: u })) { setEditing(false); setProbe(r); }
  };
  const test = async () => {
    setProbing(true);
    try { setProbe((await api().agentHubNetProbe?.(agent, undefined, configDir)) ?? null); } finally { setProbing(false); }
  };
  return (
    <div className="nx-ha3-plate nx-hp-kv nx-an">
      <div className="nx-hp-q">
        <span>{zh ? '出口' : 'Exit'}</span>
        <span className="nx-hub-sp" />
        <Seg value={cur} options={[['agent', zh ? `跟随 ${agentName}` : `Same as ${agentName}`], ['direct', zh ? '直连' : 'Direct'], ['custom', zh ? '代理' : 'Proxy']]}
          onChange={(v) => {
            setErr(null);
            if (v === 'custom') { setEditing(true); return; }
            setEditing(false);
            void save(v === 'direct' ? { proxyMode: 'direct' } : {});
          }} />
      </div>
      {cur === 'custom' && (
        <div className="nx-hp-q">
          <span>{zh ? '代理' : 'Proxy'}</span>
          <span className="nx-hub-sp" />
          {editing || !shown
            ? <span className="nx-an-in"><TextField mono autoFocus placeholder="socks5://127.0.0.1:7890" onCommit={(v) => void commit(v)} />{busy && <Spinner />}</span>
            : <button type="button" className="nx-hp-link mono" onClick={() => setEditing(true)} title={zh ? '改' : 'Edit'}>{shown}</button>}
        </div>
      )}
      <div className="nx-hp-q">
        <span>{zh ? '出口 IP' : 'Exit IP'}</span>
        <span className="nx-hub-sp" />
        {probe && <b className="mono">{[probe.ip ?? '—', probe.country].filter(Boolean).join(' · ')}</b>}
        <button type="button" className={`nx-hb-btn2${probing ? ' is-busy' : ''}`} disabled={probing} onClick={() => void test()}>{HubIcon.resume}{probing ? (zh ? '检测中…' : 'Testing…') : probe ? (zh ? '再测' : 'Retest') : (zh ? '检测' : 'Test')}</button>
      </div>
      {err && <div className="nx-an-err">{err}</div>}
    </div>
  );
};

/* ══ 账号的授权浏览器 ═════════════════════════════════════════════════ */
export const AcctBrowser: React.FC<{ agent: string; accountId: string; configDir: string; zh: boolean; onSaved: () => void }> = ({ agent, accountId, configDir, zh, onSaved }) => {
  const [opts, setOpts] = React.useState<BrowserOpt[]>([]);
  const [cur, setCur] = React.useState('');
  React.useEffect(() => {
    let live = true;
    void api().directorLoginBrowsers?.({ agent, configDir, zh }).then((r) => { if (live && r) { setOpts(r.options); setCur(r.current); } });
    return () => { live = false; };
  }, [agent, configDir, zh]);
  if (!opts.length) return null;
  const groupName = (g: BrowserOpt['group']) => { const x = GROUPS.find((y) => y.key === g)!; return zh ? x.zh : x.en; };
  return (
    <div className="nx-ha3-plate nx-hp-kv nx-an">
      <div className="nx-hp-q">
        <span>{zh ? '授权浏览器' : 'Sign-in browser'}</span>
        <span className="nx-hub-sp" />
        <Picker isZh={zh} value={cur} options={opts.map((o) => ({ value: o.id, label: o.label, hint: o.sub, group: groupName(o.group) }))}
          onChange={(v) => { setCur(v); void api().directorAccounts?.({ agent, action: 'browser', id: accountId, browser: v }).then(onSaved); }} />
      </div>
    </div>
  );
};
