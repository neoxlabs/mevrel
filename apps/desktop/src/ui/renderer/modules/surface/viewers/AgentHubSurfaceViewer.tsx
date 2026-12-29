import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useI18n } from '../../../hooks/useI18n';
import { useSwipeNav } from '../../../hooks/useSwipeNav';
import { useExternalWork, type ExternalWork } from '../../../state/teamBoardStore';
import { hubLogo } from '../../agentHub/hubLogos';
import { ProviderBrandLogo } from '../../../pages/settings/tabs/ProviderBrandLogo';
import { shortTask } from '../../agent-timeline/TeamBoardPill';
import { hasAgentTerminalRunner, runInAgentTerminal } from '../../terminal/agentTerminalBridge';
import './hub-theme.css';
import './agent-hub.css';
import { HubAccountsCard } from './HubAccountsCard';
import { RowQuota, useQuotaRoster, useQuotaRow } from './HubQuotaStrip';
import { useCliUpdates } from './useCliUpdates';
import { planTier } from './hubAcctModel';
import { HubUpgradePage } from './HubUpgrade';
import { HubCustomAgents } from './HubCustomAgents';
import { HubSettingsHistory } from './HubSettingsHistory';
import { HubDeepSeekCard } from './HubDeepSeekCard';
import { DshConfigCard } from './DshConfigCard';
import { usePersistedState, oneOf } from './usePersistedState';
import { NeoxIllus } from '../../../media/illus';
import { HubLogoTile, ContextMenu, HubEmpty, HubIcon, Picker, RunTag, Seg, Spinner, Switch, TextField, canOpenConsole, hasConsole, hasFullPage, launchesApp, openAgentConsole, type MenuItem } from './hubControls';

const HubAgentPage = React.lazy(() => import('./HubAgentPage').then((m) => ({ default: m.HubAgentPage })));

const DirectorUsageView = React.lazy(() => import('./DirectorUsageView').then((m) => ({ default: m.DirectorUsageView })));
const DirectorConfigView = React.lazy(() => import('./DirectorConfigView').then((m) => ({ default: m.DirectorConfigView })));

type HubAccount = { kind: 'subscription' | 'apiKey' | 'none' | 'unknown'; label: string; region?: 'cn' | 'global' };
export type HubSettings = {
  enabled?: boolean; model?: string; profile?: string; isolation?: 'worktree' | 'workspace';
  apiBaseUrl?: string; apiKey?: string; effort?: string;
  /** 11-28 额度专用凭据: GLM Coding Plan Key / OpenCode Console Cookie */
  quotaKey?: string; quotaRegion?: 'global' | 'cn';
  proxyMode?: 'system' | 'direct' | 'custom'; proxyUrl?: string;
  permission?: 'readonly' | 'workspace' | 'full';
  maxSessions?: number;
  expectCountry?: string;
  maxPerHour?: number; maxPerDay?: number; timeoutMin?: number;
  lockIp?: string;
  /** 11-28 晚 Claude Code 额度现查 (默认关, 开了先过网络闸) */
  liveQuota?: boolean;
};
export type HubAgentStatus = {
  id: string; name: string; logo: string; homepage: string;
  installed: boolean; version?: string; reason?: string;
  install: { command?: string; url?: string }; login?: string; supportsProfile: boolean;
  account: HubAccount; model?: string; ownModel?: string; settings: HubSettings;
  /** M-02 本机装了的桌面客户端 (.app 路径); installed 说的是命令行 */
  app?: string;
  models?: string[]; profiles?: string[]; efforts?: string[]; api?: boolean; apiKeySet?: boolean; quotaKeySet?: boolean;
  usage?: { plan?: string; windows: Array<{ label: string; usedPercent: number; resetsAt?: number }>; at: number } | null;
  tokens?: { runs: number; okRuns?: number; today: TokTotals; week: TokTotals; days: number[]; dayParts?: TokTotals[]; weekModels?: ModelUsage[]; dayModels?: ModelUsage[][] };
  /** B-08 多账号的家 (主进程 agentHub:list 补的) */
  accountBadge?: { initial: string; name: string; count: number };
  /** H-03 默认账号额度快满 (≥80%) 的那个窗口 */
  quotaHot?: { pct: number; windowMinutes: number | null; resetsAt: number | null };
  /** L-12 出口在禁止地区 (国家码; 测不出是 '??') */
  egressDenied?: string;
};
type TokTotals = { input: number; output: number; cacheRead: number };
type ModelUsage = TokTotals & { model: string; kind: HubAccount['kind']; channel?: string; runs: number };
const tokSum = (t: TokTotals) => t.input + t.output + t.cacheRead;
const fmtTok = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));
const tokTip = (t: TokTotals, isZh: boolean) => (isZh
  ? `输入 ${fmtTok(t.input)} · 输出 ${fmtTok(t.output)} · 缓存读 ${fmtTok(t.cacheRead)}`
  : `in ${fmtTok(t.input)} · out ${fmtTok(t.output)} · cache ${fmtTok(t.cacheRead)}`);


/** 订阅额度: 一条条进度条 (不用「数字 + 文字」指标排), 悬停看重置时间 */
const UsageBars: React.FC<{ usage: NonNullable<HubAgentStatus['usage']>; isZh: boolean }> = ({ usage, isZh }) => {
  const left = (t?: number) => {
    if (!t) return '';
    const h = Math.max(0, Math.round((t - Date.now()) / 3_600_000));
    return h >= 48 ? (isZh ? `${Math.round(h / 24)} 天后重置` : `resets in ${Math.round(h / 24)}d`) : (isZh ? `${h} 小时后重置` : `resets in ${h}h`);
  };
  return (
    <div className="nx-hub-usage">
      {usage.windows.map((w, i) => (
        <div key={i} className="nx-hub-usage-row" title={`${isZh ? '已用' : 'Used'} ${Math.round(w.usedPercent)}%${w.resetsAt ? ` · ${left(w.resetsAt)}` : ''}`}>
          <span>{w.label || (isZh ? '额度' : 'Quota')}</span>
          <i className={w.usedPercent >= 90 ? 'is-bad' : w.usedPercent >= 70 ? 'is-warn' : ''}><b style={{ transform: `translateX(${Math.min(100, Math.max(2, w.usedPercent)) - 100}%)` }} /></i>
          <em>{left(w.resetsAt)}</em>
        </div>
      ))}
    </div>
  );
};

type HubApi = {
  agentHubList?: (o?: { refresh?: boolean }) => Promise<HubAgentStatus[]>;
  agentHubSet?: (id: string, patch: HubSettings) => Promise<{ ok: boolean; settings?: HubSettings; apiKeySet?: boolean; quotaKeySet?: boolean; error?: string }>;
  agentHubOpenApp?: (id: string) => Promise<{ ok: boolean }>;
  openExternal?: (url: string) => Promise<unknown>;
  osInfo?: { homedir?: string };
  /** 登录前过常用网络闸, 然后盯本机登录文件 (launch:false = 登录命令由 Hub 自己在终端里跑) */
  directorLogin?: (target: string, opts?: { launch?: boolean }) => Promise<{ ok: boolean; error?: string; gate?: boolean }>;
  onDirectorLoginDone?: (cb: (p: { target: string; status: string }) => void) => () => void;
  directorNetworks?: (req?: { action: 'trust' }) => Promise<unknown>;
};
const api = (): HubApi => ((window as unknown as { neox?: HubApi }).neox ?? {});

/** 在 Neox 自己的终端里开一个标签跑 (安装 / 登录要交互, 交给用户); 终端还没开就先开 */
async function runInTerminal(command: string): Promise<boolean> {
  if (!hasAgentTerminalRunner()) {
    window.dispatchEvent(new CustomEvent('neox:open-surface', {
      detail: { kind: 'terminal', title: '终端', source: { type: 'inline', content: '', mime: 'text/plain' }, metadata: { singleton: true }, byUser: true },
    }));
    const t0 = Date.now();
    while (!hasAgentTerminalRunner() && Date.now() - t0 < 6000) await new Promise((r) => setTimeout(r, 120));
  }
  const cwd = api().osInfo?.homedir ?? '';
  const p = runInAgentTerminal({ requestId: `hub-${Date.now().toString(36)}`, command, cwd, timeout: 15 * 60_000 });
  if (!p) return false;
  const r = await p;
  return r.exitCode === 0;
}

