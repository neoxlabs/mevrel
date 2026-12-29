import React from 'react';
import { useI18n } from '../../../hooks/useI18n';
import { hubLogo } from '../../agentHub/hubLogos';
import { patchSurfaceMetadata, patchSurfaceTitle, setSurfaceCloseGuard, type Surface } from '../../../state/surfaceStore';
import { confirmAsync } from '../../../components/confirmEvents';
import { usePersistedState } from './usePersistedState';
import { ContextMenu, HubIcon, type MenuItem } from './hubControls';
import { isExitPolicy, onAgentExit, type ExitPolicy } from './consoleExitPolicy';
import './agent-console.css';

const TerminalPanel = React.lazy(() => import('../../terminal/components/TerminalPanel'));

type Action = 'new' | 'continue' | 'resume' | 'login' | 'logout' | 'upgrade';
type Meta = { agent?: string; configDir?: string; action?: Action; sessionId?: string; cwd?: string; model?: string; effort?: string; region?: 'cn' | 'global' };
type Acc = { id: string; configDir: string; preferred?: boolean; email?: string | null; plan?: string | null; loggedIn: string; authKind: string; label?: string };
type Api = {
  agentHubConsoleCommand?: (agent: string, req: Meta) => Promise<{ ok: boolean; command?: string; title?: string; error?: string; blocked?: boolean }>;
  terminalWrite?: (id: string, data: string) => Promise<void>;
  terminalDestroy?: (id: string) => Promise<void>;
  onTerminalData?: (cb: (ev: { sessionId: string; data: string }) => void) => () => void;
  onTerminalExit?: (cb: (ev: { sessionId: string }) => void) => () => void;
  agentHubList?: () => Promise<Array<{ id: string; models?: string[]; efforts?: string[]; ownModel?: string }>>;
  agentHubProfile?: (agent: string, configDir?: string) => Promise<{ sessions: Array<{ id: string; title: string; cwd: string | null; lastAt: number }> } | { error: string } | null>;
  directorAccounts?: (req: { agent: string }) => Promise<{ accounts: Acc[] }>;
  openFolderDialog?: () => Promise<string | null>;
};
const api = (): Api => ((window as unknown as { neox?: Api }).neox ?? {});

