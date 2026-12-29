/**
 * C-24 / O-15 设置 → 网络活动 → 请求日志 (主进程 services/netRequestLog.ts, 只留 24 小时)
 *   上面一排筛选 (方向 · 进程 · 只看失败 · 搜主机), 一条按主机的横条 (前 6 名, 点了筛这个主机),
 *   下面是请求列表: 时间 · 方向箭头 · 方法 · 主机 + 路径 · 状态 · 耗时。不记 query / 头 / 正文。
 */
import React from 'react';

type Entry = { at: number; dir: 'out' | 'in'; proc: 'main' | 'renderer'; method: string; host: string; path: string; status: number | null; ms: number | null; bytes: number | null; error?: string };
type Api = { netLogRead?: () => Promise<Entry[]> };
const api = (): Api => ((window as unknown as { neox?: Api }).neox ?? {});

const hhmmss = (t: number) => { const d = new Date(t); return [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':'); };
const bad = (e: Entry) => !!e.error || (e.status !== null && e.status >= 400);

export const NetRequestLog: React.FC<{ isZh: boolean }> = ({ isZh }) => {
  const [rows, setRows] = React.useState<Entry[] | null>(null);
  const [loadErr, setLoadErr] = React.useState<string | null>(null);
  const [dir, setDir] = React.useState<'all' | 'out' | 'in'>('all');
  const [proc, setProc] = React.useState<'all' | 'main' | 'renderer'>('all');
  const [onlyBad, setOnlyBad] = React.useState(false);
  const [q, setQ] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const load = React.useCallback(async () => {
    setBusy(true);
    try {
      const next = (await api().netLogRead?.()) ?? [];
      setRows(Array.isArray(next) ? next : []);
      setLoadErr(null);
    } catch (err) {
      setLoadErr(err instanceof Error ? err.message : String(err));
      setRows((prev) => prev ?? []);
    } finally {
      setBusy(false);
    }
  }, []);
  React.useEffect(() => { void load(); const t = window.setInterval(() => void load(), 10_000); return () => window.clearInterval(t); }, [load]);
  if (!rows) return <div className="nrl"><span className="nrl-skel" /></div>;
  if (loadErr && rows.length === 0) {
    return (
      <div className="nrl">
        <p className="nrl-empty">
          {isZh ? `无法读取网络请求日志：${loadErr}` : `Failed to load request log: ${loadErr}`}{' '}
          <button type="button" className="nrl-chip" onClick={() => void load()}>{isZh ? '重试' : 'Retry'}</button>
        </p>
      </div>
    );
  }
  const shown = rows.filter((e) => (dir === 'all' || e.dir === dir) && (proc === 'all' || e.proc === proc) && (!onlyBad || bad(e)) && (!q || `${e.host}${e.path}`.toLowerCase().includes(q.toLowerCase())));
  const byHost = [...shown.reduce((m, e) => m.set(e.host, (m.get(e.host) ?? 0) + 1), new Map<string, number>())].sort((a, b) => b[1] - a[1]).slice(0, 6);
  const max = byHost[0]?.[1] ?? 1;
  const seg = <T extends string>(v: T, set: (x: T) => void, opts: Array<[T, string]>) => (
    <div className="nrl-seg">{opts.map(([k, l]) => <button key={k} type="button" className={v === k ? 'is-on' : ''} onClick={() => set(k)}>{l}</button>)}</div>
  );
  const fails = rows.filter(bad).length;
  return (
    <div className="nrl">
      <div className="nrl-bar">
        {seg(dir, setDir, [['all', isZh ? '全部' : 'All'], ['out', isZh ? '出' : 'Out'], ['in', isZh ? '入' : 'In']])}
        {seg(proc, setProc, [['all', isZh ? '全部进程' : 'All'], ['main', isZh ? '主进程' : 'Main'], ['renderer', isZh ? '界面' : 'UI']])}
        <button type="button" className={`nrl-chip${onlyBad ? ' is-on' : ''}`} onClick={() => setOnlyBad(!onlyBad)}>{isZh ? `失败 ${fails}` : `Failed ${fails}`}</button>
        <input className="nrl-q" value={q} onChange={(e) => setQ(e.target.value)} placeholder={isZh ? '搜主机 / 路径' : 'Filter host / path'} />
        <button type="button" className={`nrl-ref${busy ? ' is-busy' : ''}`} onClick={() => void load()} aria-label={isZh ? '刷新' : 'Refresh'}>
          <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><path d="M3 8a5 5 0 1 0 1.5-3.6" /><path d="M3 2.8v2.6h2.6" /></svg>
        </button>
      </div>
      {byHost.length > 0 && (
        <div className="nrl-hosts">
          {byHost.map(([h, n]) => (
            <button key={h} type="button" className={`nrl-host${q === h ? ' is-on' : ''}`} onClick={() => setQ(q === h ? '' : h)} title={h}>
              <span>{h}</span><i><b style={{ transform: `scaleX(${n / max})` }} /></i><em>{n}</em>
            </button>
          ))}
        </div>
      )}
      {shown.length === 0 ? <p className="nrl-empty">{isZh ? '24 小时内没有符合的请求' : 'No matching requests in 24h'}</p> : (
        <ul className="nrl-list">
          {shown.slice(0, 300).map((e, i) => (
            <li key={`${e.at}-${i}`} className={bad(e) ? 'is-bad' : ''}>
              <span className="nrl-t">{hhmmss(e.at)}</span>
              <span className={`nrl-dir is-${e.dir}`} title={e.dir === 'out' ? (isZh ? '出' : 'Out') : (isZh ? '入' : 'In')}>{e.dir === 'out' ? '↗' : '↙'}</span>
              <span className="nrl-m">{e.method}</span>
              <span className="nrl-u" title={`${e.host}${e.path}`}><b>{e.host}</b>{e.path}</span>
              <span className="nrl-s">{e.error ?? e.status ?? '—'}</span>
              <span className="nrl-ms">{e.ms === null ? '' : e.ms >= 1000 ? `${(e.ms / 1000).toFixed(1)}s` : `${e.ms}ms`}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};