/**
 * B-02 悬停「在跑」标签: 列出在跑的 —— Neox 派的团队任务 (点了跳那个会话) + 本机会话 (一分半内还在写的; 点了在控制台接着它)。
 *   本机会话要读档案, 悬停时才取, 取一次缓存 30 秒。
 */
type PeekSession = { id: string; title: string; cwd: string | null; startedAt: number | null; lastAt: number; running: boolean };
const peekCache = new Map<string, { at: number; sessions: PeekSession[] }>();
const RunningPeek: React.FC<{ a: HubAgentStatus; work: ExternalWork[]; isZh: boolean; children: React.ReactNode }> = ({ a, work, isZh, children }) => {
  const ref = React.useRef<HTMLSpanElement>(null);
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  const [sessions, setSessions] = useState<PeekSession[] | null>(null);
  const timer = React.useRef<number | null>(null);
  const open = () => {
    if (timer.current) window.clearTimeout(timer.current);
    const r = ref.current?.getBoundingClientRect();
    if (r) setPos({ x: Math.max(8, Math.min(r.left, window.innerWidth - 320)), y: r.bottom + 6 });
    if (!hasConsole(a.id)) { setSessions([]); return; }
    const c = peekCache.get(a.id);
    if (c && Date.now() - c.at < 30_000) { setSessions(c.sessions); return; }
    void (window as unknown as { neox?: { agentHubProfile?: (id: string) => Promise<{ sessions?: PeekSession[] } | null> } }).neox?.agentHubProfile?.(a.id).then((p) => {
      const s = (p?.sessions ?? []).filter((x) => x.running);
      peekCache.set(a.id, { at: Date.now(), sessions: s });
      setSessions(s);
    });
  };
  const close = () => { timer.current = window.setTimeout(() => setPos(null), 180); };
  const dur = (t: number | null) => { if (!t) return ''; const m = Math.max(1, Math.round((Date.now() - t) / 60_000)); return m < 60 ? `${m}${isZh ? ' 分钟' : 'm'}` : `${Math.round(m / 60)}${isZh ? ' 小时' : 'h'}`; };
  return (
    <span ref={ref} className="nx-hub-peek-t" onMouseEnter={open} onMouseLeave={close} onClick={(e) => e.stopPropagation()}>
      {children}
      {pos && createPortal(
        <div className="nx-hub-peek" style={{ left: pos.x, top: pos.y }} onMouseEnter={() => { if (timer.current) window.clearTimeout(timer.current); }} onMouseLeave={close}>
          {work.map((w) => (
            <button key={`${w.sessionId}:${w.memberId}`} type="button" onClick={() => { setPos(null); window.dispatchEvent(new CustomEvent('neox:select-session', { detail: { sessionId: w.sessionId } })); }}>
              <i className="nx-hub-peek-k">Mevrel</i>
              <span>{[w.role, shortTask(w.task, 48)].filter(Boolean).join(' · ') || (isZh ? '团队任务' : 'Team task')}</span>
              <em>{w.status === 'stalled' ? (isZh ? '卡住了' : 'stalled') : ''}</em>
            </button>
          ))}
          {sessions === null && <div className="nx-hub-peek-empty"><i className="nx-hub-spin" /></div>}
          {sessions?.map((s) => (
            <button key={s.id} type="button" onClick={() => { setPos(null); openAgentConsole({ agent: a.id, action: 'resume', sessionId: s.id, cwd: s.cwd ?? undefined }); }}>
              <i className="nx-hub-peek-k is-local">{isZh ? '本机' : 'Local'}</i>
              <span title={s.title}>{s.title}</span>
              <em>{[s.cwd ? s.cwd.replace(/^.*[\\/]/, '') : null, dur(s.startedAt)].filter(Boolean).join(' · ')}</em>
            </button>
          ))}
          {sessions !== null && sessions.length === 0 && work.length === 0 && (
            <div className="nx-hub-peek-empty">{isZh ? '在跑的是终端里开的进程, 没有找到对应会话' : 'Running in a terminal; no session found'}</div>
          )}
        </div>,
        document.body,
      )}
    </span>
  );
};