const NAME: Record<string, string> = { claude_code: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity', opencode: 'OpenCode', pi: 'Pi', kimi_code: 'Kimi Code', deepseek_harness: 'DeepSeek Harness', workbuddy: 'WorkBuddy', zcode: 'ZCode' };
/** 有多账号目录 (换账号胶囊) 的家 */
const MULTI_ACCOUNT = new Set(['claude_code', 'codex']);
/** 有单独登录命令的家 */
const HAS_LOGIN = new Set(['claude_code', 'codex', 'opencode', 'kimi_code', 'workbuddy', 'zcode']);
const short = (p: string) => p.replace(/^.*[\\/]/, '');
const home = () => ((window as unknown as { neox?: { osInfo?: { homedir?: string } } }).neox?.osInfo?.homedir ?? '');
const tildePath = (p: string) => { const h = home(); return h && p.startsWith(h) ? `~${p.slice(h.length)}` : p; };

const Ico = {
  play: <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden><path d="M5 3.5v9l7-4.5z" /></svg>,
  cont: <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden><path d="M3 8a5 5 0 1 0 1.5-3.6M3 2.8v2.6h2.6" /></svg>,
  key: <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden><circle cx="5.5" cy="10.5" r="2.8" /><path d="M7.6 8.4 13 3M11 5l1.6 1.6" /></svg>,
  folder: <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden><path d="M2.5 4.5v7a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1V6.5a1 1 0 0 0-1-1H8L6.6 4H3.5a1 1 0 0 0-1 .5z" /></svg>,
  chev: <svg viewBox="0 0 12 12" width="10" height="10" aria-hidden><path d="M3 4.5 6 7.5l3-3" /></svg>,
  check: <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden><path d="m3.5 8.5 3 3 6-7" /></svg>,
};

/** 账号胶囊 + 下拉: 头像字母 · 邮箱 (没有就目录名) · 档位; 默认账号带星 */
const AccountPick: React.FC<{ agent: string; value: string | undefined; onPick: (dir: string) => void; zh: boolean }> = ({ agent, value, onPick, zh }) => {
  const [list, setList] = React.useState<Acc[] | null>(null);
  const [open, setOpen] = React.useState(false);
  const ref = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => { void api().directorAccounts?.({ agent }).then((r) => setList(r.accounts)).catch(() => setList([])); }, [agent]);
  React.useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('mousedown', down, true); window.addEventListener('keydown', key);
    return () => { window.removeEventListener('mousedown', down, true); window.removeEventListener('keydown', key); };
  }, [open]);
  if (!list || list.length === 0) return null;
  const cur = list.find((a) => a.configDir === value) ?? list.find((a) => a.preferred) ?? list[0];
  const name = (a: Acc) => a.email ?? a.label ?? short(a.configDir);
  return (
    <div className="nx-con-acc" ref={ref}>
      <button type="button" className={`nx-con-chip${open ? ' is-open' : ''}`} onClick={() => setOpen((o) => !o)} title={cur.configDir} disabled={list.length < 2}>
        <i className="nx-con-av">{name(cur).slice(0, 1).toUpperCase()}</i>
        <span>{name(cur)}</span>
        {cur.plan && cur.authKind === 'subscription' && <em>{cur.plan.replace(/^Claude\s+/i, '')}</em>}
        {cur.authKind === 'apiKey' && <em className="is-key">Key</em>}
        {list.length > 1 && Ico.chev}
      </button>
      {open && (
        <div className="nx-con-menu" role="listbox">
          {list.map((a) => (
            <button key={a.id} type="button" role="option" aria-selected={a.id === cur.id} className={a.id === cur.id ? 'is-on' : ''} onClick={() => { setOpen(false); if (a.id !== cur.id) onPick(a.configDir); }}>
              <i className="nx-con-av">{name(a).slice(0, 1).toUpperCase()}</i>
              <span><b>{name(a)}</b><small>{tildePath(a.configDir)}{a.preferred ? (zh ? ' · 默认' : ' · default') : ''}</small></span>
              {a.plan && <em>{a.plan.replace(/^Claude\s+/i, '')}</em>}
              {a.id === cur.id && Ico.check}
            </button>
          ))}
        </div>
      )}
    </div>
  );
};

type Last = { configDir?: string; cwd?: string; model?: string; effort?: string };
const EFFORT_ZH: Record<string, string> = { minimal: '最低', low: '低', medium: '中', high: '高', xhigh: '超高', max: '最大' };
const isLast = (v: unknown): v is Last => !!v && typeof v === 'object' && !Array.isArray(v);

