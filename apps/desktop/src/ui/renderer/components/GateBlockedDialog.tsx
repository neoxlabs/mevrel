import React from 'react';
import { createPortal } from 'react-dom';
import { useI18n } from '../hooks/useI18n';
import { displaySessionName } from '../state/sessionDisplayName';
import './gate-blocked.css';

type Ev = { id: string; agentId: string; label: string; message: string; sessionId?: string; task?: string; cwd?: string; waitMs?: number; kind?: 'dispatch' | 'console' };
type Api = {
  onDirectorGateBlocked?: (cb: (e: Ev) => void) => () => void;
  onDirectorGateResolved?: (cb: (e: { ids: string[]; decision: string }) => void) => () => void;
  directorGateDecide?: (id: string, decision: 'trust' | 'deny') => Promise<number>;
  getSession?: (id: string) => Promise<{ name?: string; createdAt?: number } | null>;
};
const api = (): Api => ((window as unknown as { neox?: Api }).neox ?? {});
const NAME: Record<string, string> = { codex: 'Codex', claude_code: 'Claude Code', antigravity: 'Antigravity', agy: 'Antigravity' };
const base = (p?: string) => (p ? p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() : undefined);

export const GateBlockedDialog: React.FC = () => {
  const { isZh: zh } = useI18n();
  const [queue, setQueue] = React.useState<Ev[]>([]);
  const [titles, setTitles] = React.useState<Record<string, string>>({});
  const [busy, setBusy] = React.useState<null | 'trust' | 'deny'>(null);
  const [done, setDone] = React.useState<number | null>(null);
  const ev = queue[0] ?? null;

  React.useEffect(() => api().onDirectorGateBlocked?.((e) => setQueue((q) => (q.some((x) => x.id === e.id) ? q : [...q, e]))), []);
  React.useEffect(() => api().onDirectorGateResolved?.(({ ids }) => setQueue((q) => q.filter((x) => !ids.includes(x.id)))), []);
  /* 会话名: 拿得到就显示人话标题, 默认名按展示规则渲染 */
  React.useEffect(() => {
    const sid = ev?.sessionId;
    if (!sid || titles[sid]) return;
    void api().getSession?.(sid).then((s) => {
      if (s?.name) setTitles((t) => ({ ...t, [sid]: displaySessionName(s.name!, s.createdAt, zh) }));
    }).catch(() => undefined);
  }, [ev?.sessionId, titles, zh]);

  const decide = React.useCallback(async (d: 'trust' | 'deny') => {
    if (!ev || busy) return;
    setBusy(d);
    try {
      const n = (await api().directorGateDecide?.(ev.id, d)) ?? 0;
      if (d === 'trust' && n > 0) { setDone(n); setTimeout(() => setDone(null), 1400); }
      setQueue((q) => q.filter((x) => x.id !== ev.id));
    } finally { setBusy(null); }
  }, [ev, busy]);

  React.useEffect(() => {
    if (!ev) return;
    const k = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        void decide('deny');
      }
    };
    window.addEventListener('keydown', k, true);
    return () => window.removeEventListener('keydown', k, true);
  }, [ev, decide]);

  if (!ev && done === null) return null;
  if (!ev) {
    return createPortal(
      <div className="nx-gate-toast" role="status">
        <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden><path d="m5 12.5 4.5 4.5L19 7.5" /></svg>
        {zh ? (done! > 1 ? `已放行, ${done} 个派活接着跑` : '已放行, 接着跑') : 'Allowed — resuming'}
      </div>,
      document.body,
    );
  }
  const who = NAME[ev.agentId] ?? ev.agentId;
  /* L-03 控制台里启动 / 登录被挡: 不叫「派活」 */
  const isConsole = ev.kind === 'console';
  const title = ev.sessionId ? titles[ev.sessionId] : undefined;
  const folder = base(ev.cwd);
  return createPortal(
    <div className="nx-gate-mask">
      <div className="nx-gate-dlg" role="alertdialog" aria-modal="true" aria-label={zh ? '网络防护' : 'Network guard'}>
        <div className="nx-gate-ic" aria-hidden>
          <svg viewBox="0 0 24 24" width="22" height="22"><path d="M12 2.8 19.5 5.8v5.6c0 4.6-3.2 8-7.5 9.8-4.3-1.8-7.5-5.2-7.5-9.8V5.8z" /><path d="M12 8v4.6M12 15.6v.4" /></svg>
        </div>
        <b>{zh ? (isConsole ? `${who} 先不启动` : `${who} 的派活先停在这`) : `${who} run is on hold`}</b>
        <p>{zh ? `现在的网络 (${ev.label}) 不在你的常用网络里。订阅账号频繁换出口容易被平台风控。` : `The current network (${ev.label}) is not one of your usual networks.`}</p>
        {(title || ev.task || folder) && (
          <div className="nx-gate-src">
            {(title || folder) && <span className="nx-gate-src-h">{[title, folder].filter(Boolean).join(' · ')}</span>}
            {ev.task && <span className="nx-gate-src-t" title={ev.task}>{ev.task}</span>}
          </div>
        )}
        <div className="nx-gate-acts">
          <button type="button" className="nx-gate-btn" disabled={!!busy} onClick={() => void decide('deny')}>{zh ? (isConsole ? '先不启动' : '先不派') : 'Not now'}</button>
          <button type="button" className="nx-gate-btn is-pri" disabled={!!busy} autoFocus onClick={() => void decide('trust')}>
            {busy === 'trust' ? (zh ? '放行中…' : 'Allowing…') : zh ? (isConsole ? '是我的网络, 启动' : '是我的网络, 接着跑') : "It's mine — continue"}
          </button>
        </div>
        {queue.length > 1 && <small className="nx-gate-more">{zh ? `还有 ${queue.length - 1} 个派活在等` : `${queue.length - 1} more waiting`}</small>}
      </div>
    </div>,
    document.body,
  );
};

export default GateBlockedDialog;