const PLAN_NAME: Record<string, string> = { plus: 'Plus', pro: 'Pro', team: 'Team', free: 'Free', business: 'Business', enterprise: 'Enterprise', max: 'Max' };
const planName = (p: string) => PLAN_NAME[p.toLowerCase()] ?? p;
type RowMenuAct = 'console' | 'continue' | 'login' | 'detail' | 'usage' | 'config' | 'toggle' | 'install' | 'copy';
const Row: React.FC<{
  a: HubAgentStatus & { procs?: number; accountBadge?: { initial: string; name: string; count: number }; egressDrift?: { was: string; now: string; wasAt: number } }; work: ExternalWork[]; isZh: boolean; busy: boolean; i: number;
  onOpen: (tab?: string) => void; onAction: (a: HubAgentStatus, kind: 'install' | 'login') => void; onToggle: (on: boolean) => void;
}> = ({ a, work, isZh, busy, i, onOpen, onAction, onToggle }) => {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const off = !a.installed || a.settings.enabled === false;
  const stalled = work.some((w) => w.status === 'stalled');
  const running = Math.max(a.procs ?? 0, work.length);
  const needsLogin = a.installed && a.account.kind === 'none' && !!(a.login || a.id === 'zcode') && !a.api;
  const needsKey = a.installed && a.account.kind === 'none' && !!a.api;
  /* 11-28 用户「文字有点多」: 第二行只写账号是谁 (标签第一段: 「Claude 订阅」「relay-h」「a6」), 域名 / 邮箱 / 模型 / 国内海外进悬停 */
  const fullSub = [a.account.region ? (a.account.region === 'cn' ? (isZh ? '国内' : 'CN') : (isZh ? '海外' : 'Global')) : '', a.account.label, a.model].filter(Boolean).join(' · ');
  /* ③ 第二行一个短名词: 有套餐写套餐 (Max 20× / GLM Coding Pro), 没有写账号来源 (relay-h / Google / A6) */
  const plan = useQuotaRow(a.id)?.plan;
  const subText = plan ? planName(plan) : a.account.label.split(' · ')[0];
  const tier = planTier(subText);
  const sub = !a.installed
    ? <span className="nx-hub-cmd" title={a.install.command ?? a.install.url}>{a.install.command ?? a.reason}</span>
    : tier ? <span className={`nx-hub-plan is-${tier}`}>{subText}</span> : subText;
  /* L-12 出口在禁止地区: 控制台 / 接着上一次 / 登录都不给点 (点了也会被闸挡, 不如先说) */
  const denied = a.egressDenied;
  const deniedTip = denied ? (isZh ? `出口在禁止地区 (${denied === '??' ? '测不出国家' : denied}), 不会连接 —— 到「网络」里换出口` : `Exit is in a blocked region (${denied})`) : '';
  const act = (k: RowMenuAct) => {
    if (denied && (k === 'console' || k === 'continue' || k === 'login')) { onOpen('network'); return; }
    /* M-07 桌面客户端优先的几家 (DSH): 控制台 / 登录 = 打开客户端 */
    if (launchesApp(a) && (k === 'console' || k === 'continue' || k === 'login')) { void api().agentHubOpenApp?.(a.id); return; }
    if (k === 'console') openAgentConsole({ agent: a.id, action: 'new' });
    else if (k === 'continue') openAgentConsole({ agent: a.id, action: 'continue' });
    else if (k === 'login') onAction(a, 'login');
    else if (k === 'install') onAction(a, 'install');
    else if (k === 'toggle') onToggle(a.settings.enabled === false);
    else if (k === 'copy') { if (a.install.command) void navigator.clipboard?.writeText(a.install.command); }
    else onOpen(k === 'detail' ? 'overview' : k === 'usage' ? 'usage' : 'config');
  };
  const items: MenuItem[] = !a.installed
    ? [
      { key: 'install', label: a.install.command ? (isZh ? '安装' : 'Install') : (isZh ? '去下载' : 'Download'), icon: HubIcon.plus, onSelect: () => act('install') },
      ...(a.install.command ? [{ key: 'copy', label: isZh ? '复制安装命令' : 'Copy install command', icon: HubIcon.copy, onSelect: () => act('copy') }] : []),
    ]
    : [
      ...(canOpenConsole(a.id) && !launchesApp(a) ? [
        { key: 'console', label: isZh ? '打开控制台' : 'Open console', icon: HubIcon.console, hint: isZh ? '新会话' : 'New', disabled: !!denied, onSelect: () => act('console') },
        { key: 'continue', label: isZh ? '接着上一次' : 'Continue last session', icon: HubIcon.resume, disabled: !!denied, onSelect: () => act('continue') },
      ] : []),
      /* 11-27 登着的不再给「登录」: 进账号页 (那里有换账号 / 退出登录); 没登才是登录 */
      ...(a.account.kind !== 'none' && a.account.kind !== 'unknown'
        ? [{ key: 'accounts', label: isZh ? '账号' : 'Account', hint: a.account.label.split(' · ')[0], icon: HubIcon.user, onSelect: () => onOpen('accounts') }]
        : a.login || a.id === 'zcode' ? [{ key: 'login', label: isZh ? '登录' : 'Sign in', icon: HubIcon.login, disabled: !!denied, onSelect: () => act('login') }] : []),
      ...(a.app ? [{ key: 'app', label: isZh ? '打开桌面客户端' : 'Open desktop app', icon: HubIcon.app, onSelect: () => void api().agentHubOpenApp?.(a.id) }] : []),
      { key: 's1', sep: true as const },
      /* 11-28 设计稿: 「详情」不进菜单 —— 点行本身就是详情 */
      ...(hasConsole(a.id) ? [{ key: 'usage', label: isZh ? '用量' : 'Usage', icon: HubIcon.chart, onSelect: () => act('usage') }] : []),
      { key: 'config', label: isZh ? '配置' : 'Configure', icon: HubIcon.settings, onSelect: () => act('config') },
      { key: 's2', sep: true as const },
      { key: 'toggle', label: isZh ? '参与派活' : 'Takes team tasks', icon: HubIcon.power, checked: a.settings.enabled !== false, onSelect: () => act('toggle') },
    ];
  return (
    <div
      className={`nx-hub-row${a.installed ? '' : ' is-inst'}${off ? ' is-off' : ''}${stalled ? ' is-bad' : ''}${menu ? ' is-menu' : ''}${denied ? ' is-denied' : ''}`}
      role="button"
      tabIndex={0}
      style={{ animationDelay: `${Math.min(i, 10) * 30}ms` }}
      onClick={() => { if (a.installed) onOpen(); }}
      onKeyDown={(e) => { if ((e.key === 'Enter' || e.key === ' ') && a.installed) { e.preventDefault(); onOpen(); } }}
      onContextMenu={(e) => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY }); }}
      aria-disabled={!a.installed}
    >
      {/* 11-28 设计稿: ① logo 方片 (多账号的默认账号进第二行的悬停, 不再角标) */}
      <HubLogoTile id={a.id} />
      <div className="nx-hub-who">
        <b>
          <span className="nx-hub-name">{a.name}</span>
          {/* 11-28 设计稿: 有新版不再每行一个箭头, 收成列表底下一条「N 家有新版本 · 全部升级」 */}
          {/* 11-27 晚: 版本号 / 「CLI」标签不上列表行 (详情页头里有), 列表只留名字 + 状态 */}
          {running > 0 && <RunningPeek a={a} work={work} isZh={isZh}><RunTag n={running} zh={isZh} stalled={stalled} compact /></RunningPeek>}
          {/* L-12 出口在禁止地区: 红色, 点了进网络页 */}
          {denied && (
            <button type="button" className="nx-hub-tag is-denied" title={deniedTip} onClick={(e) => { e.stopPropagation(); onOpen('network'); }}>
              {HubIcon.shield}{isZh ? '禁止地区' : 'Blocked region'}<small>{denied}</small>
            </button>
          )}
          {/* H-03 额度快满: 不再单挂标签 —— 行尾额度格自己变橙 / 红 (11-28 减字) */}
          {a.egressDrift && (
            <button type="button" className="nx-hub-tag is-warn is-icon"
              title={isZh ? `出口变了: 上次派活从 ${a.egressDrift.was} 出去, 现在是 ${a.egressDrift.now}。订阅账号换出口国家容易被风控, 点开看网络` : `Egress changed: ${a.egressDrift.was} → ${a.egressDrift.now}`}
              aria-label={isZh ? '出口变了' : 'Egress changed'}
              onClick={(e) => { e.stopPropagation(); onOpen('network'); }}>
              {HubIcon.globe}
            </button>
          )}
          {a.installed && a.settings.enabled === false && <span className="nx-hub-tag is-off is-icon" title={isZh ? '不参与派活 (右键可打开)' : 'Not taking team tasks'} aria-label={isZh ? '不派活' : 'Off'}>{HubIcon.power}</span>}
        </b>
        <p title={a.installed ? fullSub : undefined} className={needsLogin ? 'is-warn' : ''}>{needsLogin ? (isZh ? '未登录' : 'Signed out') : sub}</p>
      </div>
      {a.installed && <RowQuota agentId={a.id} zh={isZh} onOpen={() => onOpen(['codex', 'claude_code', 'antigravity'].includes(a.id) ? 'overview' : 'accounts')} />}
      <div className="nx-hub-acts" onClick={(e) => e.stopPropagation()}>
        {!a.installed ? (
          <button type="button" className="nx-hub-btn is-pri" disabled={busy} onClick={() => act('install')}>
            {busy ? <Spinner /> : null}{a.install.command ? (isZh ? '安装' : 'Install') : (isZh ? '下载' : 'Download')}
          </button>
        ) : needsLogin ? (
          <button type="button" className="nx-hub-btn" disabled={busy} onClick={() => act('login')}>{busy ? <Spinner /> : HubIcon.login}{isZh ? '登录' : 'Sign in'}</button>
        ) : needsKey ? (
          <button type="button" className="nx-hub-btn" onClick={() => onOpen('network')}>{HubIcon.key}{isZh ? '填 Key' : 'Add key'}</button>
        ) : launchesApp(a) ? (
          /* M-07 桌面客户端优先 (DSH): 这个按钮打开客户端 */
          <button type="button" className="nx-hub-iconbtn" title={isZh ? '打开桌面客户端' : 'Open desktop app'} aria-label={isZh ? '打开桌面客户端' : 'Open desktop app'}
            onClick={() => void api().agentHubOpenApp?.(a.id)}>{HubIcon.app}</button>
        ) : canOpenConsole(a.id) ? (
          /* B-04 按住 ⌥ 点 = 接着上一次 */
          <button type="button" className="nx-hub-iconbtn" disabled={!!denied}
            title={denied ? deniedTip : (isZh ? '打开控制台 (按住 ⌥ 点 = 接着上一次)' : 'Open console (⌥-click to continue last)')} aria-label={isZh ? '打开控制台' : 'Open console'}
            onClick={(e) => act(e.altKey ? 'continue' : 'console')}>{HubIcon.console}</button>
        ) : null}
        {/* 11-27 晚: 「配置」不再单占一个按钮 (在 ⋯ 和详情页里), 给名字和额度让地方 */}
        <button type="button" className={`nx-hub-iconbtn${menu ? ' is-on' : ''}`} title={isZh ? '更多' : 'More'} aria-label={isZh ? '更多' : 'More'} aria-haspopup="menu"
          onClick={(e) => { const r = (e.currentTarget as HTMLElement).getBoundingClientRect(); setMenu({ x: r.right - 200, y: r.bottom + 4 }); }}>{HubIcon.more}</button>
      </div>
      {menu && <ContextMenu at={menu} items={items} onClose={() => setMenu(null)} />}
    </div>
  );
};