export const AgentConsoleSurfaceViewer: React.FC<{ surface: Surface; isActive?: boolean; sessionId?: string }> = ({ surface, isActive = true, sessionId }) => {
  const { isZh: zh } = useI18n();
  const meta0 = (surface.metadata ?? {}) as Meta & { openedAt?: number };
  const agent = meta0.agent ?? 'claude_code';
  const [last, setLast] = usePersistedState<Last>(`con:last:${agent}`, {}, isLast);
  const [meta, setMeta] = React.useState<Meta>(() => ({ ...meta0, configDir: meta0.configDir ?? last.configDir, cwd: meta0.cwd ?? last.cwd, model: meta0.model ?? last.model, effort: meta0.effort ?? last.effort }));
  /* C-06 这家能选的模型 / 推理档 (Agent Hub 列表里那份: 本机配置里出现过的 + 它自己的默认) */
  const [caps, setCaps] = React.useState<{ models: string[]; efforts: string[]; own?: string } | null>(null);
  React.useEffect(() => {
    void api().agentHubList?.().then((l) => { const x = l.find((y) => y.id === agent); if (x) setCaps({ models: x.models ?? [], efforts: x.efforts ?? [], own: x.ownModel }); }).catch(() => {});
  }, [agent]);
  const [modelMenu, setModelMenu] = React.useState<{ x: number; y: number } | null>(null);
  /* A-03 重启 App 后恢复出来的标签: 不自动再跑一遍, 先问接着上一次还是新开 */
  const restored = (meta0.openedAt ?? 0) < (typeof performance !== 'undefined' ? performance.timeOrigin : 0);
  const [armed, setArmed] = React.useState(!restored);
  /* 每次「重开」换一个 key → TerminalPanel 重新挂载 = 新的 PTY */
  const [run, setRun] = React.useState(0);
  const [err, setErr] = React.useState<string | null>(null);
  const [blocked, setBlocked] = React.useState(false);
  const termId = React.useRef<string | null>(null);
  /* C-08 主题切了终端配色跟着变 (不重开): 盯根节点的 data-theme */
  const [dark, setDark] = React.useState(() => typeof document !== 'undefined' && document.documentElement.dataset.theme === 'dark');
  React.useEffect(() => {
    const el = document.documentElement;
    const mo = new MutationObserver(() => setDark(el.dataset.theme === 'dark'));
    mo.observe(el, { attributes: true, attributeFilter: ['data-theme'] });
    return () => mo.disconnect();
  }, []);

  React.useEffect(() => {
    if (!sessionId) return;
    patchSurfaceTitle(sessionId, surface.id, meta.cwd ? `${NAME[agent] ?? agent} · ${short(meta.cwd)}` : (NAME[agent] ?? agent));
    patchSurfaceMetadata(sessionId, surface.id, { configDir: meta.configDir, cwd: meta.cwd, action: meta.action, sessionId: meta.sessionId });
  }, [sessionId, surface.id, agent, meta.configDir, meta.cwd, meta.action, meta.sessionId]);

  /* M-09 退出后: 停在这里 (默认) / 一直保活 (自动接着上一次重开, 防崩溃循环); 每家记住 */
  const [onExit, setOnExit] = usePersistedState<ExitPolicy>(`con:onExit:${agent}`, 'pause', isExitPolicy);
  const [exitMenu, setExitMenu] = React.useState<{ x: number; y: number } | null>(null);
  const startedAt = React.useRef(0);
  const lifetimes = React.useRef<number[]>([]);
  const live = React.useRef({ onExit, action: meta.action });
  live.current = { onExit, action: meta.action };
  const restartRef = React.useRef<(patch: Partial<Meta>, auto?: boolean) => void>(() => {});

  /* C-07 Agent 还在跑时关标签: 先问一句 (关了进程就没了) */
  const alive = React.useRef(false);
  React.useEffect(() => {
    const offExit = api().onTerminalExit?.((ev) => {
      if (ev.sessionId !== termId.current) return;
      const wasRunning = alive.current;
      alive.current = false;
      if (!wasRunning || !startedAt.current) return;
      lifetimes.current = [...lifetimes.current, Date.now() - startedAt.current].slice(-5);
      const next = onAgentExit(live.current.onExit, live.current.action, lifetimes.current);
      if (next === 'restart') window.setTimeout(() => restartRef.current({ action: 'continue', sessionId: undefined }, true), 1000);
      else if (next === 'loop') setErr(zh ? `${NAME[agent] ?? agent} 连续 3 次刚起来就退出, 已停止自动重开 —— 看看终端里的报错` : 'Exited right after start 3 times in a row; auto-restart stopped');
    });
    setSurfaceCloseGuard(surface.id, async () => {
      if (!alive.current) return true;
      return confirmAsync({
        title: zh ? `关掉 ${NAME[agent] ?? agent}？` : `Close ${NAME[agent] ?? agent}?`,
        message: zh ? '它还在跑, 关掉标签会结束这个会话 (之后可以「接着上一次」恢复)。' : 'It is still running. Closing ends this session (you can continue it later).',
        variant: 'danger', confirmLabel: zh ? '关掉' : 'Close', cancelLabel: zh ? '留着' : 'Keep',
      });
    });
    return () => { offExit?.(); setSurfaceCloseGuard(surface.id, null); };
  }, [surface.id, agent, zh]);

  const restart = (patch: Partial<Meta>, auto = false) => {
    /* 人点的重开: 崩溃循环计数清零 */
    if (!auto) lifetimes.current = [];
    const old = termId.current;
    termId.current = null;
    if (old) void api().terminalDestroy?.(old);
    alive.current = false;
    setMeta((m) => {
      const next = { ...m, ...patch };
      setLast({ configDir: next.configDir, cwd: next.cwd, model: next.model, effort: next.effort });
      return next;
    });
    setErr(null); setBlocked(false);
    setArmed(true);
    setRun((n) => n + 1);
  };
  restartRef.current = restart;

  const onCreated = React.useCallback(async (id: string) => {
    termId.current = id;
    const r = await api().agentHubConsoleCommand?.(agent, meta);
    if (!r?.ok || !r.command) { setBlocked(!!r?.blocked); setErr(r?.error ?? (zh ? '拼不出启动命令' : 'Could not build the command')); return; }
    /* C-02 等 shell 提示符起来再写: 有输出后安静 150ms 就算提示符出来了 (rc 读完); 最多等 3 秒。
     * 写早了 shell 会把这一行回显两遍 (11-26 截图), 还可能被 rc 里的清屏吃掉 */
    let quiet = 0;
    let done = false;
    const fire = () => {
      if (done) return;
      done = true; off?.(); window.clearTimeout(quiet); window.clearTimeout(cap);
      if (termId.current === id) { void api().terminalWrite?.(id, `${r.command}\r`); alive.current = true; startedAt.current = Date.now(); }
    };
    const off = api().onTerminalData?.((ev) => {
      if (ev.sessionId !== id) return;
      window.clearTimeout(quiet);
      quiet = window.setTimeout(fire, 150);
    });
    const cap = window.setTimeout(fire, 3000);
  }, [agent, meta, zh]);

  const pickFolder = async () => {
    const d = await api().openFolderDialog?.();
    if (d) restart({ cwd: d, action: 'new', sessionId: undefined });
  };

  const [recent, setRecent] = React.useState<{ at: { x: number; y: number }; items: MenuItem[] } | null>(null);
  const openRecent = async (el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    const p = await api().agentHubProfile?.(agent, meta.configDir);
    const list = p && 'sessions' in p ? p.sessions.slice(0, 10) : [];
    const ago = (t: number) => { const m = Math.max(1, Math.round((Date.now() - t) / 60_000)); return m < 60 ? `${m}${zh ? ' 分钟前' : 'm'}` : m < 1440 ? `${Math.round(m / 60)}${zh ? ' 小时前' : 'h'}` : `${Math.round(m / 1440)}${zh ? ' 天前' : 'd'}`; };
    setRecent({
      at: { x: r.right - 300, y: r.bottom + 6 },
      items: list.length ? list.map((s) => ({
        key: s.id, label: s.title, hint: [s.cwd ? short(s.cwd) : null, ago(s.lastAt)].filter(Boolean).join(' · '),
        icon: HubIcon.resume, onSelect: () => restart({ action: 'resume', sessionId: s.id, cwd: s.cwd ?? meta.cwd }),
      })) : [{ key: 'none', label: zh ? '暂无会话' : 'No sessions yet', disabled: true, onSelect: () => {} }],
    });
  };

  const act = meta.action ?? 'new';
  const canLogin = HAS_LOGIN.has(agent);
  return (
    <div className="nx-con">
      {recent && <ContextMenu at={recent.at} items={recent.items} onClose={() => setRecent(null)} />}
      <div className="nx-con-bar">
        <img className="nx-con-logo" src={hubLogo(agent)} alt="" draggable={false} data-hub-logo={agent} />
        <b className="nx-con-name">{NAME[agent] ?? agent}</b>
        {MULTI_ACCOUNT.has(agent) && <AccountPick agent={agent} value={meta.configDir} zh={zh} onPick={(configDir) => restart({ configDir, action: act === 'resume' ? 'new' : act, sessionId: undefined })} />}
        <button type="button" className="nx-con-chip is-dir" onClick={() => void pickFolder()} title={meta.cwd ?? (zh ? '当前工作区' : 'Current workspace')}>
          {Ico.folder}<span>{meta.cwd ? short(meta.cwd) : (zh ? '当前工作区' : 'Workspace')}</span>
        </button>
        {caps && (caps.models.length > 0 || caps.efforts.length > 0) && (
          <button type="button" className={`nx-con-chip is-model${modelMenu ? ' is-open' : ''}`} title={zh ? '这次用的模型 / 推理强度' : 'Model / effort for this session'}
            onClick={(e) => { const r = (e.currentTarget as HTMLElement).getBoundingClientRect(); setModelMenu({ x: r.left, y: r.bottom + 6 }); }}>
            <span>{meta.model ?? caps.own ?? (zh ? '默认模型' : 'Default model')}</span>
            {meta.effort && <em className="is-eff">{zh ? EFFORT_ZH[meta.effort] ?? meta.effort : meta.effort}</em>}
            {Ico.chev}
          </button>
        )}
        {modelMenu && caps && (
          <ContextMenu at={modelMenu} onClose={() => setModelMenu(null)} items={[
            { key: 'm:', label: zh ? `使用自身配置${caps.own ? ` (${caps.own})` : ''}` : `Its own default${caps.own ? ` (${caps.own})` : ''}`, checked: !meta.model, onSelect: () => restart({ model: undefined, action: act === 'resume' ? 'new' : act }) },
            ...caps.models.map((m) => ({ key: `m:${m}`, label: m, checked: meta.model === m, onSelect: () => restart({ model: m, action: act === 'resume' ? 'new' : act }) })),
            ...(caps.efforts.length ? [{ key: 'sep', sep: true as const },
              { key: 'e:', label: zh ? '推理: 默认' : 'Effort: default', checked: !meta.effort, onSelect: () => restart({ effort: undefined, action: act === 'resume' ? 'new' : act }) },
              ...caps.efforts.map((x) => ({ key: `e:${x}`, label: zh ? `推理: ${EFFORT_ZH[x] ?? x}` : `Effort: ${x}`, hint: zh ? x : undefined, checked: meta.effort === x, onSelect: () => restart({ effort: x, action: act === 'resume' ? 'new' : act }) }))] : []),
          ]} />
        )}
        <span className="nx-con-sp" />
        <div className="nx-con-acts" role="group">
          <button type="button" className={act === 'new' ? 'is-on' : ''} onClick={() => restart({ action: 'new', sessionId: undefined })} title={zh ? '新会话' : 'New session'}>{Ico.play}<span>{zh ? '新会话' : 'New'}</span></button>
          <button type="button" className={act === 'continue' || act === 'resume' ? 'is-on' : ''} onClick={() => restart({ action: 'continue', sessionId: undefined })} title={zh ? '接着上一次' : 'Continue last'}>{Ico.cont}<span>{zh ? '继续' : 'Continue'}</span></button>
          {/* C-04 恢复: 最近 10 个会话 (标题 · 目录 · 多久前), 选了直接接着那个 */}
          <button type="button" className="nx-con-more" aria-haspopup="menu" title={zh ? '恢复某个会话' : 'Resume a session'} onClick={(e) => void openRecent(e.currentTarget)}>{Ico.chev}</button>
          {canLogin && <button type="button" className={act === 'login' ? 'is-on' : ''} onClick={() => restart({ action: 'login', sessionId: undefined })} title={zh ? '登录 / 换账号' : 'Sign in'}>{Ico.key}<span>{zh ? '登录' : 'Sign in'}</span></button>}
        </div>
        {/* M-09 退出后怎么办 */}
        <button type="button" className={`nx-con-keep${onExit === 'keep' ? ' is-on' : ''}${exitMenu ? ' is-open' : ''}`} aria-haspopup="menu"
          title={onExit === 'keep' ? (zh ? '退出后自动重开 (点了改)' : 'Auto-restart on exit') : (zh ? '退出后停在这里 (点了改)' : 'Pause on exit')}
          onClick={(e) => { const r = (e.currentTarget as HTMLElement).getBoundingClientRect(); setExitMenu({ x: r.right - 240, y: r.bottom + 6 }); }}>
          {Ico.cont}<span>{onExit === 'keep' ? (zh ? '保活' : 'Keep alive') : (zh ? '退出暂停' : 'Pause')}</span>
        </button>
        {exitMenu && (
          <ContextMenu at={exitMenu} onClose={() => setExitMenu(null)} items={[
            { key: 'keep', label: zh ? '退出后一直保活' : 'Keep alive', hint: zh ? '自动接着上一次' : 'Auto-continue', icon: HubIcon.resume, checked: onExit === 'keep', onSelect: () => setOnExit('keep') },
            { key: 'pause', label: zh ? '退出后就暂停' : 'Pause on exit', hint: zh ? '停在这里等你点' : 'Wait for you', icon: HubIcon.power, checked: onExit === 'pause', onSelect: () => setOnExit('pause') },
          ]} />
        )}
      </div>
      {/* L-03 被网络防护挡下: 盾牌卡 + 再试 (点了「是我的网络」或换好出口后) */}
      {err && blocked ? (
        <div className="nx-con-blocked" role="alert">
          <i aria-hidden><svg viewBox="0 0 24 24" width="18" height="18"><path d="M12 2.8 19.5 5.8v5.6c0 4.6-3.2 8-7.5 9.8-4.3-1.8-7.5-5.2-7.5-9.8V5.8z" /><path d="M12 8v4.6M12 15.6v.4" /></svg></i>
          <div><b>{zh ? '网络防护挡下了这次启动' : 'Blocked by the network guard'}</b><span>{err}</span></div>
          <button type="button" onClick={() => restart({})}>{zh ? '再试一次' : 'Try again'}</button>
        </div>
      ) : err && <div className="nx-con-err">{err}</div>}
      <div className="nx-con-term">
        {armed ? (
          <React.Suspense fallback={<div className="nx-con-loading"><span className="neox-text-shimmer">{zh ? '启动中…' : 'Starting…'}</span></div>}>
            <TerminalPanel key={run} theme={dark ? 'dark' : 'light'} active={isActive} height="100%" onSessionCreated={(id) => void onCreated(id)}
              /* A-05 Agent 退出 (命令是 exec 起的, 它退出终端就结束) → 底部给出路, 不留一个空 shell */
              exitMessage={act === 'upgrade' ? (zh ? `${NAME[agent] ?? agent} 升级命令跑完了` : `${NAME[agent] ?? agent} upgrade finished`) : act === 'logout' ? (zh ? `${NAME[agent] ?? agent} 退出登录的命令跑完了` : `${NAME[agent] ?? agent} sign-out finished`) : (zh ? `${NAME[agent] ?? agent} 已退出` : `${NAME[agent] ?? agent} exited`)}
              /* 退出登录跑完: 只给「重新登录」—— 不给「接着上一次」(没登录接不了); 升级跑完: 给「启动新版」 */
              exitActions={act === 'upgrade' ? [
                { label: zh ? '启动新版' : 'Launch', primary: true, onClick: () => restart({ action: 'new', sessionId: undefined }) },
              ] : act === 'logout' ? [
                ...(canLogin ? [{ label: zh ? '重新登录' : 'Sign in', primary: true, onClick: () => restart({ action: 'login', sessionId: undefined }) }] : []),
              ] : [
                { label: zh ? '接着上一次' : 'Continue last', primary: true, onClick: () => restart({ action: 'continue', sessionId: undefined }) },
                { label: zh ? '新会话' : 'New session', onClick: () => restart({ action: 'new', sessionId: undefined }) },
              ]} />
          </React.Suspense>
        ) : (
          <div className="nx-con-resume">
            <img src={hubLogo(agent)} alt="" draggable={false} data-hub-logo={agent} />
            <b>{zh ? `上次在这里开着 ${NAME[agent] ?? agent}` : `${NAME[agent] ?? agent} was open here`}</b>
            <small>{[meta.cwd ? short(meta.cwd) : (zh ? '当前工作区' : 'Workspace'), meta.configDir ? tildePath(meta.configDir) : null].filter(Boolean).join(' · ')}</small>
            <div>
              <button type="button" className="is-pri" onClick={() => restart({ action: meta.sessionId ? 'resume' : 'continue' })}>{Ico.cont}{zh ? '接着上一次' : 'Continue last'}</button>
              <button type="button" onClick={() => restart({ action: 'new', sessionId: undefined })}>{Ico.play}{zh ? '新会话' : 'New session'}</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default AgentConsoleSurfaceViewer;