const EFFORT_ZH: Record<string, string> = { low: '低', medium: '中', high: '高' };

type DetailTab = 'overview' | 'model' | 'network';


const ACCOUNT_ICON: Record<HubAccount['kind'], React.ReactNode> = {
  /* 订阅: 一颗星; Key: 钥匙; 没配: 空心圈 */
  subscription: <svg width="11" height="11" viewBox="0 0 16 16" fill="currentColor" aria-hidden><path d="M8 1.8l1.8 3.9 4.2.4-3.2 2.8.9 4.1L8 10.9 4.3 13l.9-4.1L2 6.1l4.2-.4z" /></svg>,
  apiKey: <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden><circle cx="5.5" cy="10.5" r="3" /><path d="M7.7 8.3 13.5 2.5M11.5 4.5l1.5 1.5" /></svg>,
  none: <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden><circle cx="8" cy="8" r="5.5" /></svg>,
  unknown: <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden><circle cx="8" cy="8" r="5.5" /></svg>,
};

const WEEK_ZH = ['日', '一', '二', '三', '四', '五', '六'];
const WEEK_EN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** 模型名 → 它家官方 logo (provider-logos 里的文件名); 认不出就不放 logo */
function modelBrand(model: string): string | undefined {
  const m = model.toLowerCase().split('/').pop() ?? '';
  if (/deepseek/.test(m)) return 'deepseek';
  if (/^(gpt|o\d|codex|chatgpt)/.test(m)) return 'openai';
  if (/claude|opus|sonnet|haiku/.test(m)) return 'anthropic';
  if (/kimi|moonshot/.test(m)) return 'kimi';
  if (/glm|zhipu/.test(m)) return 'glm';
  if (/qwen/.test(m)) return 'dashscope';
  if (/doubao|seed/.test(m)) return 'doubao';
  if (/gemini/.test(m)) return 'gemini';
  if (/grok/.test(m)) return 'grok';
  if (/minimax|abab/.test(m)) return 'minimax';
  if (/mistral|codestral|devstral/.test(m)) return 'mistral';
  return undefined;
}

const TokenChart: React.FC<{ t: NonNullable<HubAgentStatus['tokens']>; isZh: boolean }> = ({ t, isZh }) => {
  const [sel, setSel] = useState<number | null>(null);
  const parts = t.dayParts ?? t.days.map((d) => ({ input: d, output: 0, cacheRead: 0 }));
  const max = Math.max(1, ...parts.map(tokSum));
  const today = new Date().getDay();
  const label = (i: number) => (isZh ? WEEK_ZH : WEEK_EN)[(today - 6 + i + 7) % 7];
  const dayName = (i: number) => (i === 6 ? (isZh ? '今天' : 'Today') : i === 5 ? (isZh ? '昨天' : 'Yesterday') : isZh ? `周${label(i)}` : label(i));
  /* 从上到下 */
  const SERIES: Array<{ k: keyof TokTotals; cls: string; name: string }> = [
    { k: 'output', cls: 's2', name: isZh ? '输出' : 'Output' },
    { k: 'input', cls: 's1', name: isZh ? '输入' : 'Input' },
    { k: 'cacheRead', cls: 's3', name: isZh ? '缓存读' : 'Cache read' },
  ];
  const cur = sel === null ? t.week : parts[sel];
  const rows = (sel === null ? t.weekModels : t.dayModels?.[sel]) ?? [];
  const rowMax = Math.max(1, ...rows.map(tokSum));
  return (
    <section className="nx-hub-card">
      <header>
        <b key={sel ?? 'w'} className="nx-hub-swap">{sel === null ? (isZh ? '近 7 天' : 'Last 7 days') : dayName(sel)}</b>
        <em title={tokTip(cur, isZh)}>{fmtTok(tokSum(cur))}</em>
        {sel !== null && (
          <button type="button" className="nx-hub-chip" onClick={() => setSel(null)} title={isZh ? '回到 7 天合计' : 'Back to 7-day total'}>
            {isZh ? '7 天' : '7 days'}
            <svg width="9" height="9" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden><path d="M2.5 2.5l5 5M7.5 2.5l-5 5" /></svg>
          </button>
        )}
        <span className="nx-hub-legend">
          {SERIES.map((s) => <span key={s.k} title={s.name}><i className={s.cls} />{s.name}<em>{fmtTok(cur[s.k])}</em></span>)}
        </span>
      </header>
      <div className={`nx-hub-chart${sel !== null ? ' has-sel' : ''}`} role="listbox" aria-label={isZh ? '近 7 天每天的 token 用量' : 'Tokens per day, last 7 days'}>
        {parts.map((p, i) => {
          const sum = tokSum(p);
          return (
            <button
              type="button"
              role="option"
              aria-selected={sel === i}
              key={i}
              className={`nx-hub-col${sel === i ? ' is-sel' : ''}${i === 6 ? ' is-today' : ''}`}
              title={`${dayName(i)} · ${fmtTok(sum)}`}
              onClick={() => setSel(sel === i ? null : i)}
            >
              <span className="nx-hub-col-plot">
                {sum > 0
                  ? (
                    <span className="nx-hub-bar" style={{ height: `${Math.max(4, (sum / max) * 100)}%`, animationDelay: `${i * 30}ms` }}>
                      {SERIES.map((s) => p[s.k] > 0 && <i key={s.k} className={s.cls} style={{ flexGrow: p[s.k] }} />)}
                    </span>
                  )
                  : <u />}
              </span>
              <span className="nx-hub-col-x">{i === 6 ? (isZh ? '今天' : 'Today') : label(i)}</span>
            </button>
          );
        })}
      </div>
      <div className="nx-hub-models" key={`m${sel ?? 'w'}`}>
        {rows.length === 0
          ? <span className="nx-hub-models-empty">{isZh ? '这天没派活' : 'No runs this day'}</span>
          : rows.map((r) => {
            const brand = r.model ? modelBrand(r.model) : undefined;
            return (
              <div key={`${r.kind}:${r.model}`} className="nx-hub-mrow" title={`${r.channel ?? ''}${r.channel ? ' · ' : ''}${tokTip(r, isZh)} · ${isZh ? `${r.runs} 次` : `${r.runs} runs`}`}>
                <span className="nx-hub-mlogo">{brand ? <ProviderBrandLogo presetId={brand} size={16} /> : <i />}</span>
                <b className={r.model ? '' : 'is-none'}>{r.model || (isZh ? '没记模型 (旧记录)' : 'Model not recorded')}</b>
                <span className={`nx-hub-acct is-${r.kind}`}>
                  {ACCOUNT_ICON[r.kind]}
                  {r.kind === 'subscription' ? (isZh ? '订阅' : 'Plan') : r.kind === 'apiKey' ? (r.channel?.split(' · ').pop() || 'Key') : (isZh ? '未知' : 'Unknown')}
                </span>
                <em>{fmtTok(tokSum(r))}</em>
                <span className="nx-hub-mbar"><i style={{ transform: `translateX(${Math.min(100, Math.max(2, (tokSum(r) / rowMax) * 100)) - 100}%)` }} /></span>
              </div>
            );
          })}
      </div>
    </section>
  );
};

const Detail: React.FC<{ a: HubAgentStatus; work: ExternalWork[]; isZh: boolean; onBack: () => void; onChange: (patch: HubSettings) => void; onAction: (a: HubAgentStatus, kind: 'install' | 'login') => void }> = ({ a, work, isZh, onBack, onChange, onAction }) => {
  const enabled = a.settings.enabled !== false;
  const [tab, setTab] = usePersistedState<DetailTab>('hub:detail-tab', 'overview', oneOf<DetailTab>('overview', 'model', 'network'));
  /* 点了「代理」但还没填地址: 先出输入框, 填了才存 (存一个没地址的自定义没意义) */
  const [proxyEditing, setProxyEditing] = useState(false);
  const [proxyErr, setProxyErr] = useState(false);
  useEffect(() => { setProxyEditing(false); setProxyErr(false); }, [a.id]);
  const needsSignIn = (a.account.kind === 'none' || a.account.kind === 'unknown');
  const tabs: Array<[DetailTab, string]> = [
    ['overview', isZh ? '概览' : 'Overview'],
    ...(a.id !== 'zcode' ? [['model', isZh ? '模型' : 'Model'] as [DetailTab, string]] : []),
    ['network', a.api ? (isZh ? '网络与接口' : 'Network & API') : (isZh ? '网络' : 'Network')],
  ];
  return (
    <div className="nx-hub nx-page-in">
      <div className="nx-hub-hd">
        <button type="button" className="nx-hub-ic" onClick={onBack} aria-label={isZh ? '返回' : 'Back'}>
          <svg width="14" height="14" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><path d="M7.5 2.5 4 6l3.5 3.5" /></svg>
        </button>
        <b>Agent Hub</b>
      </div>
      <div className="nx-hub-dt">
        <div className="nx-hub-top">
          <img src={hubLogo(a.id)} alt="" draggable={false} data-hub-logo={a.id} />
          <div>
            <b>{a.name}{a.version && <small>{a.version}</small>}</b>
            <span className={`nx-hub-acct is-${a.account.kind}`} title={a.account.kind === 'subscription' ? (isZh ? '官方订阅' : 'Subscription') : a.account.kind === 'apiKey' ? (isZh ? 'API Key / 第三方渠道' : 'API key / provider') : ''}>
              {ACCOUNT_ICON[a.account.kind]}{a.account.label}
            </span>
          </div>
          <span className="nx-hub-sp" />
          {/* 还没账号: 一个主按钮去授权 (Key 类的去「网络与接口」页填) */}
          {needsSignIn && (a.api
            ? <button type="button" className="nx-hub-btn is-pri" onClick={() => setTab('network')}>{isZh ? '填 API Key' : 'Add API key'}</button>
            : (a.login || a.id === 'zcode') && <button type="button" className="nx-hub-btn is-pri" onClick={() => onAction(a, 'login')}>{isZh ? '授权' : 'Sign in'}</button>)}
          <Switch on={enabled} onChange={(v) => onChange({ enabled: v })} label={enabled ? (isZh ? '参与派活 (点一下关掉)' : 'Takes team tasks') : (isZh ? '不参与派活 (点一下打开)' : 'Not taking tasks')} />
        </div>

        <div className="nx-hub-tabs" role="tablist">
          {tabs.map(([k, label]) => (
            <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'is-on' : ''} onClick={() => setTab(k)}>{label}</button>
          ))}
        </div>

        {tab === 'overview' && (
          <div className="nx-hub-pane" key="overview">
            {work.length > 0 && (
              <section className="nx-hub-card">
                <header><b>{isZh ? '正在干' : 'Working on'}</b></header>
                <div className="nx-hub-hist">
                  {work.map((w) => (
                    <button
                      type="button"
                      key={`${w.sessionId}:${w.memberId}`}
                      onClick={() => window.dispatchEvent(new CustomEvent('neox:select-session', { detail: { sessionId: w.sessionId } }))}
                    >
                      <span title={w.task}>{[w.role, shortTask(w.task, 40)].filter(Boolean).join(' · ') || (isZh ? '团队任务' : 'Team task')}</span>
                      <em key={w.status} className={w.status === 'stalled' ? 'is-warn' : 'is-run'}>{w.status === 'stalled' ? (isZh ? '卡住了' : 'Stalled') : (isZh ? '在干' : 'Working')}</em>
                    </button>
                  ))}
                </div>
              </section>
            )}
            {(a.id === 'codex' || a.id === 'claude_code' || a.id === 'antigravity') && a.installed && <HubAccountsCard agentId={a.id} isZh={isZh} />}
            {(a.id === 'codex' || a.id === 'antigravity') && <HubSettingsHistory agentId={a.id} isZh={isZh} />}
            {a.id === 'deepseek_harness' && a.installed && <DshConfigCard a={a} isZh={isZh} />}
            {a.usage && a.usage.windows.length > 0 && (
              <section className="nx-hub-card">
                <header><b>{isZh ? '订阅额度' : 'Plan usage'}</b>{a.usage.plan && <em>{a.usage.plan}</em>}</header>
                <UsageBars usage={a.usage} isZh={isZh} />
              </section>
            )}
            {a.tokens
              ? <TokenChart t={a.tokens} isZh={isZh} />
              : (
                <section className="nx-hub-card is-empty">
                  <b>{isZh ? '还没给它派过活' : 'No runs yet'}</b>
                  <span>{isZh ? '在对话里组队时点名它，用量会记在这里' : 'Name it when you form a team; its usage shows up here'}</span>
                </section>
              )}
          </div>
        )}

        {tab === 'model' && a.id !== 'zcode' && (
          <div className="nx-hub-pane" key="model">
          {(a.id === 'opencode' || a.id === 'pi') && a.installed && (
            <HubDeepSeekCard target={a.id} current={a.settings.model} isZh={isZh} onDone={(model) => onChange({ model })} />
          )}
          <div className="nx-hub-kv">
            <span>{isZh ? '模型' : 'Model'}</span>
            <Picker
              mono
              isZh={isZh}
              custom
              value={a.settings.model ?? ''}
              options={[
                { value: '', label: isZh ? '使用自身配置' : 'Its own default', hint: a.ownModel },
                ...(a.models ?? []).map((m) => ({ value: m, label: m })),
              ]}
              onChange={(model) => onChange({ model })}
            />

            {(a.efforts?.length ?? 0) > 0 && (<>
              <span>{isZh ? '推理强度' : 'Effort'}</span>
              <Seg
                value={a.settings.effort ?? ''}
                options={[['', isZh ? '默认' : 'Default'], ...(a.efforts ?? []).map((e): [string, string] => [e, isZh ? EFFORT_ZH[e] ?? e : e])]}
                onChange={(effort) => onChange({ effort })}
              />
            </>)}

            {a.supportsProfile && (<>
              <span>{isZh ? '配置档' : 'Profile'}</span>
              <Picker
                mono
                isZh={isZh}
                value={a.settings.profile ?? ''}
                options={[{ value: '', label: isZh ? '不用配置档' : 'None' }, ...(a.profiles ?? []).map((p) => ({ value: p, label: p }))]}
                onChange={(profile) => onChange({ profile })}
              />
            </>)}

            <span>{isZh ? '工作区' : 'Workspace'}</span>
            <Seg
              value={a.settings.isolation ?? 'worktree'}
              options={[['worktree', isZh ? '独立副本' : 'Own worktree'], ['workspace', isZh ? '当前目录' : 'Current folder']]}
              onChange={(v) => onChange({ isolation: v as 'worktree' | 'workspace' })}
            />

            {/* 权限档 (V-24): 不选 = 跟会话的审批模式; 它自己配置里写得更严时照它的 */}
            <span>{isZh ? '权限' : 'Permissions'}</span>
            <Seg
              value={a.settings.permission ?? ''}
              options={[['', isZh ? '跟会话' : 'Session'], ['readonly', isZh ? '只读' : 'Read-only'], ['workspace', isZh ? '工作区内' : 'Workspace'], ['full', isZh ? '全自动' : 'Full auto']]}
              onChange={(v) => onChange({ permission: (v || '') as HubSettings['permission'] })}
            />
          </div>
          </div>
        )}

        {tab === 'network' && (
          <div className="nx-hub-pane" key="network">
          <div className="nx-hub-kv">
          {/* 网络出口: 每个 Agent 可以走不同的代理 (C56); 自定义时下面一行填地址 */}
          <span>{isZh ? '网络' : 'Network'}</span>
          <Seg
            value={proxyEditing ? 'custom' : (a.settings.proxyMode ?? 'system')}
            options={[['system', isZh ? '跟系统' : 'System'], ['direct', isZh ? '直连' : 'Direct'], ['custom', isZh ? '代理' : 'Proxy']]}
            onChange={(v) => { if (v === 'custom' && !a.settings.proxyUrl) setProxyEditing(true); else onChange({ proxyMode: v as HubSettings['proxyMode'] }); }}
          />
          {(a.settings.proxyMode === 'custom' || proxyEditing) && (<>
            <span />
            <TextField
              mono
              autoFocus={proxyEditing}
              value={a.settings.proxyUrl}
              placeholder="http://127.0.0.1:7890 · socks5://…"
              onCommit={(proxyUrl) => {
                if (!proxyUrl) { setProxyEditing(false); setProxyErr(false); return; }
                /* 跟主进程同一条规则: 协议 (http / https / socks) + 主机 + 端口; 不对就不存、说一声 */
                if (!/^(https?|socks5h?|socks4):\/\/([^@\s/]+@)?[^\s:/]+:\d{1,5}\/?$/i.test(proxyUrl)) { setProxyErr(true); return; }
                setProxyErr(false); setProxyEditing(false); onChange({ proxyMode: 'custom', proxyUrl });
              }}
            />
            {proxyErr && (<><span /><em className="nx-hub-err-inline">{isZh ? '地址要写全：协议://主机:端口，例如 http://127.0.0.1:7890' : 'Use scheme://host:port, e.g. http://127.0.0.1:7890'}</em></>)}
          </>)}
          </div>

          {a.api && (
            <div className="nx-hub-sec">
              <b>{isZh ? '接口' : 'API'}</b>
              <div className="nx-hub-kv">
                <span>{isZh ? '地址' : 'Base URL'}</span>
                <TextField mono value={a.settings.apiBaseUrl} placeholder={a.id === 'deepseek_harness' ? 'https://api.deepseek.com' : 'https://api.anthropic.com'} onCommit={(apiBaseUrl) => onChange({ apiBaseUrl })} />
                <span>{isZh ? '密钥' : 'API key'}</span>
                <span className="nx-hub-key">
                  <TextField mono secret value="" placeholder={a.apiKeySet ? (isZh ? '已保存 · 输入新的会替换' : 'Saved · type to replace') : (isZh ? '粘贴 API Key' : 'Paste API key')} onCommit={(apiKey) => { if (apiKey) onChange({ apiKey }); }} />
                  {a.apiKeySet && <button type="button" className="nx-hub-btn" onClick={() => onChange({ apiKey: '' })}>{isZh ? '清除' : 'Clear'}</button>}
                </span>
              </div>
            </div>
          )}
          {(a.id === 'zcode' || a.id === 'opencode') && (
            <div className="nx-hub-sec">
              <b>{isZh ? '额度来源' : 'Quota source'}</b>
              <div className="nx-hub-kv">
                <span>{a.id === 'zcode' ? (isZh ? 'Coding Plan Key' : 'Coding plan key') : (isZh ? 'Console Cookie' : 'Console cookie')}</span>
                <span className="nx-hub-key">
                  <TextField mono secret value="" placeholder={a.quotaKeySet ? (isZh ? '已保存 · 输入新的会替换' : 'Saved · type to replace') : (a.id === 'zcode' ? (isZh ? '粘 GLM Coding Plan Key（不用开 ZCode 客户端）' : 'Paste a GLM Coding Plan key') : (isZh ? '整串 Cookie（含 __Host-console_session）' : 'Full cookie incl. __Host-console_session'))} onCommit={(quotaKey) => { if (quotaKey) onChange({ quotaKey }); }} />
                  {a.quotaKeySet && <button type="button" className="nx-hub-btn" onClick={() => onChange({ quotaKey: '' })}>{isZh ? '清除' : 'Clear'}</button>}
                </span>
                {a.id === 'zcode' && (<>
                  <span>{isZh ? '区域' : 'Region'}</span>
                  <span className="nx-hub-key">
                    <button type="button" className="nx-hub-btn" onClick={() => onChange({ quotaRegion: 'global' })}>{(a.settings.quotaRegion ?? 'global') === 'global' ? '✓ ' : ''}Z.AI</button>
                    <button type="button" className="nx-hub-btn" onClick={() => onChange({ quotaRegion: 'cn' })}>{a.settings.quotaRegion === 'cn' ? '✓ ' : ''}BigModel</button>
                  </span>
                </>)}
              </div>
            </div>
          )}
          </div>
        )}
      </div>
    </div>
  );
};

export const AgentHubSurfaceViewer: React.FC = () => {
  const { isZh } = useI18n();
  const work = useExternalWork();
  const [list, setList] = useState<HubAgentStatus[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  /* 停在哪 (哪个页签 / 打开的哪家) 跨重启记住 */
  const [openId, setOpenId] = usePersistedState<string | null>('hub:open', null, (v): v is string | null => v === null || typeof v === 'string');
  /* 11-28 晚 升级页 (不持久: 重开 Hub 回列表) */
  const [upgradeOpen, setUpgradeOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  /* 从列表的图标 / 右键菜单进来时直接落到哪个页签 */
  const [jumpTab, setJumpTab] = useState<string | undefined>(undefined);
  /* D-04 顶栏额度面板「在 Neox 打开」→ 直接翻到那一家 (Codex / Claude / 反重力落概览, 别家落账号页) */
  useEffect(() => {
    const h = (e: Event) => {
      const id = (e as CustomEvent<{ agentId?: string }>).detail?.agentId;
      if (!id) return;
      setJumpTab(['codex', 'claude_code', 'antigravity'].includes(id) ? 'overview' : 'accounts');
      setOpenId(id);
    };
    window.addEventListener('neox:hub-open-agent', h);
    return () => window.removeEventListener('neox:hub-open-agent', h);
  }, [setOpenId]);
  const updates = useCliUpdates();
  const [onlyRunning, setOnlyRunning] = usePersistedState<boolean>('hub:only-running', false, (v): v is boolean => typeof v === 'boolean');
  const [showInstallable, setShowInstallable] = usePersistedState<boolean>('hub:show-installable', false, (v): v is boolean => typeof v === 'boolean');
  /* B-06 拖拽排序 (记住) */
  const [order, setOrder] = usePersistedState<string[]>('hub:order', [], (v): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string'));
  const [dragId, setDragId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);
  const [gate, setGate] = useState<{ id: string; msg: string } | null>(null);
  /* 11-29 清单 9.7: 第三页「调度」= Director 总控配置 */
  const [tab, setTab] = usePersistedState<'agents' | 'usage' | 'director'>('hub:tab', 'agents', oneOf('agents', 'usage', 'director'));
  /* 别处 (模型选择器的 Director 行 / ⌘K) 要直接跳到某一页 */
  useEffect(() => {
    const h = (e: Event) => {
      const t = (e as CustomEvent<string>).detail;
      if (t === 'agents' || t === 'usage' || t === 'director') { setOpenId(null); setUpgradeOpen(false); setTab(t); }
    };
    window.addEventListener('neox:hub-open-tab', h);
    return () => window.removeEventListener('neox:hub-open-tab', h);
  }, [setTab, setOpenId]);
  /* 各家额度一份, 发给列表行尾和账号卡 */
  const roster = useQuotaRoster(true);

  const load = useCallback(async (refresh = false) => {
    const fn = api().agentHubList;
    if (!fn) { setError(isZh ? '这个版本还不支持' : 'Not supported in this version'); return; }
    setRefreshing(true);
    try { setList(await fn({ refresh })); setError(null); }
    catch { setError(isZh ? '读不到本机的 Agent' : 'Could not read local agents'); }
    finally { setRefreshing(false); }
  }, [isZh]);

  useEffect(() => { void load(); }, [load]);

  const onChange = useCallback(async (id: string, patch: HubSettings) => {
    /* 先改界面再落盘: 落盘失败就退回去并说一声 */
    const { apiKey: _secret, ...visible } = patch;
    setList((cur) => cur?.map((a) => (a.id === id ? { ...a, settings: { ...a.settings, ...visible } } : a)) ?? cur);
    const r = await api().agentHubSet?.(id, patch);
    if (!r?.ok) { setError(isZh ? '设置没存上' : 'Could not save'); void load(); return; }
    setList((cur) => cur?.map((a) => (a.id === id ? { ...a, settings: r.settings ?? a.settings, apiKeySet: r.apiKeySet ?? a.apiKeySet, quotaKeySet: r.quotaKeySet ?? a.quotaKeySet } : a)) ?? cur);
    /* 接口 / 模型改了, 账号那一行 (「还没配 API Key」→ 域名) 要跟着变 */
    if ('apiKey' in patch || 'apiBaseUrl' in patch || 'quotaKey' in patch || 'quotaRegion' in patch || 'model' in patch || 'profile' in patch) void load();
  }, [isZh, load]);

  const onAction = useCallback(async (a: HubAgentStatus, kind: 'install' | 'login') => {
    if (kind === 'install' && !a.install.command) { if (a.install.url) void api().openExternal?.(a.install.url); return; }
    /* L-07 ZCode: 用它自己的命令行登录 (`login zai`, 浏览器授权), 在控制台标签里跑 —— 跟别家一样过网络闸 */
    if (kind === 'login' && a.id === 'zcode') { openAgentConsole({ agent: 'zcode', action: 'login' }); return; }
    const cmd = kind === 'install' ? a.install.command : a.login;
    if (!cmd) return;
    /* 登录订阅账号先过常用网络闸; 过了就盯本机登录文件, 登好自动刷新 (claude / agy 登完不退出, 等不到命令结束) */
    if (kind === 'login' && api().directorLogin) {
      const g = await api().directorLogin!(a.id, { launch: false });
      if (!g.ok && g.gate) { setGate({ id: a.id, msg: g.error ?? '' }); return; }
    }
    setGate(null);
    setBusy(a.id);
    try { await runInTerminal(cmd); } finally { setBusy(null); void load(true); }
  }, [load]);

  useEffect(() => api().onDirectorLoginDone?.((p) => { if (p.status === 'logged-in') void load(true); }), [load]);

  const trustNetwork = useCallback(async () => {
    const g = gate;
    if (!g) return;
    await api().directorNetworks?.({ action: 'trust' });
    setGate(null);
    const a = list?.find((x) => x.id === g.id);
    if (a) void onAction(a, 'login');
  }, [gate, list, onAction]);

  const opened = useMemo(() => list?.find((a) => a.id === openId) ?? null, [list, openId]);
  const workOf = (id: string) => work.get(id) ?? [];
  /* A-02 列表滚到哪: 进详情再返回回到原处 */
  const listScroll = React.useRef(0);
  const listWrap = React.useRef<HTMLDivElement | null>(null);
  /* 11-28 晚: 黑玻璃跟鼠标的那团高光撤掉 —— 它只铺在页签条下面, 一亮就跟页签条分成上下两色; 每动一下整块重绘, 右栏发卡 */
  /* 11-29 清单 9.4 两指滑: 往右扫 = 后退 (升级页 / 那一家 → 列表), 往左扫 = 前进 (回到刚才那一家); 鼠标侧键同 */
  const [swipeEl, setSwipeEl] = useState<HTMLDivElement | null>(null);
  const lastOpened = React.useRef<string | null>(null);
  const detailWrap = useCallback((n: HTMLDivElement | null) => { if (n) setSwipeEl(n); }, []);
  const listWrapRef = useCallback((n: HTMLDivElement | null) => { listWrap.current = n; if (n) setSwipeEl(n); }, []);
  useSwipeNav(swipeEl, {
    onBack: upgradeOpen ? () => setUpgradeOpen(false)
      : openId ? () => { lastOpened.current = openId; setOpenId(null); setJumpTab(undefined); }
      : undefined,
    onForward: !upgradeOpen && !openId && lastOpened.current ? () => setOpenId(lastOpened.current) : undefined,
  });
  React.useLayoutEffect(() => {
    if (opened || !listScroll.current) return;
    const want = listScroll.current;
    const apply = () => { if (listWrap.current) listWrap.current.scrollTop = want; };
    apply();
    /* 底下的自定义 Agent 是异步出来的, 高度够了再滚一次 */
    const t = window.setTimeout(apply, 180);
    return () => window.clearTimeout(t);
  }, [opened]);

  if (upgradeOpen && list) {
    const items = list.filter((a) => a.installed && updates[a.id])
      .map((a) => ({ a, u: updates[a.id], running: Math.max((a as { procs?: number }).procs ?? 0, workOf(a.id).length) }));
    return (
      <div className="nx-hub-wrap" ref={detailWrap}>
        <HubUpgradePage items={items} zh={isZh} onBack={() => setUpgradeOpen(false)} onDone={() => void load(true)} />
      </div>
    );
  }

  if (opened) {
    /* Claude Code / Codex / 反重力: 完整详情页 (概览 · 用量 · 会话 · 账号 · 配置 · 网络 · 调用); 其它家沿用简版 */
    if (hasFullPage(opened.id)) {
      return (
        <div className="nx-hub-wrap" ref={detailWrap}>
          <React.Suspense fallback={<div className="nx-hub-skel" aria-busy="true"><i /><i /><i /></div>}>
            <HubAgentPage a={opened} work={workOf(opened.id)} isZh={isZh} initialTab={jumpTab}
              onBack={() => { setOpenId(null); setJumpTab(undefined); }}
              onChange={(p) => void onChange(opened.id, p)} onAction={(x, k) => void onAction(x, k)} onReload={() => void load(true)} />
          </React.Suspense>
        </div>
      );
    }
    return (
      <div className="nx-hub-wrap" ref={detailWrap}>
        <Detail a={opened} work={workOf(opened.id)} isZh={isZh} onBack={() => setOpenId(null)} onChange={(p) => void onChange(opened.id, p)} onAction={(x, k) => void onAction(x, k)} />
      </div>
    );
  }

  return (
    <div className="nx-hub-wrap" ref={listWrapRef} onScroll={(e) => { listScroll.current = (e.currentTarget as HTMLDivElement).scrollTop; }}>
      <div className="nx-hub nx-page-back">
        <div className="nx-hub-hd">
          <b>Agent Hub</b>
          <span className="nx-hub-views" role="tablist" data-on={tab}>
            <i aria-hidden />
            <button type="button" role="tab" aria-selected={tab === 'agents'} onClick={() => setTab('agents')}>{isZh ? 'Agent' : 'Agents'}</button>
            <button type="button" role="tab" aria-selected={tab === 'usage'} onClick={() => setTab('usage')}>{isZh ? '用量' : 'Usage'}</button>
            <button type="button" role="tab" aria-selected={tab === 'director'} onClick={() => setTab('director')}>{isZh ? '调度' : 'Director'}</button>
          </span>
          <span className="nx-hub-sp" />
          <button
            type="button"
            className={`nx-hub-ic${refreshing || roster.busy ? ' is-spin' : ''}`}
            onClick={() => { void load(true); void roster.load(false); }}
            aria-label={isZh ? '刷新本机状态' : 'Refresh local status'}
            title={isZh ? '刷新本机状态（只读，不主动联网）' : 'Refresh local status (passive, read-only)'}
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round"><path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9M13.5 2.5v3h-3" /></svg>
          </button>
        </div>
        {error && <div className="nx-hub-err">{error}</div>}
        {gate && (
          <div className="nx-hub-gate">
            <span>{isZh ? '不是平时的网络，先确认再登录' : 'Unfamiliar network — confirm before signing in'}</span>
            <button type="button" className="nx-hub-btn is-pri" title={gate.msg} onClick={() => void trustNetwork()}>{isZh ? '是我的网络' : "It's mine"}</button>
            <button type="button" className="nx-hub-btn" onClick={() => setGate(null)}>{isZh ? '算了' : 'Cancel'}</button>
          </div>
        )}
        {tab === 'director' ? (
          <React.Suspense fallback={<div className="nx-hb-plate">{[0, 1, 2].map((i) => <div key={i} className="nx-hub-row is-skel"><i /><div><s /><s /></div></div>)}</div>}>
            <DirectorConfigView isZh={isZh} onGoAgents={() => setTab('agents')} />
          </React.Suspense>
        ) : tab === 'usage' ? (
          /* 用量页按需加载: 加载那一下给骨架行, 不留空白 */
          <React.Suspense fallback={<div className="nx-hub-list">{[0, 1, 2].map((i) => <div key={i} className="nx-hub-row is-skel"><i /><div><s /><s /></div></div>)}</div>}>
            <DirectorUsageView />
          </React.Suspense>
        ) : (
          <div className="nx-hub-list">
            {/* I-16: 一家都没装 —— 一行引导, 一键装最常用的 (Codex) */}
            {list !== null && list.length > 0 && !list.some((a) => a.installed) && (() => {
              const rec = list.find((a) => a.id === 'codex') ?? list[0];
              return (
                <div className="nx-hb-empty">
                  <img src={NeoxIllus.accSignin} alt="" draggable={false} />
                  <b>{isZh ? '本机还没有编码 Agent' : 'No coding agent on this machine yet'}</b>
                  <span>{isZh ? '装一个就能在这里派活、看额度' : 'Install one to dispatch work and track quota here'}</span>
                  <button type="button" className="nx-hb-pri" disabled={busy === rec.id} onClick={() => void onAction(rec, 'install')}>
                    {busy === rec.id ? <Spinner /> : null}{isZh ? `装 ${rec.name}` : `Install ${rec.name}`}
                  </button>
                </div>
              );
            })()}
            {list === null && !error
              ? <><div className="nx-hb-sec">&nbsp;</div><div className="nx-hb-plate">{Array.from({ length: 8 }, (_, i) => <div key={i} className="nx-hub-row is-skel"><i /><div><s style={{ width: `${[46, 38, 52, 30, 44, 36, 48, 40][i]}%` }} /><s /></div></div>)}</div></>
              : (() => {
                const isRunning = (a: HubAgentStatus & { procs?: number }) => (a.procs ?? 0) > 0 || workOf(a.id).length > 0;
                                /* I-11: 正在干活的排上面 (稳定排序, 其余保持原顺序); B-07: 没装的收到底部「可安装」 */
                /* B-06 用户拖过顺序就按用户的; 没拖过才用「在干活的排上面」 */
                const rank = (id: string) => { const i = order.indexOf(id); return i < 0 ? 999 : i; };
                const sorted = [...(list ?? [])].sort((x, y) => (order.length ? rank(x.id) - rank(y.id) : Number(workOf(y.id).length > 0) - Number(workOf(x.id).length > 0)));
                const shown = sorted.filter((a) => a.installed && (!onlyRunning || isRunning(a)));
                const notInstalled = sorted.filter((a) => !a.installed);
                const drop = (targetId: string) => {
                  const from = dragId;
                  setDragId(null); setOverId(null);
                  if (!from || from === targetId) return;
                  const ids = sorted.map((x) => x.id).filter((id) => id !== from);
                  ids.splice(ids.indexOf(targetId), 0, from);
                  setOrder(ids);
                };
                const row = (a: HubAgentStatus, i: number) => (
                  <div key={a.id} className={`nx-hub-drag${dragId === a.id ? ' is-dragging' : ''}${overId === a.id && dragId !== a.id ? ' is-over' : ''}`}
                    draggable={a.installed}
                    onDragStart={(e) => { setDragId(a.id); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', a.id); }}
                    onDragOver={(e) => { if (dragId) { e.preventDefault(); if (overId !== a.id) setOverId(a.id); } }}
                    onDragLeave={() => { if (overId === a.id) setOverId(null); }}
                    onDrop={(e) => { e.preventDefault(); drop(a.id); }}
                    onDragEnd={() => { setDragId(null); setOverId(null); }}>
                    <Row a={a} work={workOf(a.id)} isZh={isZh} busy={busy === a.id} i={i}
                      onOpen={(t) => { setJumpTab(t); setOpenId(a.id); }} onAction={(x, k) => void onAction(x, k)} onToggle={(on) => void onChange(a.id, { enabled: on })} />
                  </div>
                );
                return (
                  <>
                    {/* B-05 在跑的汇总胶囊, 点了只看在跑的 */}
                    {/* 额度条挪去了「概览」(11-27 晚: 每行行尾已经有自己的额度, 列表顶上再一条是重复) */}
                    {/* 11-28: 「N 个在跑」胶囊撤掉 —— 分段标题里已经有了 */}
                    {(onlyRunning || order.length > 0) && (
                      <div className="nx-hub-sum">
                        {onlyRunning && (
                          <button type="button" className="nx-hub-sum-chip is-on" onClick={() => setOnlyRunning(false)} aria-pressed>
                            <span>{isZh ? '看全部' : 'Show all'}</span>
                          </button>
                        )}
                        {/* B-06 拖过顺序才出现, 点了回到「在跑的排上面」 */}
                        {order.length > 0 && (
                          <button type="button" className="nx-hub-sum-reset" onClick={() => setOrder([])}>{isZh ? '恢复默认顺序' : 'Reset order'}</button>
                        )}
                      </div>
                    )}
                    {/* 11-28 设计稿: 分「在跑 / 空闲」两段, 每段一片 (黑玻璃里是一片玻璃) */}
                    {(() => {
                      const run = shown.filter(isRunning), idle = shown.filter((a) => !isRunning(a));
                      return (<>
                        {run.length > 0 && (<>
                          <div className="nx-hb-sec">{isZh ? '在跑' : 'Running'}<em>{run.length}</em></div>
                          <div className="nx-hb-plate">{run.map(row)}</div>
                        </>)}
                        {idle.length > 0 && !onlyRunning && (<>
                          <div className="nx-hb-sec">{isZh ? '空闲' : 'Idle'}<em>{idle.length}</em><span className="nx-hub-sp" /><span>{isZh ? '剩余' : 'Left'}</span></div>
                          <div className="nx-hb-plate">{idle.map((a, i) => row(a, i + run.length))}</div>
                        </>)}
                      </>);
                    })()}
                    {onlyRunning && shown.length === 0 && <HubEmpty art="clean" text={isZh ? '现在没有在跑的' : 'Nothing running right now'} />}
                    {/* 11-28 设计稿: 有新版的几家收成一条, 一键全部升级 (各开一个控制台标签跑升级命令) */}
                    {!onlyRunning && (() => {
                      const ups = shown.filter((a) => updates[a.id]);
                      if (!ups.length) return null;
                      return (
                        <div className="nx-hb-upd" title={ups.map((a) => `${a.name} ${updates[a.id].current} → ${updates[a.id].latest}`).join('\n')}>
                          <span className="nx-hb-upd-ic">{HubIcon.up}</span>
                          <span>{isZh ? `${ups.length} 个可更新` : `${ups.length} updates available`}</span>
                          <span className="nx-hb-upd-lg">{ups.slice(0, 5).map((a) => <img key={a.id} src={hubLogo(a.id)} alt="" data-hub-logo={a.id} draggable={false} />)}</span>
                          <span className="nx-hub-sp" />
                          {/* 11-28 晚: 不再点了就升 —— 进升级页 (勾选 → 二次确认 → 进度 → 核版本) */}
                          <button type="button" onClick={() => setUpgradeOpen(true)}>{isZh ? '更新' : 'Update'}</button>
                        </div>
                      );
                    })()}
                    {!onlyRunning && notInstalled.length > 0 && (<>
                      <button type="button" className={`nx-hb-sec is-fold${showInstallable ? ' is-open' : ''}`} onClick={() => setShowInstallable(!showInstallable)} aria-expanded={showInstallable}>
                        <svg viewBox="0 0 12 12" width="10" height="10" aria-hidden><path d="M4.5 3 7.5 6l-3 3" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
                        {isZh ? '可安装' : 'Available'}<em>{notInstalled.length}</em>
                      </button>
                      {showInstallable && <div className="nx-hb-plate">{notInstalled.map((a, i) => row(a, i))}</div>}
                    </>)}
                  </>
                );
              })()}
            {list !== null && <HubCustomAgents isZh={isZh} />}
          </div>
        )}
      </div>
    </div>
  );
};

export default AgentHubSurfaceViewer;
