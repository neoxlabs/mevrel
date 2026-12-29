import React from 'react';
import { createPortal } from 'react-dom';
import { ProviderBrandLogo } from '../../../pages/settings/tabs/ProviderBrandLogo';
import { shortTask } from '../../agent-timeline/TeamBoardPill';
import type { ExternalWork } from '../../../state/teamBoardStore';
import { usePersistedState, oneOf } from './usePersistedState';
import { CONSOLE_LOGOUT, resetAt, ContextMenu, HubEmpty, HubLogoTile, HubIcon, Picker, RunTag, Seg, Spinner, Switch, TextField, confirmAgentLogout, launchesApp, openAgentConsole, type MenuItem } from './hubControls';
import { HubSettingsHistory } from './HubSettingsHistory';
import { DirectorUsageAgentPage } from './DirectorUsageAgentPage';
import { DshConfigCard } from './DshConfigCard';
import { HubAuthModes } from './HubAuthModes';
import { AcctQuotaLine, type AcctQuota } from './HubAcctCard';
import { curSym, rosterQuota, windowLength, windowsQuota } from './hubAcctModel';
import { CheckinWeek, CountCard, CreditsCard, PaceCard, QuotaNone, UnlimitedCard, WalletCard, WalletEmpty, WinCard } from './HubPace';
import { useQuotaRow, useQuotaRows } from './HubQuotaStrip';
import { formatTokens } from './directorUsageFormat';
import type { HubAgentStatus, HubSettings } from './AgentHubSurfaceViewer';
import { confirmAsync } from '../../../components/confirmEvents';
import { dispatchOpFailed } from '../../../components/notifyEvents';
import { defaultIsZh } from '../../../hooks/useI18n';
import './hub-page.css';
import { NeoxIllus } from '../../../media/illus';
import { gateScore } from './gateScore';
import { AcctBrowser, AcctNet, BrowserLoginSheet } from './HubAcctAccess';

/* ── 数据形状 (跟主进程 agentProfile / director:accounts / liveQuota / netProbe 对齐) ── */
type Setting = { key: string; label: string; value: string | null; options?: string[]; free?: boolean; kind?: 'int' | 'bool'; advanced?: boolean; unsettable?: boolean };
type Session = { id: string; title: string; cwd: string | null; startedAt: number | null; lastAt: number; running: boolean; source?: string };
type Profile = {
  agent: string; configDir: string; files: Array<{ label: string; path: string; exists: boolean }>;
  identity: { email?: string; plan?: string; org?: string; role?: string; authKind: string; loggedIn: string; note?: string; region?: 'cn' | 'global'; planEndsAt?: number };
  /** 11-27 客户端自己报的额度 (ZCode 每日 token 桶) */
  meters?: Array<{ name: string; used: number; total: number; unit: 'token' | 'credit'; resetAt?: number }>;
  metersAt?: number;
  settings: Setting[]; lists: Array<{ id: string; title: string; items: Array<{ name: string; detail?: string; off?: boolean; fields?: Record<string, string> }> }>; sessions: Session[]; running: number;
  models?: Array<{ id: string; efforts: string[]; context?: number }>;
};
const kTok = (n?: number) => (!n ? undefined : n >= 1_000_000 ? `${Math.round(n / 100_000) / 10}M` : `${Math.round(n / 1000)}K`);
/** E-09 / E-10 模型清单 (本机缓存的官方 + 渠道清单, 带上下文) 和当前模型支持的推理档 */
type NamedModel = { id: string; label: string; family: string };
function modelCaps(profile: Profile | null, extra: string[] = [], named: NamedModel[] = [], zh = defaultIsZh()): { options: Array<{ value: string; label: string; hint?: string; group?: string }>; effortsFor: (model: string | null) => string[] | null } {
  const known = profile?.models ?? [];
  const ids = [...new Set([...known.map((m) => m.id), ...extra])].filter((id) => !named.some((n) => n.id === id));
  const latest = (alias: string) => named.find((n) => n.family === alias);
  return {
    options: [
      ...ids.map((id) => ({
        value: id, label: id,
        hint: latest(id) ? `→ ${latest(id)!.label}` : kTok(known.find((m) => m.id === id)?.context),
        ...(named.length ? { group: zh ? '跟着最新' : 'Latest' } : {}),
      })),
      ...named.map((n) => ({ value: n.id, label: n.label, hint: n.id, group: n.family[0].toUpperCase() + n.family.slice(1) })),
    ],
    effortsFor: (model) => { const m = known.find((x) => x.id === model); return m && m.efforts.length ? m.efforts : null; },
  };
}
/* Claude Code 认识的具体模型: 整个页面共用一份 (主进程一个版本只扫一次) */
let claudeModelsP: Promise<NamedModel[]> | null = null;
function useClaudeModels(on: boolean): NamedModel[] {
  const [list, setList] = React.useState<NamedModel[]>([]);
  React.useEffect(() => {
    if (!on) return;
    claudeModelsP ??= ((window as unknown as { neox?: { agentHubClaudeModels?: () => Promise<NamedModel[]> } }).neox?.agentHubClaudeModels?.() ?? Promise.resolve([])).catch(() => []);
    let live = true;
    void claudeModelsP.then((r) => { if (live) setList(r); });
    return () => { live = false; };
  }, [on]);
  return list;
}
type Account = { id: string; configDir: string; isDefault: boolean; preferred?: boolean; dispatch?: boolean; label?: string; loggedIn: string; authKind: string; plan: string | null; planTier?: string | null; billing?: string | null; provider?: string | null; email?: string | null; planSource?: string; planKnown?: boolean; alsoSubscription?: boolean; authTrouble?: string | null;
  /** 12-16 账号自己的出口 (null = 跟 Agent) / 遮过密码的代理地址 / 授权浏览器 */
  proxyMode?: 'direct' | 'custom' | null; proxyShown?: string | null; loginBrowser?: string | null };
type Win = { usedPercent: number; windowMinutes: number | null; resetsAt: number | null } | null;
type Quota = {
  vendor: string; ok: boolean; rateLimits?: { primary: Win; secondary: Win; planType: string | null; source?: string; credits?: { hasCredits: boolean; unlimited: boolean; balance: string | null } | null }; tier?: { id: string; name: string; upgradeUri: string | null }; error?: string; at?: number;
  /** O-07 反重力各组剩余 (agy /usage) */
  buckets?: Array<{ id: string; group: string; name: string; usedPercent: number; windowMinutes: number | null; resetsAt: number | null }>;
  /** H-04 Claude: 本机会话记录里的 5 小时块 / 本周 token (只读估算) */
  local?: { block: { startAt: number; endAt: number; tokens: number } | null; weekTokens: number; weekStart: number; truncated: boolean } | null;
  /** 11-28 晚 Claude 额度现查 (开了才有): 问到了 / 网络闸没放行的原因 + 只提醒不拦的话 */
  live?: { ok: boolean; at: number; reason?: string; notes?: string[] };
};
type Probe = { via: string; proxy: string | null; ip: string | null; country: string | null; colo: string | null; hops: Array<{ host: string; ok: boolean; ms: number | null; connectMs: number | null; tlsMs: number | null; status: number | null; error?: string; jitterMs?: number | null; runs?: number; okRuns?: number }>; at: number; denied?: string };
const hhmm = (t: number) => { const d = new Date(t); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
const fmtDur = (ms: number, zh: boolean) => {
  const s = Math.round(ms / 1000);
  if (s < 60) return zh ? `${s} 秒` : `${s}s`;
  const m = Math.floor(s / 60);
  return zh ? `${m} 分 ${s % 60} 秒` : `${m}m ${s % 60}s`;
};
/** G-06 主进程 agentHub:recentRuns (跟 agentHub/recentRuns.ts 对齐) */
type RecentRun = { id: string; at: number; durationMs: number; ok: boolean; error?: string; tokens: number | null; model: string | null; accountId: string | null; sessionId?: string; task?: string };
type GateBlockLog = { at: number; agentId: string; why: 'network' | 'country' | 'ip' | 'deny'; detail: string; kind: 'dispatch' | 'console' };
type Nets = {
  enabled: boolean; trusted: Array<{ id: string; label: string; name?: string; addedAt: number; lastSeenAt: number }>; currentTrusted: boolean | null; egressAware?: boolean;
  /** L-06 禁止出口地区 / L-05 最近拦截 */
  denyCountries?: string[]; recentBlocks?: GateBlockLog[];
};
type UsageResp = { accounts: Array<{ accountId: string; totals: { input: number | null; cachedInput: number | null; output: number | null; equivalentUsd: number | null; runs: number }; daily: Array<{ day: string; output: number; runs: number }> }>; breakdown?: { daily: Array<{ key: string; cached: number; fresh: number; output: number; usd: number | null }> } };

type Api = {
  agentHubProfile?: (agent: string, configDir?: string) => Promise<Profile | { error: string } | null>;
  agentHubSetSetting?: (agent: string, req: { key: string; value: string; configDir?: string } | { restore: true }) => Promise<{ ok: boolean; error?: string; message?: string }>;
  directorAccounts?: (req: { agent: string } & Partial<AccReq>) => Promise<{ ok: boolean; error?: string; gate?: boolean; accounts: Account[]; multi?: boolean; planOptions?: Array<{ id: string; label: string }>; added?: string }>;
  agentHubLiveQuota?: (vendor: string, dir: string, force?: boolean) => Promise<Quota | null>;
  agentHubClaudeQuota?: (dir: string) => Promise<Quota | null>;
  agentHubSessions?: (agent: string, dir: string) => Promise<Session[] | null>;
  agentHubNetProbe?: (agent: string, proxyUrl?: string, configDir?: string) => Promise<Probe | null>;
  agentHubRecentRuns?: (agent: string) => Promise<RecentRun[]>;
  directorNetworks?: (req?: { action: 'trust' | 'remove' | 'enable' | 'rename' | 'deny'; id?: string; enabled?: boolean; name?: string; countries?: string[] }) => Promise<Nets>;
  directorUsage?: (o: Record<string, unknown>) => Promise<UsageResp>;
  surfaceOpenExternal?: (p: string) => Promise<unknown>;
  onDirectorLoginDone?: (cb: (p: { status: string }) => void) => () => void;
  agentHubWatchConfig?: (agent: string, configDir: string) => Promise<unknown>;
  onAgentHubConfigChanged?: (cb: (p: { agent: string; configDir: string }) => void) => () => void;
  agentHubCompliance?: (agent: string, fixId?: string) => Promise<ComplianceFinding[]>;
};
const api = (): Api => ((window as unknown as { neox?: Api }).neox ?? {});
/** N-02 合规体检的一条 (主进程 agentHub/compliance.ts) */
type ComplianceFinding = { id: string; tone: 'bad' | 'warn'; label: { zh: string; en: string }; detail: { zh: string; en: string }; fixable?: boolean };
/** 体检覆盖的几家 (别家没有可查的改道方式, 不出「合规」标签) */
const COMPLIANCE_AGENTS = new Set(['antigravity', 'kimi_code', 'workbuddy', 'claude_code', 'codex']);

type Tab = 'overview' | 'usage' | 'sessions' | 'accounts' | 'config' | 'network' | 'dispatch';
const TABS: Tab[] = ['overview', 'usage', 'sessions', 'accounts', 'config', 'network', 'dispatch'];
const VENDOR: Record<string, string> = { codex: 'codex', claude_code: 'claude', antigravity: 'antigravity' };

const short = (p: string) => p.replace(/[\\/]+$/, '').replace(/^.*[\\/]/, '');
const homeDir = () => ((window as unknown as { neox?: { osInfo?: { homedir?: string } } }).neox?.osInfo?.homedir ?? '');
const tilde = (p: string) => { const h = homeDir(); return h && p.startsWith(h) ? `~${p.slice(h.length)}` : p; };
const ago = (t: number, zh: boolean) => {
  const m = Math.max(0, Math.round((Date.now() - t) / 60_000));
  if (m < 1) return zh ? '刚刚' : 'now';
  if (m < 60) return zh ? `${m} 分钟前` : `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return zh ? `${h} 小时前` : `${h}h ago`;
  const d = Math.round(h / 24);
  return zh ? `${d} 天前` : `${d}d ago`;
};
/* 11-27 几点重置 (不说「几小时后」) */
const untilText = (t: number | null, zh: boolean) => resetAt(t, zh);
const winName = (min: number | null, zh: boolean) => (!min ? (zh ? '额度' : 'Quota') : min === 300 ? (zh ? '5 小时' : '5h') : min === 10080 ? (zh ? '本周' : 'Week') : min >= 40000 && min <= 45000 ? (zh ? '本月' : 'Month') : `${Math.round(min / 60)}h`);

/** 档位显示名: Claude 的 max + default_claude_max_5x → Max 5x; Codex plus → Plus */
function planLabel(a: Pick<Account, 'plan' | 'planTier'> | null | undefined): string | null {
  if (!a?.plan) return null;
  const p = a.plan.replace(/^Claude\s+/i, '').replace(/^ChatGPT\s+/i, '');
  const tier = /_(\d+x)$/i.exec(a.planTier ?? '')?.[1];
  const name = p.charAt(0).toUpperCase() + p.slice(1);
  return tier && !name.includes(tier) ? `${name} ${tier}` : name;
}
/* D-03 显示名: 别名 → 邮箱 → 目录名 */
const accName = (a: Account) => a.label ?? a.email ?? short(a.configDir);
type AccReq = { action: 'add' | 'remove' | 'plan' | 'prefer' | 'label' | 'import' | 'dispatch'; id?: string | null; planId?: string; label?: string; configDir?: string; noLaunch?: boolean };

/** 头像: 邮箱首字母 + 由邮箱定的一个暖色渐变 (不同账号一眼分得开) */
const AV_HUES = [214, 188, 152, 32, 352, 268, 226];
export const Avatar: React.FC<{ name: string; size?: number }> = ({ name, size = 22 }) => {
  let h = 0; for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return (
    <i className="nx-hp-av" style={{ width: size, height: size, fontSize: Math.round(size * 0.42), ['--av-h' as string]: AV_HUES[h % AV_HUES.length] } as React.CSSProperties}>
      {name.slice(0, 1).toUpperCase()}
    </i>
  );
};

/** 账号类型胶囊: 订阅 (星) / API Key (钥匙) / 第三方 (地球 + 域名) */
const SUB_TERMS: Record<string, { zh: string; en: string }> = {
  claude_code: { zh: 'Claude Pro / Max', en: 'Claude Pro / Max' },
  codex: { zh: 'ChatGPT Plus / Pro', en: 'ChatGPT Plus / Pro' },
  antigravity: { zh: 'Google AI 订阅', en: 'Google AI plan' },
};
const SubRiskTip: React.FC<{ agentId: string; zh: boolean }> = ({ agentId, zh }) => {
  const plan = SUB_TERMS[agentId]?.[zh ? 'zh' : 'en'] ?? (zh ? '会员订阅' : 'subscription');
  const lines = zh
    ? [`${plan} 由官方 CLI 自己登录、自己发请求, Mevrel 只负责启动它 —— 属于正常使用。`,
      '容易被风控的是: 短时间大量自动派活、多个账号轮换、出口国家来回变、改道到第三方代理 / 号池。',
      'Mevrel 默认每小时最多派 20 次、每天 200 次 (「调用」里改); 出口变了、改道本机代理会在这里标红。']
    : [`${plan} signs in and sends requests through the official CLI; Mevrel only launches it — normal use.`,
      'Risky: bursts of automated runs, rotating accounts, changing exit countries, routing through third-party proxies / pools.',
      'Mevrel caps subscription runs at 20/hour and 200/day by default (change in Calls).'];
  /* 标签行是 overflow:hidden, 弹层挂到 body 上 (卡片有动画 transform, fixed 也会被困住) */
  const [at, setAt] = React.useState<{ x: number; y: number } | null>(null);
  const show = (e: React.SyntheticEvent<HTMLElement>) => { const r = e.currentTarget.getBoundingClientRect(); setAt({ x: Math.min(r.left, window.innerWidth - 336), y: r.bottom + 6 }); };
  return (
    <span className="nx-hp-risk" tabIndex={0} aria-label={zh ? '订阅账号使用须知' : 'About subscription use'}
      onMouseEnter={show} onFocus={show} onMouseLeave={() => setAt(null)} onBlur={() => setAt(null)}>
      <svg viewBox="0 0 14 14" width="13" height="13" aria-hidden><circle cx="7" cy="7" r="5.6" fill="none" stroke="currentColor" strokeWidth="1.2" /><path d="M7 6.2v3.6M7 4.3v.1" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /></svg>
      {at && createPortal(<span className="nx-hp-risk-pop" role="tooltip" style={{ left: at.x, top: at.y }}>{lines.map((l, i) => <span key={i}>{l}</span>)}</span>, document.body)}
    </span>
  );
};

const AuthChip: React.FC<{ a: Pick<Account, 'authKind' | 'provider' | 'loggedIn' | 'alsoSubscription' | 'authTrouble'>; zh: boolean }> = ({ a, zh }) => {
  if (a.loggedIn === 'no') return <span className="nx-hp-chip is-out">{HubIcon.login}{zh ? '未登录' : 'Signed out'}</span>;
  /* D-10 最近一次用的时候鉴权失败了 (原文放悬停) */
  if (a.authTrouble) return <span className="nx-hp-chip is-out" title={a.authTrouble}>{HubIcon.login}{zh ? '登录失效' : 'Sign-in expired'}</span>;
  if (a.authKind === 'subscription') return <span className="nx-hp-chip is-sub">{HubIcon.star}{zh ? '订阅' : 'Plan'}</span>;
  if (a.authKind === 'apiKey') {
    return (
      <>
        {/* D-05 当前走第三方渠道, 但订阅也登着: 两个都标出来, 「走订阅」能直接切回去 */}
        {/* 11-28 减字: 「订阅已登录」不再单挂一颗, 写进这颗的悬停 (概览「走哪」能直接切回订阅) */}
        <span className="nx-hp-chip is-key" title={[a.provider ?? '', a.alsoSubscription ? (zh ? 'ChatGPT 订阅也登着, 「走哪」切到订阅就用它' : 'ChatGPT plan also signed in') : ''].filter(Boolean).join('\n')}>{a.provider ? HubIcon.globe : HubIcon.key}{a.provider ? (zh ? `走 ${a.provider.split(' · ')[0]}` : `via ${a.provider.split(' · ')[0]}`) : 'API Key'}</span>
      </>
    );
  }
  return <span className="nx-hp-chip">{zh ? '状态未知' : 'Unknown'}</span>;
};

const PlanBadge: React.FC<{ label: string | null }> = ({ label }) => (label ? <span className={`nx-hp-plan${/max|pro|ultra|team|business|enterprise/i.test(label) ? ' is-gold' : ''}`}>{label}</span> : null);

/* 11-28: 页签只留字 (原来每个前面一个小图标, 七个页签一排太花) */

/* ── 账号切换 (头部右边): 当前看的账号; 下拉里每个账号 头像 · 邮箱 · 档位 · 默认星 ── */
/* 11-28 设计稿: 胶囊只写邮箱 @ 前那段; 菜单 = 每个号 (档位 · 默认星 · 勾) + 添加账号 / 在终端里登录 + 管理账号 (去账号页) */
const CARET = <svg viewBox="0 0 12 12" width="10" height="10" aria-hidden><path d="M3 4.5 6 7.5l3-3" /></svg>;
const shortName = (a: Account) => { const n = accName(a); return /@/.test(n) ? n.split('@')[0] : n; };
const AccountSwitch: React.FC<{ accounts: Account[]; cur: Account | null; onPick: (a: Account) => void; onAdd?: () => void; onLogin: () => void; onManage: () => void; zh: boolean }> = ({ accounts, cur, onPick, onAdd, onLogin, onManage, zh }) => {
  const [at, setAt] = React.useState<{ x: number; y: number } | null>(null);
  if (!cur) return null;
  const items: MenuItem[] = [
    ...accounts.map((a): MenuItem => ({
      key: a.id, label: accName(a), hint: [a.preferred ? '★' : null, planLabel(a)].filter(Boolean).join(' ') || undefined,
      icon: <Avatar name={accName(a)} size={16} />, checked: a.id === cur.id, onSelect: () => onPick(a),
    })),
    { key: 's1', sep: true },
    ...(onAdd ? [{ key: 'add', label: zh ? '添加账号' : 'Add account', icon: HubIcon.plus, onSelect: onAdd }] : []),
    { key: 'term', label: zh ? '在终端里登录' : 'Sign in in terminal', icon: HubIcon.term, onSelect: onLogin },
    { key: 's2', sep: true },
    { key: 'manage', label: zh ? '管理账号' : 'Manage accounts', icon: HubIcon.settings, hint: zh ? '账号页' : undefined, onSelect: onManage },
  ];
  return (
    <>
      <button type="button" className={`nx-hp-accbtn${at ? ' is-open' : ''}`} title={`${accName(cur)}\n${tilde(cur.configDir)}`}
        onClick={(e) => { const r = (e.currentTarget as HTMLElement).getBoundingClientRect(); setAt({ x: r.left, y: r.bottom + 6 }); }}>
        <Avatar name={accName(cur)} size={20} />
        <span>{shortName(cur)}</span>
        {CARET}
      </button>
      {at && <ContextMenu at={at} items={items} onClose={() => setAt(null)} />}
    </>
  );
};

const LocalAccountPill: React.FC<{ a: HubAgentStatus; zh: boolean; onManage: () => void }> = ({ a, zh, onManage }) => {
  const [at, setAt] = React.useState<{ x: number; y: number } | null>(null);
  const none = a.account.kind === 'none';
  const name = none ? (zh ? '未登录' : 'Signed out') : (a.account.label.split(' · ')[0] || a.name);
  const openApp = () => void (window as unknown as { neox?: { agentHubOpenApp?: (id: string) => Promise<unknown> } }).neox?.agentHubOpenApp?.(a.id);
  const items: MenuItem[] = [
    ...(a.id === 'zcode' ? [
      { key: 'cn', label: zh ? '智谱账号登录 (国内)' : 'Sign in · BigModel (China)', icon: HubIcon.login, onSelect: () => openAgentConsole({ agent: a.id, action: 'login', region: 'cn' }) },
      { key: 'gl', label: zh ? 'Z.ai 账号登录 (海外)' : 'Sign in · Z.ai (Global)', icon: HubIcon.login, onSelect: () => openAgentConsole({ agent: a.id, action: 'login', region: 'global' }) },
    ] : launchesApp(a) ? [
      { key: 'app', label: zh ? '在桌面客户端里登录' : 'Sign in in the desktop app', icon: HubIcon.app, onSelect: openApp },
    ] : a.login ? [
      { key: 'term', label: zh ? '在终端里登录' : 'Sign in in terminal', icon: HubIcon.term, onSelect: () => openAgentConsole({ agent: a.id, action: 'login' }) },
    ] : []),
    { key: 's1', sep: true },
    { key: 'manage', label: zh ? '管理账号' : 'Manage accounts', icon: HubIcon.settings, hint: zh ? '账号页' : undefined, onSelect: onManage },
  ];
  return (
    <>
      <button type="button" className={`nx-hp-accbtn${at ? ' is-open' : ''}${none ? ' is-warn' : ''}`} title={a.account.label || name}
        onClick={(e) => { const r = (e.currentTarget as HTMLElement).getBoundingClientRect(); setAt({ x: r.left, y: r.bottom + 6 }); }}>
        <Avatar name={name} size={20} />
        <span>{name}</span>
        {CARET}
      </button>
      {at && <ContextMenu at={at} items={items.filter((x, i) => !('sep' in x && i === 0))} onClose={() => setAt(null)} />}
    </>
  );
};

/* 11-28 设计稿: 启动 = 分体按钮。左半 = 新会话 (⌥ 点 = 接着上一次); 右半 ▾ = 新会话 / 接着上一次 / 用别的号启动 / 在桌面版打开 */
const LaunchSplit: React.FC<{ a: HubAgentStatus; accounts: Account[]; cur: Account | null; onOpenApp: (configDir?: string) => void; zh: boolean }> = ({ a, accounts, cur, onOpenApp, zh }) => {
  const [at, setAt] = React.useState<{ x: number; y: number } | null>(null);
  const go = (action: 'new' | 'continue', configDir = cur?.configDir) => openAgentConsole({ agent: a.id, configDir, action });
  const denied = !!a.egressDenied;
  const items: MenuItem[] = [
    { key: 'new', label: zh ? '新会话' : 'New session', icon: HubIcon.console, hint: zh ? '默认' : 'default', disabled: denied, onSelect: () => go('new') },
    { key: 'cont', label: zh ? '接着上一次' : 'Continue last', icon: HubIcon.resume, hint: zh ? '⌥ 点启动' : '⌥ click', disabled: denied, onSelect: () => go('continue') },
    ...accounts.filter((x) => x.id !== cur?.id && x.loggedIn !== 'no').map((x): MenuItem => ({
      key: `as-${x.id}`, label: zh ? `用 ${shortName(x)} 启动` : `Launch as ${shortName(x)}`, icon: HubIcon.user, disabled: denied, onSelect: () => go('new', x.configDir),
    })),
    ...(a.app ? [{ key: 's', sep: true } as MenuItem, { key: 'app', label: zh ? `在 ${a.name} 桌面版打开` : `Open in ${a.name} app`, icon: HubIcon.app, hint: a.id === 'codex' && cur && accounts.length > 1 ? shortName(cur) : undefined, onSelect: () => onOpenApp(cur?.configDir) }] : []),
    /* 12-16 Codex 桌面版也能用别的号开 (各号一个实例, 可同时开) */
    ...(a.app && a.id === 'codex' ? accounts.filter((x) => x.id !== cur?.id && x.loggedIn !== 'no').map((x): MenuItem => ({
      key: `app-${x.id}`, label: zh ? `用 ${shortName(x)} 打开桌面版` : `Open app as ${shortName(x)}`, icon: HubIcon.app, onSelect: () => onOpenApp(x.configDir),
    })) : []),
  ];
  return (
    <span className={`nx-hp-go${denied ? ' is-off' : ''}`}>
      <button type="button" className="nx-hp-go-main" disabled={denied} onClick={(e) => go(e.altKey ? 'continue' : 'new')}
        title={denied ? (zh ? `出口在禁止地区 (${a.egressDenied === '??' ? '测不出国家' : a.egressDenied}), 不会连接 —— 到「网络」里换出口` : 'Exit is in a blocked region') : (zh ? '用这个账号开一个控制台 (⌥ 点 = 接着上一次)' : 'Open a console (⌥ = continue last)')}>
        {HubIcon.console}<span>{zh ? '启动' : 'Launch'}</span>
      </button>
      <button type="button" className={`nx-hp-go-more${at ? ' is-on' : ''}`} aria-label={zh ? '更多启动方式' : 'More launch options'}
        onClick={(e) => { const r = (e.currentTarget.parentElement as HTMLElement).getBoundingClientRect(); setAt({ x: r.right - 228, y: r.bottom + 6 }); }}>
        {CARET}
      </button>
      {at && <ContextMenu at={at} items={items} onClose={() => setAt(null)} />}
    </span>
  );
};

/* ── 配置项一行: 枚举 → 分段 / 下拉; 布尔 → 开关; 数字 / 文字 → 输入框; 右边「默认」= 删掉这一项 ── */
const OPTION_ZH: Record<string, string> = {
  none: '关', minimal: '最低', low: '低', medium: '中', high: '高', xhigh: '超高', ultra: '极限', max: '最大',
  untrusted: '都问', 'on-request': '按需问', 'on-failure': '失败才问', never: '从不问',
  'read-only': '只读', 'workspace-write': '工作区可写', 'danger-full-access': '完全放开',
  default: '默认', acceptEdits: '自动改文件', plan: '先规划', bypassPermissions: '全部放行',
  auto: '自动', concise: '简短', detailed: '详细', fast: '快速档', flex: '弹性档', true: '开', false: '关',
  /* agy 的枚举 */
  AGENT_PERMISSION_PRESET_DEFAULT: '默认', AGENT_PERMISSION_PRESET_REQUEST_REVIEW: '都先问', AGENT_PERMISSION_PRESET_VETTED: '审过的放行',
  AGENT_PERMISSION_PRESET_AUTO: '自动', AGENT_PERMISSION_PRESET_TURBO: '全速',
  CASCADE_COMMANDS_AUTO_EXECUTION_OFF: '都先问', CASCADE_COMMANDS_AUTO_EXECUTION_AUTO: '它自己判断', CASCADE_COMMANDS_AUTO_EXECUTION_PROCEED_IN_SANDBOX: '沙箱里直接跑', CASCADE_COMMANDS_AUTO_EXECUTION_EAGER: '直接跑',
  AGENT_SETTING_POLICY_ASK: '问', AGENT_SETTING_POLICY_ALLOW: '允许', AGENT_SETTING_POLICY_DENY: '不许',
};
/* E-08 每项一句悬停说明 (写明默认值); [中文, English] */
const SETTING_HELP: Record<string, [string, string]> = {
  model: ['这家默认用的模型; 控制台和派活没点名时用它', 'Default model when nothing else is chosen'],
  reasoning_effort: ['想得多深。越高越慢越贵; 默认跟模型走', 'How hard it thinks. Higher = slower, pricier'],
  approval_policy: ['什么时候停下来问你: 都问 / 按需问 / 失败才问 / 从不问。默认按需问', 'When it stops to ask. Default: on-request'],
  sandbox_mode: ['命令能动哪里: 只读 / 工作区可写 / 完全放开。默认工作区可写', 'What commands may touch. Default: workspace-write'],
  model_provider: ['走官方 (ChatGPT 登录) 还是 config.toml 里配的第三方渠道', 'Official sign-in or a provider from config.toml'],
  permission_mode: ['Claude Code 开会话时的权限模式。默认: 改文件前问', 'Permission mode for new sessions'],
  output_style: ['回答风格 (Claude Code 的 output style 名字)', 'Claude Code output style'],
  context_window: ['模型能看多长的上下文 (token)。不设 = 按模型自带; 1M 只对支持的模型生效', 'Context window in tokens; default = model native'],
  auto_compact_limit: ['上下文用到这么多 token 就自动压缩。不设 = Codex 自己定', 'Auto-compact threshold in tokens'],
  reasoning_summary: ['推理过程给你看多少摘要。默认自动', 'How much reasoning summary to show. Default: auto'],
  verbosity: ['回答写多长。默认中', 'Answer length. Default: medium'],
  service_tier: ['快速档更快更贵, 弹性档便宜但可能排队。不设 = 普通', 'Fast = quicker, pricier; flex = cheaper, may queue'],
  hide_reasoning: ['终端里不显示推理过程。默认显示', 'Hide reasoning in the TUI. Default: shown'],
  file_opener: ['回答里的文件链接用什么编辑器打开。默认 VS Code', 'Editor for file links. Default: VS Code'],
  always_thinking: ['每次都开扩展思考。默认关', 'Extended thinking on every turn. Default: off'],
  co_authored_by: ['提交信息里加「Co-Authored-By: Claude」。默认开', 'Add Co-Authored-By to commits. Default: on'],
  cleanup_days: ['本机会话记录保留几天。默认 30', 'Days to keep local transcripts. Default: 30'],
  max_thinking_tokens: ['思考最多用多少 token (环境变量 MAX_THINKING_TOKENS)', 'Thinking budget (MAX_THINKING_TOKENS)'],
  max_output_tokens: ['一次回答最多多少 token (CLAUDE_CODE_MAX_OUTPUT_TOKENS)', 'Max output tokens per reply'],
  base_url: ['换成别的兼容接口 (ANTHROPIC_BASE_URL); 不设 = 官方', 'Custom API endpoint; default = official'],
  codex_profile: ['config.toml 顶层的 profile: 用哪个 [profiles.x] 盖默认设置; 不用 = 只看顶层', 'Which [profiles.x] overrides the top-level config'],
  agy_permission: ['agy 的权限档: 都先问 → 审过的放行 → 自动 → 全速, 越往后越放手', 'Antigravity permission preset'],
  agy_terminal_policy: ['终端命令要不要先问你; 沙箱里直接跑 = 只在受限环境里自动执行', 'Whether terminal commands need review'],
  agy_outside_files: ['动工作区外面的文件时: 问 / 允许 / 不许', 'Access to files outside the workspace'],
  agy_sandbox: ['终端命令放进沙箱跑 (限制网络和写盘)。默认关', 'Run terminal commands in a sandbox. Default: off'],
  agy_verbose: ['对话里显示每一步的细节。默认关', 'Show detailed steps in the conversation'],
};

const SettingRow: React.FC<{ s: Setting; zh: boolean; models?: Array<{ value: string; label: string; hint?: string; group?: string }>; allowedEfforts?: string[] | null; providers?: Array<{ name: string; detail?: string }>; profiles?: Array<{ name: string; detail?: string }>; onSet: (key: string, value: string) => void }> = ({ s, zh, models, allowedEfforts, providers, profiles, onSet }) => {
  /* 认不出的全大写枚举 (新版本的新值): 取最后一两段小写显示, 不把一长串撑出卡片 */
  const humanEnum = (o: string) => (/^[A-Z0-9_]{12,}$/.test(o) ? o.split('_').slice(-2).join(' ').toLowerCase() : o);
  const label = (o: string) => (zh ? OPTION_ZH[o] ?? humanEnum(o) : humanEnum(o));
  let control: React.ReactNode;
  if (s.kind === 'bool') control = <Switch on={s.value === 'true'} onChange={(v) => onSet(s.key, v ? 'true' : 'false')} label={s.label} />;
  else if (s.key === 'reasoning_effort' && allowedEfforts) {
    /* E-10 只给当前模型支持的档 (配置里写的值不在里面也照实显示) */
    const opts = s.value && !allowedEfforts.includes(s.value) ? [...allowedEfforts, s.value] : allowedEfforts;
    control = <Seg value={s.value ?? ''} options={opts.map((o) => [o, label(o)] as [string, string])} onChange={(v) => onSet(s.key, v)} />;
  } else if (s.key === 'model') {
    const list = models ?? [];
    /* [1m] 后缀归右边的 1M 开关管: 下拉里只认模型本身, 换模型时保留 1M */
    const v = s.value ?? '';
    const base = v.replace(/\[1m\]$/i, '');
    const has1m = /\[1m\]$/i.test(v);
    /* 有家族分组 (Claude 具体版本) 时是人话名字「Opus 5.5」, 不用等宽字 */
    const named = list.some((m) => m.group);
    const picker = <Picker mono={!named} isZh={zh} custom value={base} placeholder={zh ? '默认' : 'Default'}
      options={[...(base ? [] : [{ value: '', label: zh ? '默认' : 'Default' }]), ...(base && !list.some((m) => m.value === base) ? [{ value: base, label: base }] : []), ...list]}
      onChange={(nv) => nv && onSet('model', has1m && /^(opus|sonnet|claude-(opus|sonnet))/i.test(nv) ? `${nv}[1m]` : nv)} />;
    /* E-13 Claude 的 1M 上下文 = 模型名后面带 [1m] (opus / sonnet 才有) */
    const claudeish = /^(opus|sonnet|claude-(opus|sonnet))/i.test(v);
    control = claudeish ? (
      <span className="nx-hp-presets">
        {picker}
        <label className="nx-hp-1m" title={zh ? '1M 上下文 (模型名后加 [1m])' : '1M context ([1m] suffix)'}>
          <Switch on={/\[1m\]$/i.test(v)} onChange={(on) => onSet('model', on ? `${v.replace(/\[1m\]$/i, '')}[1m]` : v.replace(/\[1m\]$/i, ''))} label="1M" />
          <span>1M</span>
        </label>
      </span>
    ) : picker;
  } else if (s.key === 'codex_profile') {
    /* E-02 用哪个 [profiles.x] (列在本机清单里, 带各自的模型) */
    control = <Picker mono isZh={zh} value={s.value ?? ''} placeholder={zh ? '不用配置档' : 'None'}
      options={[{ value: '', label: zh ? '不用配置档' : 'None' }, ...(profiles ?? []).map((p) => ({ value: p.name, label: p.name, hint: p.detail }))]}
      onChange={(v) => onSet('codex_profile', v)} />;
  } else if (s.key === 'model_provider') {
    control = <Picker isZh={zh} value={s.value ?? 'openai'} options={[{ value: 'openai', label: zh ? '官方 (ChatGPT 登录)' : 'Official (ChatGPT)' }, ...(providers ?? []).filter((p) => p.name !== 'openai').map((p) => ({ value: p.name, label: p.name, hint: p.detail }))]} onChange={(v) => onSet('model_provider', v)} />;
  } else if (s.options && s.options.length <= 5) {
    /* 配置里写的值不在已知选项里 (新版本的新档位): 也要显示出来, 不然看着像「没设」 */
    const opts = s.value && !s.options.includes(s.value) ? [...s.options, s.value] : s.options;
    control = <Seg value={s.value ?? ''} options={opts.map((o) => [o, label(o)] as [string, string])} onChange={(v) => onSet(s.key, v)} />;
  } else if (s.options) {
    control = <Picker isZh={zh} value={s.value ?? ''} placeholder={zh ? '默认' : 'Default'} options={s.options.map((o) => ({ value: o, label: label(o), hint: zh && OPTION_ZH[o] ? o : undefined }))} onChange={(v) => onSet(s.key, v)} />;
  } else if (s.key === 'context_window' || s.key === 'auto_compact_limit') {
    /* E-13 常用档一键选, 也能自己填 */
    const presets = s.key === 'context_window' ? [['272000', '272K'], ['400000', '400K'], ['1000000', '1M']] : [['200000', '200K'], ['400000', '400K'], ['800000', '800K']];
    control = (
      <span className="nx-hp-presets">
        <Seg value={s.value ?? ''} options={presets as Array<[string, string]>} onChange={(v) => onSet(s.key, v)} />
        <TextField mono value={s.value && !presets.some(([v]) => v === s.value) ? s.value : ''} inputMode="numeric" placeholder={zh ? '自定义' : 'Custom'} onCommit={(v) => v && onSet(s.key, v)} />
      </span>
    );
  } else {
    control = <TextField mono value={s.value ?? ''} inputMode={s.kind === 'int' ? 'numeric' : 'text'} placeholder={zh ? '默认' : 'Default'} onCommit={(v) => onSet(s.key, v)} />;
  }
  const help = SETTING_HELP[s.key];
  return (
    <div className={`nx-hp-set${s.value == null ? ' is-default' : ''}`}>
      {/* 11-28 减字: 配置文件里的键名 (reasoning_effort 这种) 不再占第二行, 收进 ⓘ 的悬停 */}
      <span className="nx-hp-set-lb">
        {/* 11-28 设计稿: 不挂 ⓘ, 说明 + 键名放名字的悬停; 改过 (能恢复默认) 的名字后一个小点 */}
        <span className="nx-hp-set-name" title={`${help ? `${zh ? help[0] : help[1]}\n` : ''}${s.key}`}>{s.label}
          {(s.advanced || s.unsettable) && s.value != null && <i className="nx-hp-chg" aria-label={zh ? '改过' : 'Changed'} />}
        </span>
      </span>
      <span className="nx-hp-set-ctl">{control}</span>
      {(s.advanced || s.unsettable) && s.value != null
        ? <button type="button" className="nx-hp-reset" title={zh ? '恢复默认 (从配置文件里删掉这一项)' : 'Reset to default'} onClick={() => onSet(s.key, '')}>{HubIcon.resume}</button>
        : <span className="nx-hp-reset is-empty" />}
    </div>
  );
};

/** 7 天迷你柱 (概览用): H-01 悬停看那天的数, 点柱子进用量页那一天; 点卡片别处 = 进用量页 */
export const HubAgentPage: React.FC<{
  a: HubAgentStatus & { procs?: number }; work: ExternalWork[]; isZh: boolean; initialTab?: string;
  onBack: () => void; onChange: (patch: HubSettings) => void; onAction: (a: HubAgentStatus, kind: 'install' | 'login') => void; onReload: () => void;
}> = ({ a, work, isZh: zh, initialTab, onBack, onChange, onAction, onReload }) => {
  const vendor = VENDOR[a.id];
  const [tab, setTab] = usePersistedState<Tab>(`hub:page-tab:${a.id}`, 'overview', oneOf<Tab>(...TABS));
  React.useEffect(() => { if (initialTab && (TABS as string[]).includes(initialTab)) setTab(initialTab as Tab); else if (initialTab === 'model') setTab('config'); }, [initialTab, setTab]);
  const [accounts, setAccounts] = React.useState<Account[]>([]);
  const [planOptions, setPlanOptions] = React.useState<Array<{ id: string; label: string }>>([]);
  const [multi, setMulti] = React.useState(false);
  const [viewDir, setViewDir] = usePersistedState<string | null>(`hub:page-acc:${a.id}`, null, (v): v is string | null => v === null || typeof v === 'string');
  const [profile, setProfile] = React.useState<Profile | null>(null);
  const [quota, setQuota] = React.useState<Quota | null>(null);
  /* H-01 概览点柱子 → 用量页下钻到那天 (n 让同一天再点也生效) */
  const [jumpDay, setJumpDay] = React.useState<{ day: string; n: number } | null>(null);
  /* 离开用量页就清掉: 以后正常点「用量」不会又跳回那天 */
  React.useEffect(() => { if (tab !== 'usage') setJumpDay(null); }, [tab]);
  const [toast, setToast] = React.useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = React.useState(false);
  /* 11-28 打开着的账号详情 (账号 id) */
  const [acctOpen, setAcctOpen] = React.useState<string | null>(null);

  const cur = accounts.find((x) => x.configDir === viewDir) ?? accounts.find((x) => x.preferred) ?? accounts[0] ?? null;
  /* 12-16 桌面版跟着当前看的账号开 (Codex 非默认账号 = 带它的 CODEX_HOME 另起一个实例) */
  const openApp = (configDir = cur?.configDir) => { void (window as unknown as { neox?: { agentHubOpenApp?: (id: string, configDir?: string) => Promise<{ ok: boolean }> } }).neox?.agentHubOpenApp?.(a.id, configDir); };
  const say = (ok: boolean, text: string) => { setToast({ ok, text }); window.setTimeout(() => setToast((t) => (t?.text === text ? null : t)), 3200); };

  const loadAccounts = React.useCallback(async (req?: AccReq) => {
    /* 11-27 没有 Director 账号的家 (WorkBuddy / ZCode / DSH): 只有本机一份 —— 给一个「本机」账号, 用量按家筛 (agent:<id>) */
    if (!VENDOR[a.id]) {
      setAccounts([{ id: `agent:${a.id}`, configDir: '', isDefault: true, preferred: true, label: a.account.label, loggedIn: a.account.kind === 'none' ? 'no' : 'yes', authKind: a.account.kind, plan: null }]);
      setMulti(false);
      return undefined;
    }
    const r = await api().directorAccounts?.({ agent: a.id, ...(req ?? {}) });
    if (!r) return undefined;
    setAccounts(r.accounts); setPlanOptions(r.planOptions ?? []); setMulti(!!r.multi);
    if (!r.ok && r.error) say(false, r.error);
    return r;
  }, [a.id, a.account.label, a.account.kind]);
  /* D-01 新建账号: 开新目录 → 在 Neox 的控制台里登录 → 这里一张「等你登录」的卡, 登好自己变成正常账号卡 */
  const [pending, setPending] = React.useState<{ dir: string; since: number } | null>(null);
  /* 12-16 Codex 登录 = 网页授权弹层 (选浏览器, 默认隐私窗口); 别家照旧在控制台里跑登录命令 */
  const [loginFor, setLoginFor] = React.useState<{ configDir: string; name: string } | null>(null);
  const signIn = (x: { configDir: string; name: string }) => {
    if (vendor === 'codex') setLoginFor(x);
    else openAgentConsole({ agent: a.id, configDir: x.configDir, action: 'login' });
  };
  const addNew = async () => {
    const r = await loadAccounts({ action: 'add', noLaunch: true });
    if (!r?.ok || !r.added) return;
    setPending({ dir: r.added, since: Date.now() });
    signIn({ configDir: r.added, name: tilde(r.added) });
  };
  React.useEffect(() => {
    if (!pending) return;
    const t = window.setInterval(async () => {
      const r = await api().directorAccounts?.({ agent: a.id });
      const acc = r?.accounts.find((x) => x.configDir === pending.dir);
      if (acc && acc.loggedIn === 'yes') {
        window.clearInterval(t); setPending(null); if (r) setAccounts(r.accounts);
        say(true, zh ? `${accName(acc)} 登录好了` : `${accName(acc)} signed in`); onReload();
      } else if (Date.now() - pending.since > 10 * 60_000) { window.clearInterval(t); setPending(null); }
    }, 3000);
    return () => window.clearInterval(t);
  }, [pending, a.id]); // eslint-disable-line react-hooks/exhaustive-deps
  React.useEffect(() => { void loadAccounts(); }, [loadAccounts]);
  React.useEffect(() => api().onDirectorLoginDone?.(() => { void loadAccounts(); onReload(); }), [loadAccounts, onReload]);

  const loadProfile = React.useCallback(async () => {
    if (!cur) return;
    const p = await api().agentHubProfile?.(a.id, cur.configDir);
    if (p && !('error' in p)) setProfile(p);
  }, [a.id, cur?.configDir]); // eslint-disable-line react-hooks/exhaustive-deps
  React.useEffect(() => { setProfile(null); void loadProfile(); }, [loadProfile]);
  /* A-09 用户手改了配置文件 → 自动重读 (主进程 fs.watch, 防抖); A-10 登录完成 → 档案也重读 */
  React.useEffect(() => {
    if (!cur) return;
    void api().agentHubWatchConfig?.(a.id, cur.configDir);
    const off = api().onAgentHubConfigChanged?.((p) => { if (p.agent === a.id) { void loadProfile(); void loadAccounts(); } });
    const offLogin = api().onDirectorLoginDone?.(() => { void loadProfile(); });
    return () => { off?.(); offLogin?.(); void api().agentHubWatchConfig?.(a.id, ''); };
  }, [a.id, cur?.configDir, loadProfile, loadAccounts]); // eslint-disable-line react-hooks/exhaustive-deps

  /* 概览上的额度 (Codex 问 app-server; 反重力拿档位) + 近 7 天用量 */
  React.useEffect(() => {
    if (!cur) return;
    let live = true;
    setQuota(null);
    /* H-04 Claude: 本机会话记录估 (纯只读，已关闭 Codex / Antigravity 实时 CLI 查额度) */
    if (vendor === 'claude') {
      let tries = 0; let timer = 0;
      const ask = () => void api().agentHubClaudeQuota?.(cur.configDir).then((q) => {
        if (!live) return;
        setQuota(q);
        const truncated = !!(q as { local?: { truncated?: boolean } | null } | null)?.local?.truncated;
        if (truncated && ++tries < 15) timer = window.setTimeout(ask, 4000);
      });
      ask();
      return () => { live = false; window.clearTimeout(timer); };
    }
    return () => { live = false; };
  }, [cur?.id, vendor]); // eslint-disable-line react-hooks/exhaustive-deps
  /* H-02 额度卡上的「刷新」: 跳过 2 分钟缓存现问一次 */
  const [quotaBusy, setQuotaBusy] = React.useState(false);
  const refreshQuota = React.useCallback(async () => {
    if (!cur || vendor !== 'claude' || quotaBusy) return;
    setQuotaBusy(true);
    try {
      const q = await api().agentHubClaudeQuota?.(cur.configDir);
      if (q) setQuota(q);
    } finally { setQuotaBusy(false); }
  }, [cur, vendor, quotaBusy]);

  const setSetting = async (key: string, value: string) => {
    if (!cur) return;
    const r = await api().agentHubSetSetting?.(a.id, { key, value, configDir: cur.configDir });
    if (r?.ok) { say(true, r.message ?? (zh ? '已保存' : 'Saved')); void loadProfile(); onReload(); }
    else say(false, r?.error ?? (zh ? '没改成' : 'Not saved'));
  };

  const running = Math.max(a.procs ?? 0, work.length, profile?.sessions.filter((s) => s.running).length ?? 0);
  const setting = (k: string) => profile?.settings.find((s) => s.key === k);
  const list = (id: string) => profile?.lists.find((l) => l.id === id)?.items ?? [];
  const tabLabel: Record<Tab, string> = zh
    ? { overview: '概览', usage: '用量', sessions: '会话', accounts: '账号', config: '配置', network: '网络', dispatch: '调用' }
    : { overview: 'Overview', usage: 'Usage', sessions: 'Sessions', accounts: 'Accounts', config: 'Config', network: 'Network', dispatch: 'Dispatch' };
  const visibleTabs = TABS;
  const runAcc = async (req: AccReq) => {
    setBusy(true);
    try {
      await loadAccounts(req);
      /* D-08 默认账号换了: 列表副标题 / 头部账号 / 控制台默认马上跟着变 */
      if (req.action === 'prefer') { say(true, zh ? '已设为默认账号, Mevrel 启动和派活都用它' : 'Set as default'); setViewDir(null); onReload(); }
      if (req.action === 'label' || req.action === 'remove') onReload();
    } finally { setBusy(false); }
  };

  /* 11-28 账号详情: 账号页点一行进来, 盖住页头和页签 (返回 = 回账号页) */
  const openAcc = acctOpen ? accounts.find((x) => x.id === acctOpen) ?? null : null;
  const loginSheet = loginFor && (
    <BrowserLoginSheet agent={a.id} configDir={loginFor.configDir} name={loginFor.name} zh={zh}
      onClose={() => setLoginFor(null)}
      onDone={() => { say(true, zh ? '登录好了' : 'Signed in'); void loadAccounts(); onReload(); }} />
  );
  if (openAcc && vendor) {
    return (<>
      <AcctDetail a={a} x={openAcc} zh={zh} busy={busy} onBack={() => setAcctOpen(null)} onRun={runAcc}
        onSignIn={() => signIn({ configDir: openAcc.configDir, name: accName(openAcc) })} onRefresh={() => void loadAccounts()}
        onUsage={() => { setViewDir(openAcc.configDir); setAcctOpen(null); setTab('usage'); }} />
      {loginSheet}
    </>);
  }

  return (
    <div className="nx-hub nx-hp nx-page-in">
      {loginSheet}
      {/* ── 头 ── */}
      <div className="nx-hp-hd">
        <button type="button" className="nx-hub-ic" onClick={onBack} aria-label={zh ? '返回' : 'Back'} title={zh ? '返回' : 'Back'}>
          <svg width="14" height="14" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><path d="M7.5 2.5 4 6l3.5 3.5" /></svg>
        </button>
        {/* 11-28 设计稿: logo 方片 · 名字 · 版本 (等宽灰); CLI / 桌面两颗小标签去掉 (桌面版收进启动 ▾) */}
        <HubLogoTile id={a.id} size={28} />
        <div className="nx-hp-title">
          <b>{a.name}</b>
          {a.version && <small>{a.version}</small>}
          {running > 0 && <RunTag n={running} zh={zh} compact stalled={work.some((w) => w.status === 'stalled')} />}
        </div>
        <span className="nx-hub-sp" />
        {vendor && <AccountSwitch accounts={accounts} cur={cur} zh={zh} onPick={(x) => setViewDir(x.configDir)}
          onAdd={multi ? () => void addNew() : undefined} onLogin={() => openAgentConsole({ agent: a.id, configDir: cur?.configDir, action: 'login' })} onManage={() => setTab('accounts')} />}
        {!vendor && <LocalAccountPill a={a} zh={zh} onManage={() => setTab('accounts')} />}
        {/* L-12 出口在禁止地区: 不给启动, 悬停说原因 */}
        {/* M-02 只有桌面客户端 (没命令行): 启动 = 打开客户端; 有命令行: 启动 = Mevrel 里的控制台 (分体: ▾ 里接着上一次 / 换号 / 桌面版) */}
        {launchesApp(a) ? (
          <span className="nx-hp-go">
            <button type="button" className="nx-hp-go-main" onClick={() => openApp()} title={zh ? '打开桌面客户端' : 'Open the desktop app'}>
              {HubIcon.app}<span>{zh ? '打开客户端' : 'Open app'}</span>
            </button>
          </span>
        ) : (
          <LaunchSplit a={a} accounts={accounts} cur={cur} onOpenApp={openApp} zh={zh} />
        )}
      </div>

      <div className="nx-hp-tabs" role="tablist">
        {visibleTabs.map((k) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'is-on' : ''} onClick={() => setTab(k)} title={tabLabel[k]} aria-label={tabLabel[k]}>
            <span>{tabLabel[k]}</span>
          </button>
        ))}
      </div>

      {toast && <div key={toast.text} className={`nx-hp-toast${toast.ok ? '' : ' is-bad'}`} role="status">{toast.ok ? HubIcon.check : null}{toast.text}</div>}

      <div className="nx-hp-body" key={tab}>
        {tab === 'overview' && (
          <Overview a={a} zh={zh} cur={cur} profile={profile} quota={quota} work={work} running={running} capsule={!!vendor} local={!vendor} onPause={() => onChange({ enabled: false })}
            setting={setting} providers={list('providers')} onSet={setSetting} onTab={setTab}
            onRefreshQuota={vendor === 'claude' ? () => void refreshQuota() : undefined} quotaBusy={quotaBusy} />
        )}
        {tab === 'usage' && cur && (
          <div className="nx-hp-usage">
            {accounts.length > 1 && (
              <div className="nx-hp-accfilter">
                {accounts.map((x) => (
                  <button key={x.id} type="button" className={x.id === cur.id ? 'is-on' : ''} onClick={() => setViewDir(x.configDir)}>
                    <Avatar name={accName(x)} size={16} />{accName(x)}{x.preferred && <em className="nx-hp-star">{HubIcon.star}</em>}
                  </button>
                ))}
              </div>
            )}
            <DirectorUsageAgentPage key={cur.id} embedded vendor={vendor ?? a.id}accountIds={[cur.id]} name={accName(cur)} source="local" zh={zh} jumpDay={jumpDay} />
          </div>
        )}
        {tab === 'sessions' && <Sessions a={a} zh={zh} cur={cur} sessions={profile?.sessions ?? null} />}
        {tab === 'accounts' && !vendor && <HubAuthModes agentId={a.id} hasApp={!!a.app} zh={zh} onTab={(t) => setTab(t)} />}
        {tab === 'accounts' && vendor && (
          <Accounts a={a} zh={zh} accounts={accounts} cur={cur} multi={multi} planOptions={planOptions} busy={busy}
            pending={pending?.dir ?? null} onAddNew={() => void addNew()} onRefresh={() => { void loadAccounts(); onReload(); }}
            onCancelPending={() => { const acc = accounts.find((x) => x.configDir === pending?.dir); setPending(null); if (acc) void loadAccounts({ action: 'remove', id: acc.id }); }}
            onView={(x) => setAcctOpen(x.id)}
            onSignIn={(x) => signIn({ configDir: x.configDir, name: accName(x) })}
            onRun={runAcc}
            onLogin={() => onAction(a, 'login')}
            onDispatchAccount={(id) => void loadAccounts({ action: 'dispatch', id })} onTab={setTab} />
        )}
        {tab === 'config' && <Config a={a} zh={zh} profile={profile} onSet={setSetting} onRestored={() => { void loadProfile(); onReload(); }} />}
        {tab === 'network' && <Network a={a} zh={zh} onChange={onChange} />}
        {tab === 'dispatch' && <Dispatch a={a} zh={zh} onChange={onChange} models={a.models ?? []}
          accounts={multi ? accounts : []} onDispatchAccount={(id) => void loadAccounts({ action: 'dispatch', id })} />}
      </div>
    </div>
  );
};

/* ══ 概览 ══════════════════════════════════════════════════════════════ */
const Overview: React.FC<{
  a: HubAgentStatus; zh: boolean; cur: Account | null; profile: Profile | null; quota: Quota | null; work: ExternalWork[]; running: number;
  setting: (k: string) => Setting | undefined; providers: Array<{ name: string; detail?: string }>; onSet: (k: string, v: string) => void; onTab: (t: Tab) => void;
  /** H-02 额度现问一次 (Codex / 反重力才有) */
  onRefreshQuota?: () => void; quotaBusy?: boolean;
  /** 页头有账号胶囊 (身份 / 登录都在那): 概览不再放身份卡 */
  capsule?: boolean;
  /** 只有本机一份的几家 (没有多账号): 页头是 LocalAccountPill, 概览同样不放身份卡 */
  local?: boolean;
  /** 余额用完时「先不派活」 */
  onPause: () => void;
}> = ({ a, zh, cur, profile, quota, work, running, setting, providers, onSet, onTab, onRefreshQuota, quotaBusy, capsule, local, onPause }) => {
  const named = useClaudeModels(a.id === 'claude_code');
  /* 「x 分钟前」跟着时间走: 半分钟重画一次 */
  const [, tick] = React.useReducer((n: number) => n + 1, 0);
  React.useEffect(() => { if (!quota?.at) return undefined; const t = window.setInterval(tick, 30_000); return () => window.clearInterval(t); }, [quota?.at]);
  const id = profile?.identity;
  const email = cur?.email ?? id?.email ?? null;
  const plan = (cur?.authKind === 'apiKey' ? null : planLabel(cur)) ?? (quota?.rateLimits?.planType ? planLabel({ plan: quota.rateLimits.planType, planTier: null }) : null) ?? (quota?.tier ? (/free/i.test(quota.tier.id) ? (zh ? '免费档' : 'Free') : quota.tier.name.replace(/^Antigravity\s*/i, '')) : null);
  const model = setting('model');
  const effort = setting('reasoning_effort');
  const provider = setting('model_provider');
  const perm = setting('permission_mode');
  const rosterRow = useQuotaRow(a.id);
  const allRows = useQuotaRows();
  const rosterQ = rosterRow ? rosterQuota(rosterRow, zh).quota : null;
  const wins = [quota?.rateLimits?.primary, quota?.rateLimits?.secondary].filter(Boolean) as Array<NonNullable<Win>>;
  const recent = (profile?.sessions ?? []).slice(0, 4);
  const isSub = provider ? (provider.value ?? 'openai') === 'openai' : cur?.authKind === 'subscription';
  /* 11-28 设计稿: 有按天以上的窗口 (周 / 月) 就画燃尽图; 5 小时放卡底一行 */
  const est = quota?.rateLimits?.source === 'claude-local-estimate';
  const longWin = wins.find((w) => (w.windowMinutes ?? 0) >= 1440 && w.resetsAt && w.resetsAt > Date.now());
  const rosterLong = !longWin ? rosterRow?.windows.find((w) => (windowLength(w) ?? 0) >= 1440 && w.resetsAt && w.resetsAt > Date.now()) : undefined;
  const pace = longWin ? { usedPercent: longWin.usedPercent, resetsAt: longWin.resetsAt!, minutes: longWin.windowMinutes!, estimated: est }
    : rosterLong ? { usedPercent: rosterLong.usedPercent, resetsAt: rosterLong.resetsAt!, minutes: windowLength(rosterLong)!, estimated: rosterLong.estimated }
    : null;
  const fiveW = longWin ? wins.find((w) => w.windowMinutes === 300) : rosterRow?.windows.find((w) => windowLength(w) === 300);
  const [probe] = usePersistedState<Probe | null>(`hub:probe:${a.id}`, null, (v): v is Probe | null => v === null || (!!v && typeof v === 'object' && Array.isArray((v as Probe).hops)));
  const okMs = (probe?.hops ?? []).filter((h) => h.ok && h.ms != null).map((h) => h.ms!).sort((x, y) => x - y);
  const netMs = okMs.length ? okMs[Math.floor(okMs.length / 2)] : null;
  const proxyMode = a.settings.proxyMode ?? 'system';
  /* 签到 (WorkBuddy 客户端日志里读的): 登录方式里那份 */
  const [checkin, setCheckin] = React.useState<{ checkedIn: boolean; credit: number; streak: number } | null>(null);
  React.useEffect(() => {
    if (!rosterRow?.credits) return;
    let live = true;
    void (window as unknown as { neox?: { agentHubAuthModes?: (id: string) => Promise<Array<{ checkin?: { checkedIn: boolean; credit: number; streak: number } }>> } }).neox
      ?.agentHubAuthModes?.(a.id).then((ms) => { const c = ms?.find((m) => m.checkin)?.checkin; if (live && c) setCheckin({ checkedIn: c.checkedIn, credit: c.credit, streak: c.streak }); });
    return () => { live = false; };
  }, [a.id, !!rosterRow?.credits]); // eslint-disable-line react-hooks/exhaustive-deps
  const counts: Array<{ name: string; used: number; total: number; unit?: string; resetsAt: number | null; rolling?: boolean }> = (rosterRow?.windows ?? []).some((w) => w.count)
    ? (rosterRow?.windows ?? []).filter((w) => w.count).map((w) => ({ name: w.label, used: w.count!.used, total: w.count!.total, unit: w.count!.unit, resetsAt: w.resetsAt, rolling: windowLength(w) === 300 }))
    : (profile?.meters ?? []).filter((m) => m.total > 0).map((m) => ({ name: m.name, used: m.used, total: m.total, unit: m.unit, resetsAt: m.resetAt ?? null }));
  /* 只有本机一份的几家, 总览里只读本机用量记录，绝不主动联网探测第三方账号余额（防风控） */
  const noQuota = !!local && !pace && !!rosterRow && !rosterRow.pending && !rosterRow.credits && !rosterRow.balance && !counts.length && !rosterQ
    && !wins.length && !quota?.buckets?.length && !quota?.local;
  const [unl] = React.useState<{ expiresAt?: number } | null>(null);
  const [localUse, setLocalUse] = React.useState<{ usd: number | null; tokens: number; runs: number } | null>(null);
  React.useEffect(() => {
    if (!noQuota) return;
    let live = true;
    const nx = (window as unknown as { neox?: {
      directorUsage?: (o: Record<string, unknown>) => Promise<{ breakdown?: { byModel: Array<{ cached: number; fresh: number; output: number; usd: number | null; runs: number }> } }>;
    } }).neox;
    void nx?.directorUsage?.({ days: 30, source: 'local', filter: { accounts: [`agent:${a.id}`] }, breakdown: true, page: 0, pageSize: 1 }).then((d) => {
      const ms = d?.breakdown?.byModel ?? [];
      if (live) setLocalUse({ usd: ms.some((x) => x.usd != null) ? ms.reduce((s, x) => s + (x.usd ?? 0), 0) : null, tokens: ms.reduce((s, x) => s + x.cached + x.fresh + x.output, 0), runs: ms.reduce((s, x) => s + x.runs, 0) });
    }).catch(() => {});
    return () => { live = false; };
  }, [a.id, noQuota]);
  return (
    <div className="nx-hp-ov">
      {pace && (
        <PaceCard win={pace} history={rosterRow?.history} five={fiveW ? { usedPercent: fiveW.usedPercent, resetsAt: fiveW.resetsAt } : null} zh={zh}
          extra={onRefreshQuota && (
            <button type="button" className={`nx-hub-iconbtn nx-hp-q-ref${quotaBusy ? ' is-busy' : ''}`} disabled={quotaBusy} onClick={onRefreshQuota}
              title={[zh ? '现在问一次' : 'Refresh now', quota?.at ? ago(quota.at, zh) : ''].filter(Boolean).join(' · ')} aria-label={zh ? '刷新额度' : 'Refresh quota'}>{HubIcon.resume}</button>
          )} />
      )}
      {/* 11-28 晚: 身份卡撤掉 —— 每家页头都有账号胶囊 (多账号的 AccountSwitch / 本机一份的 LocalAccountPill), 账号的事去账号页 */}
      {local && a.account.kind === 'none' && (
        <div className="nx-hp-warnline">
          <span className="nx-hp-chip is-warn">{zh ? '未登录' : 'Signed out'}</span>
          <span className="nx-hub-sp" />
          <button type="button" className="nx-hb-btn2" onClick={() => onTab('accounts')}>{zh ? '去登录' : 'Sign in'}</button>
        </div>
      )}

      {/* 11-27 DSH 没有可改的设置项: 概览放它的配置一览 */}
      {a.id === 'deepseek_harness' && <DshConfigCard a={a} isZh={zh} className="nx-hp-card" />}
      {/* 胶囊模式下身份卡没了: 没登录 / 登录失效 在这里给一行 + 登录 */}
      {capsule && cur && (cur.loggedIn === 'no' || cur.authTrouble) && (
        <div className="nx-hp-warnline">
          <AuthChip a={cur} zh={zh} />
          <span className="nx-hub-sp" />
          <button type="button" className="nx-hb-btn2" onClick={() => openAgentConsole({ agent: a.id, configDir: cur.configDir, action: 'login' })}>{zh ? '登录' : 'Sign in'}</button>
        </div>
      )}
      {/* 常用几项 (稿: 左列名字, 右边控件, 发丝线分行; 最后一行网络, 点了去网络页) */}
      {((a.id === 'codex' && provider) || model || effort || perm || capsule) && <section className="nx-hp-kv">
        {a.id === 'codex' && provider && (
          <div className="nx-hp-q">
            <span>{zh ? '走哪' : 'Route'}</span>
            <Seg value={isSub ? 'sub' : 'api'} options={[['sub', zh ? '订阅' : 'Plan'], ['api', 'API']]}
              onChange={(v) => { if (v === 'sub') onSet('model_provider', 'openai'); else { const p = providers.find((x) => x.name !== 'openai'); if (p) onSet('model_provider', p.name); } }} />
            {!isSub && <Picker isZh={zh} value={provider.value ?? ''} options={providers.filter((p) => p.name !== 'openai').map((p) => ({ value: p.name, label: p.name, hint: p.detail }))} onChange={(v) => onSet('model_provider', v)} />}
          </div>
        )}
        {model && (
          <div className="nx-hp-q">
            <span>{zh ? '模型' : 'Model'}</span>
            {(() => {
              /* 概览的快捷模型: 跟配置页同一份清单; [1m] 后缀保留 (开关在配置页) */
              const cur = model.value ?? '';
              const base = cur.replace(/\[1m\]$/i, '');
              const o = modelCaps(profile, a.models ?? [], named, zh).options;
              return (
                <Picker mono={!named.length} isZh={zh} custom value={base} placeholder={zh ? '默认' : 'Default'}
                  options={base && !o.some((x) => x.value === base) ? [{ value: base, label: base }, ...o] : o}
                  onChange={(v) => v && onSet('model', /\[1m\]$/i.test(cur) && /^(opus|sonnet|claude-(opus|sonnet))/i.test(v) ? `${v}[1m]` : v)} />
              );
            })()}
          </div>
        )}
        {effort && (() => {
          /* E-10 只给当前模型支持的档 */
          const allowed = modelCaps(profile).effortsFor(model?.value ?? null) ?? (effort.options ?? []).filter((o) => !['none', 'minimal', 'ultra'].includes(o));
          const opts = effort.value && !allowed.includes(effort.value) ? [...allowed, effort.value] : allowed;
          return (
            <div className="nx-hp-q">
              <span>{zh ? '推理' : 'Effort'}</span>
              <Seg value={effort.value ?? ''} options={opts.map((o) => [o, zh ? OPTION_ZH[o] ?? o : o] as [string, string])} onChange={(v) => onSet('reasoning_effort', v)} />
            </div>
          );
        })()}
        {perm && (
          <div className="nx-hp-q">
            <span>{zh ? '权限' : 'Mode'}</span>
            <Picker isZh={zh} value={perm.value ?? 'default'} options={(perm.options ?? []).map((o) => ({ value: o, label: zh ? OPTION_ZH[o] ?? o : o }))} onChange={(v) => onSet('permission_mode', v)} />
          </div>
        )}
        <div className="nx-hp-q">
          <span>{zh ? '网络' : 'Network'}</span>
          <button type="button" className="nx-hp-netv" onClick={() => onTab('network')} title={probe?.ip ?? undefined}>
            <b>{proxyMode === 'direct' ? (zh ? '直连' : 'Direct') : proxyMode === 'custom' ? (zh ? '代理' : 'Proxy') : (zh ? '跟系统' : 'System')}</b>
            {probe && <em>{[probe.country ? countryName(probe.country, zh) : null, netMs != null ? `${(netMs / 1000).toFixed(1)}s` : null].filter(Boolean).join(' · ')}</em>}
          </button>
        </div>
      </section>}

      {/* 额度 (11-27 晚: 「近 7 天花了多少」不在这里 —— 那是用量页签的事, 概览只说还剩多少); 有燃尽图就不出这张 */}
      {/* 11-28 设计稿 · 计数格 (还原清单 4.2): 按次数计的 (GLM Coding Plan / ZCode 客户端的桶) 每个窗口一张 */}
      {/* 11-28 设计稿 · 积分包 + 签到 (还原清单 4.3): 积分型 (WorkBuddy) 一张积分卡, 下面签到七天 */}
      {!pace && rosterRow?.credits && (
        <div className="nx-hp-ov-q nx-hp-ov-cr">
          <CreditsCard remaining={rosterRow.credits.remaining} total={rosterRow.credits.total} packs={rosterRow.credits.packs} zh={zh} />
          {checkin && <CheckinWeek {...checkin} zh={zh} onCheckin={a.app ? () => void (window as unknown as { neox?: { agentHubOpenApp?: (id: string) => Promise<unknown> } }).neox?.agentHubOpenApp?.(a.id) : undefined} />}
        </div>
      )}
      {/* 11-28 设计稿 · 余额跑道 / 余额用完 (还原清单 4.4): 钱包型 (DeepSeek 开放平台 / 中转余额) */}
      {!pace && rosterRow?.balance && (rosterRow.balance.amount > 0.005 ? (
        <div className="nx-hp-ov-q nx-hp-ov-cr">
          <WalletCard amount={rosterRow.balance.amount} currency={rosterRow.balance.currency} history={rosterRow.balanceHistory} zh={zh}
            site={rosterRow.action?.kind === 'open-url' ? rosterRow.action.url : a.id === 'deepseek_harness' ? 'https://platform.deepseek.com/top_up' : undefined} />
        </div>
      ) : (
        <div className="nx-hp-ov-out">
          <WalletEmpty art={NeoxIllus.accWallet} zh={zh} paused={a.settings.enabled === false} onPause={() => onPause()}
            site={rosterRow.action?.kind === 'open-url' ? rosterRow.action.url : a.id === 'deepseek_harness' ? 'https://platform.deepseek.com/top_up' : undefined}
            alts={(allRows ?? []).filter((r) => r.agentId !== a.id && (r.usedPercent != null ? r.usedPercent < 90 : r.credits ? r.credits.remaining > 0 : r.balance ? r.balance.amount > 1 : false)).slice(0, 3).map((r) => ({
              id: r.agentId, name: NAME_OF[r.agentId] ?? r.agentId, sub: r.plan,
              left: r.usedPercent != null ? `${100 - r.usedPercent}%` : r.credits ? `${Math.floor(r.credits.remaining).toLocaleString()} ${zh ? '积分' : 'cr'}` : r.balance ? `${curSym(r.balance.currency)}${r.balance.amount.toFixed(2)}` : '—',
              logo: <HubLogoTile id={r.agentId} size={28} />,
              onOpen: () => window.dispatchEvent(new CustomEvent('neox:hub-open-agent', { detail: { agentId: r.agentId } })),
            }))} />
        </div>
      ))}
      {!pace && !rosterRow?.credits && !rosterRow?.balance && counts.length > 0 && <div className="nx-ad-wins nx-hp-ov-q">{counts.map((c) => <CountCard key={c.name} {...c} zh={zh} />)}</div>}
      {/* 11-28 设计稿 · 不限量 / 查不到 (还原清单 4.5): 只有本机一份的几家, 总览里什么额度都没有时 */}
      {noQuota && (unl ? (
        <div className="nx-hp-ov-q nx-hp-ov-cr"><UnlimitedCard expiresAt={unl.expiresAt} zh={zh} /></div>
      ) : (
        <div className="nx-hp-ov-out">
          <QuotaNone art={NeoxIllus.accKey} title={zh ? '这个渠道查不到额度' : 'No quota available'} hint={rosterRow?.hint && !/^没有额度/.test(rosterRow.hint) ? rosterRow.hint : (zh ? '只能看本机用了多少' : 'Only local usage is known')}
            actions={[
              ...(rosterRow?.action?.kind === 'open-settings' ? [{ label: rosterRow.action.label, onClick: () => onTab(a.id === 'deepseek_harness' ? 'network' : 'config') }] : []),
              ...(rosterRow?.action?.kind === 'open-url' && rosterRow.action.url ? [{ label: `${rosterRow.action.label} ↗`, onClick: () => void (window as unknown as { neox?: { surfaceOpenExternal?: (u: string) => unknown } }).neox?.surfaceOpenExternal?.(rosterRow.action!.url!) }] : []),
              ...(rosterRow?.action?.kind === 'relogin' ? [{ label: rosterRow.action.label, onClick: () => openAgentConsole({ agent: a.id, action: 'login' }) }] : []),
              ...(!rosterRow?.action ? [{ label: zh ? '看登录方式' : 'Sign-in methods', onClick: () => onTab('accounts') }] : []),
            ]} />
          {localUse && (localUse.runs > 0 || localUse.tokens > 0) && (<>
            <div className="nx-ha3-sec"><span>{zh ? '本机记录' : 'Local usage'}</span><span className="nx-hub-sp" /><small>{zh ? '近 30 天' : 'Last 30 days'}</small></div>
            <div className="nx-ha3-plate nx-hp-kv nx-ad-use">
              <div className="nx-hp-q"><span>{zh ? '花费' : 'Spent'}</span><b>{localUse.usd != null ? `$${localUse.usd < 10 ? localUse.usd.toFixed(2) : Math.round(localUse.usd)} ≈` : '—'}</b><span className="nx-hub-sp" /><button type="button" className="nx-hp-link" onClick={() => onTab('usage')}>{zh ? '看明细' : 'Details'} ›</button></div>
              <div className="nx-hp-q"><span>tokens</span><b>{formatTokens(localUse.tokens, zh)}</b></div>
              <div className="nx-hp-q"><span>{zh ? '运行' : 'Runs'}</span><b>{zh ? `${localUse.runs} 次` : localUse.runs}</b></div>
            </div>
          </>)}
        </div>
      ))}
      {!pace && !rosterRow?.credits && !rosterRow?.balance && !counts.length && !noQuota && <div className="nx-hp-grid">
        <section className="nx-hp-card nx-hp-tile">
          <header>
            <b>{zh ? '额度' : 'Quota'}</b>
            {/* H-02 实时额度是多久前问的; 超过 10 分钟变淡 */}
            {quota?.at && <em className={`nx-hp-q-at${Date.now() - quota.at > 10 * 60_000 ? ' is-stale' : ''}`}>{ago(quota.at, zh)}</em>}
            {!quota?.at && profile?.metersAt && <em className={`nx-hp-q-at${Date.now() - profile.metersAt > 60 * 60_000 ? ' is-stale' : ''}`}>{ago(profile.metersAt, zh)}</em>}
            <span className="nx-hub-sp" />
            {plan && <PlanBadge label={plan} />}
            {onRefreshQuota && (
              <button type="button" className={`nx-hub-iconbtn nx-hp-q-ref${quotaBusy ? ' is-busy' : ''}`} disabled={quotaBusy} onClick={onRefreshQuota}
                title={zh ? '现在问一次' : 'Refresh now'} aria-label={zh ? '刷新额度' : 'Refresh quota'}>{HubIcon.resume}</button>
            )}
          </header>
          {/* 11-27 客户端自己报的额度 (ZCode 每日 token 桶): 用了多少 / 总共, 悬停看几点重置 */}
          {profile?.meters?.length ? (<>
            {profile.meters.map((m) => {
              const p = m.total > 0 ? Math.max(0, Math.min(100, (m.used / m.total) * 100)) : 0;
              return (
                <div key={m.name} className={`nx-hp-qbar is-meter${p >= 95 ? ' is-hot' : p >= 80 ? ' is-warn' : ''}`}
                  title={[`${formatTokens(m.used, zh)} / ${formatTokens(m.total, zh)}`, m.resetAt ? untilText(m.resetAt, zh) : ''].filter(Boolean).join('\n')}>
                  <span>{m.name}</span><i><b style={{ transform: `scaleX(${p / 100})` }} /></i><em>{formatTokens(Math.max(0, m.total - m.used), zh)}</em>
                </div>
              );
            })}
          </>) : quota?.buckets?.length ? (<>
            {/* O-07 反重力各组剩余 (agy 自己 /usage 报的): Gemini 组 / Claude + GPT 组, 周窗口 + 5 小时窗口 */}
            {quota.buckets.map((b) => {
              const p = Math.max(0, Math.min(100, b.usedPercent));
              return (
                <div key={b.id} className={`nx-hp-qbar${p >= 95 ? ' is-hot' : p >= 80 ? ' is-warn' : ''}`}
                  title={[b.name, b.resetsAt ? untilText(b.resetsAt, zh) : (zh ? '本周期未使用' : 'Not started')].join('\n')}>
                  <span style={{ whiteSpace: 'nowrap' }}>{`${b.group.replace(/ models?$/i, '').replace(/Claude and GPT/i, 'Claude+GPT')}${quota.buckets!.filter((x) => x.group === b.group).length > 1 ? (b.windowMinutes === 300 ? ' · 5h' : zh ? ' · 周' : ' · wk') : ''}`}</span><i><b style={{ transform: `scaleX(${p / 100})` }} /></i><em>{Math.round(p)}%</em>
                </div>
              );
            })}
          </>) : wins.length > 0 || quota?.local ? (<>
            {wins.map((w, i) => {
              const p = Math.max(0, Math.min(100, w.usedPercent));
              /* H-04 估出来的 (本机记录 ÷ 套餐额度) 写「约」, 悬停说明 */
              const est = quota?.rateLimits?.source === 'claude-local-estimate';
              return (
                <div key={i} className={`nx-hp-qbar${p >= 95 ? ' is-hot' : p >= 80 ? ' is-warn' : ''}`}
                  title={[untilText(w.resetsAt, zh), est ? (zh ? '按本机会话记录 ÷ 套餐这一窗的额度估算' : 'Estimated from local transcripts') : ''].filter(Boolean).join('\n')}>
                  <span>{winName(w.windowMinutes, zh)}</span><i><b style={{ transform: `scaleX(${p / 100})` }} /></i><em>{est ? (zh ? '约' : '~') : ''}{Math.round(p)}%</em>
                </div>
              );
            })}
            {/* H-04 Claude 本机记录: 当前 5 小时块 (没有窗口 % 时) + 本周 token (没有周 % 时) */}
            {quota?.local && !wins.some((w) => (w.windowMinutes ?? 0) <= 300) && (
              <div className="nx-hp-qloc" title={zh ? '从本机会话记录数的, 上限在服务端, 这里只看用了多少' : 'Counted from local transcripts'}>
                <span>{zh ? '5 小时' : '5h'}</span>
                {quota.local.block
                  ? <><b>{formatTokens(quota.local.block.tokens, zh)}</b><small>{zh ? `${hhmm(quota.local.block.endAt)} 结束` : `ends ${hhmm(quota.local.block.endAt)}`}</small></>
                  : <small>{zh ? '这会儿没在用' : 'Idle'}</small>}
              </div>
            )}
            {/* C-11 Codex Credits (窗口用完后按 credits 继续): 有才显示 */}
            {quota?.rateLimits?.credits && (quota.rateLimits.credits.hasCredits || quota.rateLimits.credits.unlimited) && (
              <div className="nx-hp-qloc" title={zh ? '订阅窗口用完后, 按 Credits 继续 (ChatGPT 账号里买的)' : 'Used after the plan windows run out'}>
                <span>Credits</span>
                <b>{quota.rateLimits.credits.unlimited ? (zh ? '不限' : 'Unlimited') : (quota.rateLimits.credits.balance ?? '—')}</b>
                <a className="nx-hp-qlink" href="https://chatgpt.com/codex/settings/usage" target="_blank" rel="noreferrer">{zh ? '官网' : 'Site'} ↗</a>
              </div>
            )}
            {quota?.local && !wins.some((w) => (w.windowMinutes ?? 0) > 300) && (
              <div className="nx-hp-qloc"><span>{zh ? '本周' : 'Week'}</span><b>{formatTokens(quota.local.weekTokens, zh)}</b>{quota.local.truncated && <small>{zh ? '还在数…' : 'counting…'}</small>}</div>
            )}
            {/* 11-28 晚 现查额度开着: 问到了写「实时」, 网络闸没放行写原因 (悬停给只提醒的话) */}
            {quota?.live && (
              <div className={`nx-hp-qlive${quota.live.ok ? ' is-ok' : ''}`} title={(quota.live.notes ?? []).join('\n') || undefined}>
                {quota.live.ok ? (zh ? `实时 · ${ago(quota.live.at, zh)}` : `Live · ${ago(quota.live.at, zh)}`) : `${zh ? '没现查: ' : 'Skipped: '}${quota.live.reason ?? ''}`}
              </div>
            )}
          </>) : rosterQ ? (
            <AcctQuotaLine q={rosterQ} />
          ) : (
            <div className="nx-hp-tile-empty">
              {quota?.tier ? (
                <>{quota.tier.name}{quota.tier.upgradeUri && <a href={quota.tier.upgradeUri} target="_blank" rel="noreferrer">{zh ? '升级' : 'Upgrade'} ↗</a>}</>
              ) : cur?.authKind === 'apiKey' || (quota && !quota.ok) ? (zh ? '按量计费' : 'Pay as you go') : (zh ? '派一次活后显示' : 'Shows after a run')}
            </div>
          )}
        </section>
      </div>}

      {/* 正在干 / 最近会话 (稿: 小灰标题 + 全部; 一行 = 标题 · 几天前, 悬停 = 接着聊) */}
      <section className="nx-hp-recent">
        {/* 11-28 晚: 有一个在跑整块就叫「正在跑」, 底下其实多数没在跑 —— 一律叫「最近会话」, 在跑的那行自己有记号 */}
        <header><span>{zh ? '最近会话' : 'Recent sessions'}</span><span className="nx-hub-sp" /><button type="button" className="nx-hp-link" onClick={() => onTab('sessions')}>{zh ? '全部' : 'All'}</button></header>
        {recent.length === 0 && work.length === 0 && <div className="nx-hp-empty">{profile ? <HubEmpty art="none" compact text={zh ? '暂无会话' : 'No sessions yet'} /> : <i className="nx-hp-skel" />}</div>}
        {(recent.length > 0 || work.length > 0) && <div className="nx-hp-rcl">
        {work.map((w) => (
          <button key={`${w.sessionId}:${w.memberId}`} type="button" className="nx-hp-rc" onClick={() => window.dispatchEvent(new CustomEvent('neox:select-session', { detail: { sessionId: w.sessionId } }))}>
            <span><RunTag n={1} zh={zh} compact stalled={w.status === 'stalled'} />{[w.role, shortTask(w.task, 60)].filter(Boolean).join(' · ') || (zh ? '团队任务' : 'Team task')}</span>
            <em>Mevrel</em>
            <b>{zh ? '去看' : 'Open'} ›</b>
          </button>
        ))}
        {recent.map((s) => (
          <button key={s.id} type="button" className="nx-hp-rc" title={[s.title, s.cwd ? tilde(s.cwd) : ''].filter(Boolean).join('\n')}
            onClick={() => openAgentConsole({ agent: a.id, configDir: cur?.configDir, action: 'resume', sessionId: s.id, cwd: s.cwd ?? undefined })}>
            <span>{s.running && <RunTag n={1} zh={zh} compact />}{s.title}</span>
            <em>{ago(s.lastAt, zh)}</em>
            <b>{HubIcon.resume}{zh ? '接着聊' : 'Resume'}</b>
          </button>
        ))}
        </div>}
      </section>
    </div>
  );
};

/* ══ 会话: 按工作区分组, 可搜 ══════════════════════════════════════════ */
const GROUP_PAGE = 10;
const Sessions: React.FC<{ a: HubAgentStatus; zh: boolean; cur: Account | null; sessions: Session[] | null }> = ({ a, zh, cur, sessions: fromProfile }) => {
  /* I-01 会话页自己拿全量 (最多 400, 主进程有缓存); 没回来之前先用概览那 60 个 */
  const [all, setAll] = React.useState<Session[] | null>(null);
  React.useEffect(() => {
    let live = true;
    setAll(null);
    void api().agentHubSessions?.(a.id, cur?.configDir ?? '').then((r) => { if (live && r) setAll(r); });
    return () => { live = false; };
  }, [a.id, cur?.configDir]);
  const sessions = all ?? fromProfile;
  /* 每个工作区先画 10 行, 「再显示」一次多 20 行 —— 几百个会话不一次全画 */
  const [shown, setShown] = React.useState<Record<string, number>>({});
  const [q, setQ] = React.useState('');
  /* 11-28 设计稿: 按工作区 / 按时间 两种排法 (记住); ⌘F 聚焦搜索 */
  const [by, setBy] = usePersistedState<'dir' | 'time'>('hub:sess-by', 'dir', oneOf<'dir' | 'time'>('dir', 'time'));
  const inp = React.useRef<HTMLInputElement>(null);
  React.useEffect(() => {
    const k = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f' && inp.current?.isConnected) { e.preventDefault(); inp.current.focus(); inp.current.select(); } };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, []);
  if (!sessions) return <div className="nx-hp-sessions"><i className="nx-hp-skel" /></div>;
  const hit = sessions.filter((s) => !q || s.title.toLowerCase().includes(q.toLowerCase()) || (s.cwd ?? '').toLowerCase().includes(q.toLowerCase()));
  const groups = new Map<string, Session[]>();
  if (by === 'dir') {
    for (const s of hit) { const k = s.cwd ?? ''; groups.set(k, [...(groups.get(k) ?? []), s]); }
  } else {
    /* 按时间: 在跑 / 今天 / 昨天 / 近 7 天 / 更早 */
    const d0 = new Date(); d0.setHours(0, 0, 0, 0); const t0 = d0.getTime();
    const bucket = (s: Session) => (s.running ? (zh ? '在跑' : 'Running') : s.lastAt >= t0 ? (zh ? '今天' : 'Today') : s.lastAt >= t0 - 86_400_000 ? (zh ? '昨天' : 'Yesterday') : s.lastAt >= t0 - 6 * 86_400_000 ? (zh ? '近 7 天' : 'This week') : (zh ? '更早' : 'Earlier'));
    for (const s of [...hit].sort((x, y) => Number(y.running) - Number(x.running) || y.lastAt - x.lastAt)) { const k = bucket(s); groups.set(k, [...(groups.get(k) ?? []), s]); }
  }
  const ordered = by === 'dir' ? [...groups.entries()].sort((x, y) => Number(y[1].some((s) => s.running)) - Number(x[1].some((s) => s.running)) || y[1][0].lastAt - x[1][0].lastAt) : [...groups.entries()];
  return (
    <div className="nx-hp-sessions">
      <div className="nx-hp-sctl">
        <label className="nx-hp-search">
          <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden><circle cx="7" cy="7" r="4.5" /><path d="m10.5 10.5 3 3" /></svg>
          <input ref={inp} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape' && q) { e.stopPropagation(); setQ(''); } }}
            placeholder={zh ? `在 ${sessions.length} 个会话里找` : `Search ${sessions.length} sessions`} spellCheck={false} />
          {q ? <button type="button" className="nx-hp-sclr" aria-label={zh ? '清空' : 'Clear'} onClick={() => setQ('')}>×</button> : <kbd>⌘F</kbd>}
        </label>
        <Seg value={by} options={[['dir', zh ? '按工作区' : 'By folder'], ['time', zh ? '按时间' : 'By time']]} onChange={(v) => setBy(v as 'dir' | 'time')} />
      </div>
      {ordered.map(([key, list]) => {
        const live = list.filter((s) => s.running).length;
        /* 搜的时候全给 (结果本来就少); 不搜按页 */
        const limit = q ? list.length : (shown[key] ?? GROUP_PAGE);
        const rest = list.length - limit;
        return (
          <section key={key || '_'} className="nx-hp-sg">
            <div className="nx-hp-sg-h">
              {by === 'dir' ? (<>
                {HubIcon.folder}
                <b>{key ? short(key) : (zh ? '没记目录' : 'No folder')}</b>
                {/* 11-28 晚: 在跑记号原来挨着右边的总数, 「▮ 46」看着像 46 个在跑 —— 挪到名字后面 */}
                {live > 0 && <RunTag n={live} zh={zh} compact />}
                <small title={key}>{key ? tilde(key) : ''}</small>
              </>) : <span className="nx-hp-sg-cap">{key}</span>}
              <span className="nx-hub-sp" />
              <em title={zh ? `共 ${list.length} 个会话` : `${list.length} sessions`}>{list.length}</em>
              {by === 'dir' && key && <button type="button" className="nx-hub-iconbtn" title={zh ? '在这个目录开新会话' : 'New session here'}
                onClick={() => openAgentConsole({ agent: a.id, configDir: cur?.configDir, action: 'new', cwd: key })}>{HubIcon.console}</button>}
            </div>
            <div className="nx-hp-rcl">
              {list.slice(0, limit).map((s) => (
                <button key={s.id} type="button" className="nx-hp-rc" title={[s.title, s.cwd ? tilde(s.cwd) : ''].filter(Boolean).join('\n')}
                  onClick={() => openAgentConsole({ agent: a.id, configDir: cur?.configDir, action: 'resume', sessionId: s.id, cwd: s.cwd ?? undefined })}>
                  <span>{s.running && <RunTag n={1} zh={zh} compact />}{s.title}{by === 'time' && s.cwd && <i className="nx-hp-rc-dir">{short(s.cwd)}</i>}</span>
                  <em>{s.running ? (zh ? '在跑' : 'running') : ago(s.lastAt, zh)}</em>
                  <b>{HubIcon.resume}{zh ? '接着聊' : 'Resume'}</b>
                </button>
              ))}
              {rest > 0 && (
                <button type="button" className="nx-hp-more" onClick={() => setShown((m) => ({ ...m, [key]: limit + 20 }))}>
                  {zh ? `再显示 ${Math.min(20, rest)} 个 · 还有 ${rest} 个` : `Show ${Math.min(20, rest)} more · ${rest} left`}
                </button>
              )}
            </div>
          </section>
        );
      })}
      {ordered.length === 0 && <HubEmpty art="nomatch" text={zh ? '无匹配会话' : 'No sessions match'} />}
    </div>
  );
};

/* ══ 账号详情 (11-28 设计稿): 账号页点一行进来 ——
 *   面包屑 · ⋯ (开控制台 / 设为默认 / 重新登录 / 改名 / 在访达里显示 / 退出登录)
 *   身份 (头像 · 名字★ · 档位 · 走哪 · 目录 + 开控制台)
 *   额度: 有周 / 月窗口 = 燃尽图; 别的按窗口 / 模型组一行一个 (剩 % · 几点重置 · 照这个速度够不够)
 *   额度历史 (每天最紧的那个窗口, 悬停一天) —— 只有默认账号有记录
 *   这个号近 30 天的用量 (花费 · tokens · 运行 · 主力模型, 看明细 = 用量页签筛到这个号) ══ */
const AcctDetail: React.FC<{
  a: HubAgentStatus; x: Account; zh: boolean; busy: boolean; onBack: () => void;
  onRun: (req: AccReq) => Promise<void>; onUsage: () => void;
  /** 12-16 登录 (Codex 网页授权弹层) / 改了出口、浏览器后重读账号 */
  onSignIn: () => void; onRefresh: () => void;
}> = ({ a, x, zh, busy, onBack, onRun, onUsage, onSignIn, onRefresh }) => {
  const vendor = VENDOR[a.id];
  const [quota, setQuota] = React.useState<Quota | null | undefined>(undefined);
  const [use, setUse] = React.useState<{ usd: number | null; tokens: number; runs: number; model: string | null } | null>(null);
  const [menu, setMenu] = React.useState<{ x: number; y: number } | null>(null);
  const [editing, setEditing] = React.useState(false);
  const [hh, setHh] = React.useState<number | null>(null);
  const roster = useQuotaRow(a.id);
  React.useEffect(() => {
    let live = true;
    setQuota(undefined);
    const p = vendor === 'codex' || vendor === 'antigravity' ? api().agentHubLiveQuota?.(vendor, x.configDir) : vendor === 'claude' ? api().agentHubClaudeQuota?.(x.configDir) : undefined;
    if (p) void p.then((q) => { if (live) setQuota(q ?? null); }); else setQuota(null);
    void (window as unknown as { neox?: { directorUsage?: (o: Record<string, unknown>) => Promise<{ breakdown?: { byModel: Array<{ key: string; cached: number; fresh: number; output: number; usd: number | null; runs: number }> } }> } }).neox
      ?.directorUsage?.({ days: 30, source: 'local', filter: { accounts: [x.id] }, breakdown: true, page: 0, pageSize: 1 })
      .then((d) => {
        if (!live) return;
        const ms = d?.breakdown?.byModel ?? [];
        const tok = (b: typeof ms[number]) => b.cached + b.fresh + b.output;
        const top = [...ms].sort((p, q) => (q.usd ?? 0) - (p.usd ?? 0) || tok(q) - tok(p))[0];
        setUse({ usd: ms.some((b) => b.usd != null) ? ms.reduce((s, b) => s + (b.usd ?? 0), 0) : null, tokens: ms.reduce((s, b) => s + tok(b), 0), runs: ms.reduce((s, b) => s + b.runs, 0), model: top?.key ?? null });
      }).catch(() => { if (live) setUse({ usd: null, tokens: 0, runs: 0, model: null }); });
    return () => { live = false; };
  }, [x.id, x.configDir, vendor]);

  const isOnly = !!x.preferred || !roster?.accounts || roster.accounts.length <= 1;
  const plan = x.authKind === 'apiKey' ? ((x.alsoSubscription ? planLabel(x) : null)?.replace(/^.*key.*$/i, '') || 'Key') : planLabel(x)
    ?? (quota?.rateLimits?.planType ? planLabel({ plan: quota.rateLimits.planType, planTier: null }) : null)
    ?? (quota?.tier ? (/free/i.test(quota.tier.id) ? (zh ? '免费档' : 'Free') : quota.tier.name.replace(/^Antigravity\s*/i, '')) : null)
    ?? (isOnly ? roster?.plan ?? null : null);
  const via = x.provider ? (zh ? `走 ${x.provider.split(' · ')[0]}` : `via ${x.provider.split(' · ')[0]}`) : null;
  const wins = [quota?.rateLimits?.primary, quota?.rateLimits?.secondary].filter(Boolean) as Array<NonNullable<Win>>;
  const est = quota?.rateLimits?.source === 'claude-local-estimate';
  /* 11-28 设计稿 · 额度各类型 (还原清单 4.1): 每个窗口一张 ——
   *   最长那个周 / 月窗口 = 燃尽图; 其余 (5 小时 / 单独计的模型组 …) = 双轨刻度卡 (时间过了多少 vs 额度用了多少 + 配速一句)
   *   来源: 反重力按模型组 (agy /usage) > 现问的窗口 > 默认账号先用总览那份 (现问没回来 / 没有时) */
  const rw = isOnly && roster ? roster.windows : [];
  type W = { key: string; name: string; sub?: string; used: number; minutes: number | null; resetsAt: number | null; est?: boolean };
  const allW: W[] = quota?.buckets?.length
    ? quota.buckets.map((b, _i, all) => {
      /* 反重力按模型组: 「Claude and GPT models」→「Claude + GPT」; 同一组两个窗口在名字后标「每周 / 5 小时」; 副行只在列出模型时给 */
      const g = b.group.replace(/ models?$/i, '').replace(/ and /i, ' + ');
      const dup = all.filter((y) => y.group === b.group).length > 1;
      return { key: b.id, name: dup ? `${g} · ${b.windowMinutes === 300 ? (zh ? '5 小时' : '5h') : (zh ? '每周' : 'weekly')}` : g, sub: b.name.startsWith(b.group) ? undefined : b.name, used: b.usedPercent, minutes: b.windowMinutes, resetsAt: b.resetsAt };
    })
    : wins.length ? wins.map((w, i) => ({ key: `w${i}`, name: winName(w.windowMinutes, zh), used: w.usedPercent, minutes: w.windowMinutes, resetsAt: w.resetsAt, est }))
      : rw.map((w, i) => ({ key: `r${i}`, name: w.label, sub: w.models?.length ? w.models.join(' · ') : undefined, used: w.usedPercent, minutes: windowLength(w), resetsAt: w.resetsAt, est: w.estimated }));
  allW.sort((p, q) => (p.minutes ?? 1e9) - (q.minutes ?? 1e9));
  const mainW = quota?.buckets?.length ? undefined
    : [...allW].reverse().find((w) => !w.sub && (w.minutes ?? 0) >= 1440 && w.resetsAt && w.resetsAt > Date.now());
  const kindOf = (w: W) => (w.sub ? (zh ? '单独计' : 'separate') : w.minutes === 300 ? (zh ? '滚动窗口' : 'rolling') : w.minutes === 10_080 ? (zh ? '每周' : 'weekly') : w.minutes && w.minutes >= 40_000 && w.minutes <= 45_000 ? (zh ? '每月' : 'monthly') : undefined);
  const rosterQ = !allW.length && isOnly && roster ? rosterQuota(roster, zh) : null;
  const hist = isOnly ? (roster?.history ?? []).slice(-30) : [];
  const md = (t: number) => { const d = new Date(t); return `${d.getMonth() + 1}/${d.getDate()}`; };
  const day = (i: number) => { const d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime() - (hist.length - 1 - i) * 86_400_000; };

  const items: MenuItem[] = [
    { key: 'con', label: zh ? '用这个号开控制台' : 'Console with this account', icon: HubIcon.console, onSelect: () => openAgentConsole({ agent: a.id, configDir: x.configDir, action: 'new' }) },
    { key: 'prefer', label: zh ? '设为默认' : 'Make default', icon: HubIcon.starO, hint: x.preferred ? (zh ? '已是默认' : 'already') : undefined, disabled: !!x.preferred || busy, onSelect: () => void onRun({ action: 'prefer', id: x.id }) },
    { key: 'login', label: zh ? '重新登录' : 'Sign in again', icon: HubIcon.login, onSelect: onSignIn },
    { key: 'rename', label: zh ? '改个名字' : 'Rename', icon: HubIcon.settings, onSelect: () => setEditing(true) },
    { key: 'reveal', label: zh ? '在访达里显示' : 'Show in Finder', icon: HubIcon.app, hint: tilde(x.configDir), onSelect: () => void (window as unknown as { neox?: { openInFinder?: (p: string) => Promise<unknown> } }).neox?.openInFinder?.(x.configDir)
      ?.catch((e: unknown) => dispatchOpFailed({ op: zh ? '在访达里显示' : 'Show in Finder', message: e instanceof Error ? e.message : String(e) })) },
    ...(x.loggedIn !== 'no' && x.authKind !== 'apiKey' && CONSOLE_LOGOUT.has(a.id) ? [
      { key: 's', sep: true } as MenuItem,
      { key: 'logout', label: zh ? '退出登录' : 'Sign out', icon: HubIcon.power, danger: true, onSelect: () => void confirmAgentLogout({ agent: a.id, name: a.name, who: accName(x), configDir: x.configDir }, zh, confirmAsync) },
    ] : []),
  ];

  return (
    <div className="nx-hub nx-hp nx-page-in nx-ad">
      <div className="nx-hp-hd">
        <button type="button" className="nx-hub-ic" onClick={onBack} aria-label={zh ? '返回' : 'Back'} title={zh ? '返回账号' : 'Back to accounts'}>
          <svg width="14" height="14" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><path d="M7.5 2.5 4 6l3.5 3.5" /></svg>
        </button>
        <span className="nx-ad-crumb">
          <HubLogoTile id={a.id} size={22} />
          <button type="button" onClick={onBack}>{a.name}</button><i>/</i><b>{zh ? '账号' : 'Account'}</b>
        </span>
        <span className="nx-hub-sp" />
        <button type="button" className={`nx-hub-iconbtn${menu ? ' is-on' : ''}`} aria-haspopup="menu" title={zh ? '更多' : 'More'}
          onClick={(e) => { const r = (e.currentTarget as HTMLElement).getBoundingClientRect(); setMenu({ x: r.right - 214, y: r.bottom + 6 }); }}>{HubIcon.more}</button>
        {menu && <ContextMenu at={menu} items={items} onClose={() => setMenu(null)} />}
      </div>

      <div className="nx-hp-body nx-ad-body">
        <div className="nx-ad-id">
          <Avatar name={accName(x)} size={44} />
          <div className="nx-ad-who">
            {editing ? (
              <input className="nx-hp-rename" autoFocus defaultValue={x.label ?? ''} placeholder={x.email ?? short(x.configDir)} maxLength={40}
                onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') setEditing(false); }}
                onBlur={(e) => { const v = e.currentTarget.value.trim(); setEditing(false); if (v !== (x.label ?? '')) void onRun({ action: 'label', id: x.id, label: v }); }} />
            ) : <b title={accName(x)}><span>{accName(x)}</span>{x.preferred && <em className="nx-hp-star" title={zh ? '默认账号' : 'Default account'}>{HubIcon.star}</em>}</b>}
            <span className="nx-ad-tags">
              {plan && <PlanBadge label={plan} />}
              {x.loggedIn === 'no' || x.authTrouble ? <AuthChip a={x} zh={zh} /> : via && <span>{via}</span>}
              <span className="mono" title={x.configDir}>{tilde(x.configDir)}</span>
            </span>
          </div>
          <span className="nx-hub-sp" />
          {x.loggedIn === 'no'
            ? <button type="button" className="nx-hb-btn2 is-pri" onClick={onSignIn}>{zh ? '登录' : 'Sign in'}</button>
            : <button type="button" className="nx-hb-btn2" onClick={() => openAgentConsole({ agent: a.id, configDir: x.configDir, action: 'new' })}>{HubIcon.console}{zh ? '开控制台' : 'Console'}</button>}
        </div>

        {/* 额度 */}
        {quota === undefined && !allW.length && (vendor === 'codex' || vendor === 'antigravity' || vendor === 'claude') ? <div className="nx-hp-pace"><i className="nx-hp-skel" /></div>
          : allW.length ? (<>
            <div className="nx-ha3-sec"><span>{zh ? '额度' : 'Quota'}</span><em>{allW.length > 1 ? (zh ? `${allW.length} ${quota?.buckets?.length ? '组' : '个窗口'}` : `${allW.length}`) : ''}</em><span className="nx-hub-sp" />{quota?.at && <small>{ago(quota.at, zh)}</small>}</div>
            <div className="nx-ad-wins">
              {allW.map((w) => (w === mainW
                ? <PaceCard key={w.key} win={{ usedPercent: w.used, resetsAt: w.resetsAt!, minutes: w.minutes!, estimated: w.est }} history={isOnly ? roster?.history : undefined} zh={zh} />
                : <WinCard key={w.key} name={w.name} kind={kindOf(w)} sub={w.sub} usedPercent={w.used} resetsAt={w.resetsAt} minutes={w.minutes} zh={zh} estimated={w.est} />))}
            </div>
          </>) : rosterQ?.quota ? <section className="nx-hp-card"><AcctQuotaLine q={rosterQ.quota} /></section>
            : <div className="nx-ad-none">{x.authKind === 'apiKey' ? (zh ? 'API Key 计费' : 'API key · no plan quota') : rosterQ?.hint ?? (zh ? '这个号的额度查不到' : 'No quota info for this account')}</div>}

        {/* 额度历史: 每天最紧的那个窗口用了多少 (悬停一天) */}
        {hist.some((p) => p != null && p > 0) && (<>
          <div className="nx-ha3-sec"><span>{zh ? '额度历史' : 'Quota history'}</span><span className="nx-hub-sp" /><small>{zh ? '每天最紧的那个窗口用了多少' : 'Tightest window per day'}</small></div>
          <div className="nx-ha3-plate nx-ad-hist" onMouseLeave={() => setHh(null)}>
            <div className="nx-ad-hb">
              {hist.map((p, i) => (
                <span key={i} className={`${i === hist.length - 1 ? 'is-today' : ''}${hh === i ? ' is-hi' : hh != null ? ' is-dim' : ''}`} onMouseEnter={() => setHh(i)}>
                  <i className={p == null || p <= 0 ? 'is-z' : p >= 80 ? 'is-hot' : ''} style={{ height: `${p ? Math.max(6, p) : 3}%` }} />
                </span>
              ))}
              {hh != null && (
                <div className="nx-ad-tip" style={{ left: `${Math.min(80, Math.max(12, (hh / Math.max(1, hist.length - 1)) * 100))}%` }}>
                  <b>{md(day(hh))} {zh ? `周${'日一二三四五六'[new Date(day(hh)).getDay()]}` : ''}</b>
                  <span>{hist[hh] == null ? (zh ? '那天没记录' : 'No record') : (zh ? `最紧 ${Math.round(hist[hh]!)}%` : `peak ${Math.round(hist[hh]!)}%`)}</span>
                </div>
              )}
            </div>
            <div className="nx-ad-xax"><span>{md(day(0))}</span><span>{md(day(Math.floor(hist.length / 2)))}</span><span>{zh ? '今天' : 'Today'}</span></div>
          </div>
        </>)}

        {/* 12-16 隔离: 这个号自己的出口 + 用哪个浏览器授权 (只有能换配置目录的家) */}
        {(vendor === 'codex' || vendor === 'claude') && (<>
          <div className="nx-ha3-sec"><span>{zh ? '隔离' : 'Isolation'}</span></div>
          <AcctNet agent={a.id} agentName={a.name} accountId={x.id} configDir={x.configDir} zh={zh} mode={x.proxyMode ?? null} shown={x.proxyShown ?? null} onSaved={onRefresh} />
          {vendor === 'codex' && <AcctBrowser agent={a.id} accountId={x.id} configDir={x.configDir} zh={zh} onSaved={onRefresh} />}
        </>)}

        {/* 这个号的用量 (近 30 天) */}
        <div className="nx-ha3-sec"><span>{zh ? '这个号的用量' : 'Usage on this account'}</span><span className="nx-hub-sp" /><small>{zh ? '近 30 天' : 'Last 30 days'}</small></div>
        <div className="nx-ha3-plate nx-hp-kv nx-ad-use">
          <div className="nx-hp-q"><span>{zh ? '花费' : 'Spent'}</span><b>{use ? (use.usd != null ? `$${use.usd < 10 ? use.usd.toFixed(2) : Math.round(use.usd)} ≈` : '—') : '…'}</b><span className="nx-hub-sp" /><button type="button" className="nx-hp-link" onClick={onUsage}>{zh ? '看明细' : 'Details'} ›</button></div>
          <div className="nx-hp-q"><span>tokens</span><b>{use ? formatTokens(use.tokens, zh) : '…'}</b></div>
          <div className="nx-hp-q"><span>{zh ? '运行' : 'Runs'}</span><b>{use ? (zh ? `${use.runs} 次` : use.runs) : '…'}</b></div>
          <div className="nx-hp-q"><span>{zh ? '主力模型' : 'Top model'}</span><b className="mono">{use?.model ?? '—'}</b></div>
        </div>
      </div>
    </div>
  );
};

/* ══ 账号: 每个账号一张卡; 右上「+」= 新建并登录 / 登录当前 ══════════════ */
const Accounts: React.FC<{
  a: HubAgentStatus; zh: boolean; accounts: Account[]; cur: Account | null; multi: boolean; planOptions: Array<{ id: string; label: string }>; busy: boolean;
  onView: (x: Account) => void; onRun: (req: AccReq) => Promise<void>; onLogin: () => void;
  /** 12-16 登录这个号 (Codex: 网页授权弹层; 别家: 控制台) */
  onSignIn: (x: Account) => void;
  pending: string | null; onAddNew: () => void; onCancelPending: () => void; onRefresh: () => void;
  onDispatchAccount?: (id: string | null) => void; onTab?: (t: Tab) => void;
}> = ({ a, zh, accounts, cur, multi, planOptions, busy, onView, onRun, onLogin, onSignIn, pending, onAddNew, onCancelPending, onRefresh, onDispatchAccount, onTab }) => {
  const [addAt, setAddAt] = React.useState<{ x: number; y: number } | null>(null);
  /* 11-27 每张账号卡的 ⋯: 跟着登录状态 —— 登着给「换个账号登录 / 退出登录」, 没登给「登录」 */
  const [cardMenu, setCardMenu] = React.useState<{ at: { x: number; y: number }; items: MenuItem[] } | null>(null);
  const watchAccount = (x: Account) => {
    let n = 0;
    const tick = async () => {
      n++;
      const r = await api().directorAccounts?.({ agent: a.id });
      const now = r?.accounts.find((y) => y.id === x.id);
      if (now && now.loggedIn !== x.loggedIn) { onRefresh(); return; }
      if (n < 20) window.setTimeout(() => void tick(), 2000);
    };
    window.setTimeout(() => void tick(), 2000);
  };
  const cardItems = (x: Account): MenuItem[] => {
    const signedIn = x.loggedIn !== 'no';
    const login: MenuItem = { key: 'login', label: signedIn ? (zh ? '在这个目录换个账号登录' : 'Sign in with another account here') : (zh ? '登录' : 'Sign in'), icon: HubIcon.login,
      onSelect: () => { onSignIn(x); watchAccount(x); } };
    const items: MenuItem[] = [login];
    if (signedIn && x.authKind !== 'apiKey') {
      if (CONSOLE_LOGOUT.has(a.id)) {
        items.push({ key: 'logout', label: zh ? '退出登录' : 'Sign out', icon: HubIcon.power, danger: true, onSelect: () => {
          void confirmAgentLogout({ agent: a.id, name: a.name, who: accName(x), configDir: x.configDir }, zh, confirmAsync).then((ok) => { if (ok) watchAccount(x); });
        } });
      } else if (a.app) {
        items.push({ key: 'logout', label: zh ? '退出登录 (在客户端里)' : 'Sign out in the app', hint: zh ? '它的命令行不能退' : undefined, icon: HubIcon.power, danger: true,
          onSelect: () => { void (window as unknown as { neox?: { agentHubOpenApp?: (id: string) => Promise<unknown> } }).neox?.agentHubOpenApp?.(a.id); watchAccount(x); } });
      }
    }
    return items;
  };
  const [planAt, setPlanAt] = React.useState<{ x: number; y: number; id: string } | null>(null);
  const [editing, setEditing] = React.useState<string | null>(null);
  /* 账号卡只说额度 (11-27 晚: 花了多少钱不放账号页): Codex 每个账号现查; 别家用总览那份 (默认账号) */
  const [quotas, setQuotas] = React.useState<Record<string, Quota | null>>({});
  const roster = useQuotaRow(a.id);
  const idsKey = accounts.map((x) => x.id).join('|');
  React.useEffect(() => {
    let live = true;
    const vendor = VENDOR[a.id];
    if (vendor === 'codex') for (const x of accounts) void api().agentHubLiveQuota?.('codex', x.configDir).then((q) => { if (live) setQuotas((m) => ({ ...m, [x.id]: q })); });
    return () => { live = false; };
  }, [idsKey, a.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const addItems: MenuItem[] = [
    ...(multi ? [
      { key: 'new', label: zh ? '新建账号并登录' : 'New account & sign in', hint: zh ? '开一个新的配置目录' : 'New config folder', icon: HubIcon.plus, onSelect: onAddNew },
      { key: 'import', label: zh ? '导入已有目录' : 'Import a folder', hint: zh ? '已经登过的配置目录' : 'Existing config folder', icon: HubIcon.folder, onSelect: async () => {
        try {
          const d = await (window as unknown as { neox?: { openFolderDialog?: () => Promise<string | null> } }).neox?.openFolderDialog?.();
          if (d) void onRun({ action: 'import', configDir: d });
        } catch (e) { dispatchOpFailed({ op: zh ? '选择目录' : 'Pick a folder', message: e instanceof Error ? e.message : String(e) }); }
      } },
    ] : []),
    ...(cur ? [{ key: 'login', label: zh ? '在当前账号上重新登录' : 'Sign in again on this account', icon: HubIcon.login, onSelect: () => onSignIn(cur) }] : []),
    { key: 'term', label: zh ? '在终端里登录默认账号' : 'Sign in default in terminal', icon: HubIcon.console, onSelect: onLogin },
  ];
  /* 这个账号的额度行: Codex 现查的窗口; 别家拿总览那份 (多账号按名字对, 单账号就是它) */
  const quotaOf = (x: Account): { quota: AcctQuota | null; hint: string } => {
    if (x.loggedIn === 'no') return { quota: null, hint: zh ? '登录后可见' : 'Sign in to see' };
    const q = quotas[x.id];
    const wins = [q?.rateLimits?.primary, q?.rateLimits?.secondary].filter(Boolean) as Array<NonNullable<Win>>;
    if (wins.length) return { quota: windowsQuota(wins.map((w) => ({ label: winName(w.windowMinutes, zh), usedPercent: w.usedPercent, resetsAt: w.resetsAt })), zh), hint: '' };
    if (x.authKind === 'apiKey') return { quota: null, hint: zh ? 'API Key 计费' : 'API key · no plan quota' };
    if (roster) {
      const mine = roster.accounts?.find((r) => r.label === accName(x) || r.label === x.email);
      if (mine?.windows?.length) return { quota: windowsQuota(mine.windows, zh), hint: '' };
      if (x.preferred || accounts.length === 1) return rosterQuota(roster, zh);
    }
    return { quota: null, hint: VENDOR[a.id] === 'codex' ? (zh ? '正在查…' : 'Checking…') : (zh ? '设为默认后显示' : 'Shown for the default account') };
  };
  const authText = (x: Account) => (x.loggedIn === 'no' ? (zh ? '未登录' : 'Signed out')
    : x.authTrouble ? (zh ? '登录失效' : 'Sign-in expired')
      : x.authKind === 'subscription' ? (zh ? '订阅' : 'Plan')
        : x.authKind === 'apiKey' ? (x.provider ? (zh ? `走 ${x.provider.split(' · ')[0]}` : `via ${x.provider.split(' · ')[0]}`) : 'API Key') : '');
  const moreItems = (x: Account, needPlan: boolean, at: { x: number; y: number }): MenuItem[] => [
    ...(x.authTrouble ? [{ key: 'relogin', label: zh ? '重新登录' : 'Sign in again', icon: HubIcon.login, onSelect: () => onSignIn(x) }] : []),
    ...cardItems(x),
    { key: 'sx', sep: true as const },
    ...(!x.preferred ? [{ key: 'prefer', label: zh ? '设为默认' : 'Make default', icon: HubIcon.starO, disabled: busy, onSelect: () => void onRun({ action: 'prefer', id: x.id }) }] : []),
    { key: 'console', label: zh ? '用这个账号开控制台' : 'Console with this account', icon: HubIcon.console, onSelect: () => openAgentConsole({ agent: a.id, configDir: x.configDir, action: 'new' }) },
    { key: 'rename', label: zh ? '改名 (只在 Mevrel 里)' : 'Rename (Mevrel only)', icon: HubIcon.settings, onSelect: () => setEditing(x.id) },
    ...(needPlan ? [{ key: 'plan', label: zh ? '选档位' : 'Pick plan', icon: HubIcon.star, onSelect: () => setPlanAt({ ...at, id: x.id }) }] : []),
    ...(!x.isDefault && !x.preferred ? [{ key: 'remove', label: zh ? '从列表移除' : 'Remove', hint: zh ? '不删目录' : 'keeps folder', icon: HubIcon.trash, danger: true, onSelect: async () => {
      const ok = await confirmAsync({
        title: zh ? `从列表移除「${accName(x)}」？` : `Remove ${accName(x)}?`,
        message: zh ? `只从 Mevrel 的账号列表里拿掉, ${tilde(x.configDir)} 目录和里面的登录都不动, 以后还能加回来。` : `Only removes it from Mevrel. ${tilde(x.configDir)} and its sign-in stay untouched.`,
        variant: 'danger', confirmLabel: zh ? '移除' : 'Remove', cancelLabel: zh ? '算了' : 'Cancel',
      });
      if (ok) void onRun({ action: 'remove', id: x.id });
    } }] : []),
  ];
  /* 11-28 设计稿: 一行一个号 —— 头像 · 名字 (默认带星) · 档位 · 走哪 / 目录 | 还剩多少 + 几点重置 | ›;
   *   悬停右边换成「设为默认 · ⋯」; 底下 派活用哪个号 + 登录方式 */
  const disp = accounts.find((x) => x.dispatch);
  const pref = accounts.find((x) => x.preferred);
  const who = VENDOR[a.id] === 'codex' ? 'ChatGPT' : VENDOR[a.id] === 'claude' ? 'Claude' : VENDOR[a.id] === 'antigravity' ? 'Google' : a.name;
  return (
    <section className="nx-ha3">
      <div className="nx-ha3-sec">
        <span>{zh ? '账号' : 'Accounts'}</span><em>{accounts.length}</em>
        <span className="nx-hub-sp" />
        <button type="button" className="nx-ha3-lnk" disabled={busy} onClick={(e) => { const r = (e.currentTarget as HTMLElement).getBoundingClientRect(); setAddAt({ x: r.right - 230, y: r.bottom + 6 }); }}>
          {HubIcon.plus}<span>{zh ? '添加' : 'Add'}</span>
        </button>
      </div>
      <div className="nx-ha3-plate">
      {pending && (
        <div className="nx-ha3-row is-pending">
          <Avatar name="…" size={28} />
          <div className="nx-ha3-who"><b>{zh ? '等你登录…' : 'Waiting for sign-in…'}</b><span>{tilde(pending)}</span></div>
          <div className="nx-ha3-end"><button type="button" className="nx-hb-btn2" onClick={onCancelPending}>{zh ? '不要了' : 'Cancel'}</button></div>
        </div>
      )}
      {accounts.filter((x) => x.configDir !== pending).map((x) => {
        const plan = x.authKind === 'apiKey' ? (zh ? 'Key' : 'Key') : planLabel(x);
        const needPlan = planOptions.length > 0 && x.loggedIn !== 'no' && x.authKind !== 'apiKey' && (!x.planKnown || x.planSource === 'user');
        const { quota, hint } = quotaOf(x);
        if (editing === x.id) {
          return (
            <div key={x.id} className="nx-ha3-row is-edit">
              <Avatar name={accName(x)} size={28} />
              <input className="nx-hp-rename" autoFocus defaultValue={x.label ?? ''} placeholder={x.email ?? short(x.configDir)} maxLength={40}
                onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') setEditing(null); }}
                onBlur={(e) => { const v = e.currentTarget.value.trim(); setEditing(null); if (v !== (x.label ?? '')) void onRun({ action: 'label', id: x.id, label: v }); }} />
            </div>
          );
        }
        const openMore = (r: DOMRect | { right: number; bottom: number }) => setCardMenu({ at: { x: r.right - 220, y: r.bottom + 6 }, items: moreItems(x, needPlan, { x: r.right - 220, y: r.bottom + 6 }) });
        const out = x.loggedIn === 'no';
        /* 副行 (稿: 「Free · 走 relay-h」「Key · ~/.codex-a6」): 档位 (走 Key 时订阅也登着就写订阅档位) · 走哪个渠道 / 没登录 / 目录 */
        const via = x.provider ? (zh ? `走 ${x.provider.split(' · ')[0]}` : `via ${x.provider.split(' · ')[0]}`) : null;
        const sub = [
          x.authKind === 'apiKey' ? ((x.alsoSubscription ? planLabel(x) : null)?.replace(/^.*key.*$/i, '') || 'Key') : plan,
          out || x.authTrouble ? authText(x) : via ?? tilde(x.configDir),
        ].filter(Boolean).join(' · ');
        return (
          <div key={x.id} role="button" tabIndex={0} className={`nx-ha3-row${out ? ' is-off' : ''}${x.id === cur?.id && accounts.length > 1 ? ' is-cur' : ''}`}
            onClick={() => onView(x)} onKeyDown={(e) => { if (e.key === 'Enter') onView(x); }}
            onContextMenu={(e) => { e.preventDefault(); openMore({ right: e.clientX + 220, bottom: e.clientY - 6 }); }}
            title={[accName(x), tilde(x.configDir), ...(quota?.detail ?? [])].join('\n')}>
            <Avatar name={accName(x)} size={28} />
            <div className="nx-ha3-who">
              <b><span>{accName(x)}</span>{x.preferred && <em className="nx-hp-star" title={zh ? '默认账号: Mevrel 启动 / 派活用它' : 'Default account'}>{HubIcon.star}</em>}</b>
              <span>{sub}</span>
            </div>
            <div className="nx-ha3-end">
              {out ? (
                <button type="button" className="nx-hb-btn2 is-pri" onClick={(e) => { e.stopPropagation(); onSignIn(x); watchAccount(x); }}>{zh ? '登录' : 'Sign in'}</button>
              ) : (<>
                <div className="nx-ha3-q">
                  {quota ? <b className={quota.tone === 'hot' ? 'is-bad' : quota.tone === 'warn' ? 'is-warn' : ''}>{quota.value}{quota.unit && <small>{quota.unit}</small>}</b> : <b className="is-no">—</b>}
                  <small>{quota ? quota.foot : hint}</small>
                </div>
                <div className="nx-ha3-acts">
                  {!x.preferred && <button type="button" className="nx-ha3-def" disabled={busy} onClick={(e) => { e.stopPropagation(); void onRun({ action: 'prefer', id: x.id }); }}>{zh ? '设为默认' : 'Make default'}</button>}
                  <button type="button" className="nx-hub-iconbtn" aria-haspopup="menu" title={zh ? '更多' : 'More'}
                    onClick={(e) => { e.stopPropagation(); openMore((e.currentTarget as HTMLElement).getBoundingClientRect()); }}>{HubIcon.more}</button>
                </div>
                <i className="nx-ha3-chev" aria-hidden><svg viewBox="0 0 12 12" width="10" height="10"><path d="M4.5 3 7.5 6l-3 3" /></svg></i>
              </>)}
            </div>
          </div>
        );
      })}
      </div>

      {/* 派活用哪个号: 多个号才给 (跟默认的可以不同) */}
      {multi && accounts.length > 1 && onDispatchAccount && (<>
        <div className="nx-ha3-sec"><span>{zh ? '派活账号' : 'Account for team tasks'}</span></div>
        <div className="nx-ha3-plate nx-hp-kv">
          <div className="nx-hp-q">
            <span>{zh ? '派活' : 'Tasks'}</span>
            <Picker isZh={zh} value={disp?.id ?? ''} onChange={(v) => onDispatchAccount(v || null)}
              options={[{ value: '', label: zh ? '跟默认账号' : 'Same as default', hint: pref ? shortName(pref) : undefined }, ...accounts.filter((x) => x.loggedIn !== 'no').map((x) => ({ value: x.id, label: accName(x), hint: planLabel(x) ?? undefined }))]} />
          </div>
        </div>
      </>)}

      {/* 登录方式 */}
      <div className="nx-ha3-sec"><span>{zh ? '登录' : 'Sign in'}</span></div>
      <div className="nx-ha3-plate nx-hp-rcl">
        {VENDOR[a.id] === 'codex' && cur && (
          <button type="button" className="nx-hp-rc is-ic" onClick={() => onSignIn(cur)}>
            <span>{HubIcon.login}{zh ? `在浏览器里授权 ${who} 账号` : `Sign in to ${who} in a browser`}</span>
            <em>›</em>
          </button>
        )}
        <button type="button" className="nx-hp-rc is-ic" onClick={onLogin}>
          <span>{HubIcon.term}{zh ? `在终端里登录 ${who} 账号` : `Sign in to ${who} in a terminal`}</span>
          <em className="mono">{a.login ?? ''}</em>
        </button>
        {onTab && VENDOR[a.id] === 'codex' && (
          <button type="button" className="nx-hp-rc is-ic" onClick={() => onTab('config')}>
            <span>{HubIcon.key}{zh ? '用 API Key / 第三方渠道' : 'Use an API key / provider'}</span>
            <em>›</em>
          </button>
        )}
      </div>
      {addAt && <ContextMenu at={addAt} items={addItems} onClose={() => setAddAt(null)} />}
      {cardMenu && <ContextMenu at={cardMenu.at} items={cardMenu.items} onClose={() => setCardMenu(null)} />}
      {planAt && <ContextMenu at={planAt} items={planOptions.map((p) => ({ key: p.id, label: p.label, onSelect: () => void onRun({ action: 'plan', id: planAt.id, planId: p.id }) }))} onClose={() => setPlanAt(null)} />}
    </section>
  );
};
/* ══ 配置: 常用 / 高级 (收起) / 本机清单 / 文件 / 改动记录 ═══════════════ */
const Config: React.FC<{ a: HubAgentStatus; zh: boolean; profile: Profile | null; onSet: (k: string, v: string) => void; onRestored: () => void }> = ({ a, zh, profile, onSet, onRestored }) => {
  const [adv, setAdv] = usePersistedState<boolean>(`hub:cfg-adv:${a.id}`, false, (v): v is boolean => typeof v === 'boolean');
  const [form, setForm] = React.useState<FormState | null>(null);
  const named = useClaudeModels(a.id === 'claude_code');
  if (!profile) return <div className="nx-hp-card"><i className="nx-hp-skel" /></div>;
  const providers = profile.lists.find((l) => l.id === 'providers')?.items ?? [];
  const mcp = async (req: { configDir: string; name: string; action: 'toggle' | 'remove' | 'upsert'; enabled?: boolean; kind?: 'provider' | 'mcp'; fields?: Record<string, unknown> }) => {
    const r = await (window as unknown as { neox?: { agentHubCodexMcp?: (q: typeof req) => Promise<{ ok: boolean; error?: string }> } }).neox?.agentHubCodexMcp?.(req);
    if (r && !r.ok && r.error && req.action !== 'upsert') dispatchOpFailed({ op: zh ? '改 config.toml' : 'Update config.toml', message: r.error });
    return r;
  };
  const common = profile.settings.filter((s) => !s.advanced);
  const advanced = profile.settings.filter((s) => s.advanced);
  const advSet = advanced.filter((s) => s.value != null).length;
  return (
    <div className="nx-hp-cfg">
      {a.id === 'deepseek_harness' && <DshConfigCard a={a} isZh={zh} className="nx-hp-card" />}
      {/* 11-28 设计稿: 常用 = 小灰标题 (右边配置文件路径 ↗) + 一块; 高级 = 折起来的一行 (几项 · 改过几项), 展开也是一块 */}
      {common.length > 0 && (<>
        <div className="nx-ha3-sec"><span>{zh ? '常用' : 'Common'}</span><span className="nx-hub-sp" />
          {profile.files[0] && <button type="button" className="nx-hp-cfg-path" title={profile.files[0].path} onClick={() => void api().surfaceOpenExternal?.(profile.files[0].path)}>{tilde(profile.files[0].path)} ↗</button>}</div>
        <section className="nx-ha3-plate nx-hp-cfg-plate">
          {(() => {
            const caps = modelCaps(profile, a.models ?? [], named, zh);
            const cur = profile.settings.find((x) => x.key === 'model')?.value ?? null;
            const profiles = profile.lists.find((l) => l.id === 'profiles')?.items ?? [];
            return common.map((s) => <SettingRow key={s.key} s={s} zh={zh} models={caps.options} allowedEfforts={caps.effortsFor(cur)} providers={providers} profiles={profiles} onSet={onSet} />);
          })()}
        </section>
      </>)}
      {advanced.length > 0 && (<>
        <button type="button" className={`nx-ha3-sec nx-hp-fold${adv ? ' is-open' : ''}`} onClick={() => setAdv(!adv)} aria-expanded={adv}>
          <svg className="nx-hp-caret" viewBox="0 0 12 12" width="10" height="10" aria-hidden><path d="M4.5 3 7.5 6l-3 3" /></svg>
          <b>{zh ? '高级' : 'Advanced'}</b>
          <em>{zh ? `${advanced.length} 项${advSet ? ` · 改过 ${advSet} 项` : ''}` : `${advanced.length} options${advSet ? ` · ${advSet} set` : ''}`}</em>
        </button>
        {adv && <section className="nx-ha3-plate nx-hp-cfg-plate nx-hp-cfg-adv">{advanced.map((s) => <SettingRow key={s.key} s={s} zh={zh} onSet={onSet} />)}</section>}
      </>)}
      {profile.lists.filter((l) => l.items.length > 0).length > 0 && (
        <section className="nx-hp-card">
          <header><b>{zh ? '本机清单' : 'On this machine'}</b></header>
          <div className="nx-hp-lists">
            {profile.lists.filter((l) => l.items.length > 0).map((l) => (
              <details key={l.id} className="nx-hp-list">
                <summary><span>{l.title}</span><em>{l.items.length}</em></summary>
                <div>{l.items.map((it) => (
                  <div key={it.name} className={`nx-hp-list-it${it.off ? ' is-off' : ''}`}>
                    {l.id === 'providers' && <ProviderBrandLogo presetId={/openai/i.test(it.name) ? 'openai' : /deepseek/i.test(it.name) ? 'deepseek' : 'custom'} size={14} />}
                    <b>{it.name}</b>{it.detail && <small>{it.detail}</small>}
                    {/* E-03 Codex MCP: 开关 + 删除 (删前确认, 删掉的原文留底) */}
                    {a.id === 'codex' && l.id === 'mcp' && (
                      <span className="nx-hp-list-acts">
                        <Switch on={!it.off} label={it.off ? (zh ? '已停用' : 'Disabled') : (zh ? '已启用' : 'Enabled')}
                          onChange={async (on) => { await mcp({ configDir: profile.configDir, name: it.name, action: 'toggle', enabled: on }); onRestored(); }} />
                        <button type="button" className="nx-hub-iconbtn is-danger" title={zh ? '从 config.toml 删掉' : 'Remove from config.toml'}
                          onClick={async () => {
                            const ok = await confirmAsync({ title: zh ? `删掉 MCP「${it.name}」？` : `Remove MCP ${it.name}?`, message: zh ? '从 config.toml 里删掉这一整段 (连它的 env)。删掉的原文会存一份在 ~/.neox/director/table-backups。' : 'Removes the whole [mcp_servers] block. A copy is kept in ~/.neox/director/table-backups.', variant: 'danger', confirmLabel: zh ? '删掉' : 'Remove', cancelLabel: zh ? '算了' : 'Cancel' });
                            if (ok) { await mcp({ configDir: profile.configDir, name: it.name, action: 'remove' }); onRestored(); }
                          }}>{HubIcon.trash}</button>
                      </span>
                    )}
                    {/* E-01 Codex 渠道: 编辑 / 删除 (正在用的那个不给删) */}
                    {a.id === 'codex' && l.id === 'providers' && (
                      <span className="nx-hp-list-acts">
                        <button type="button" className="nx-hub-iconbtn" title={zh ? '编辑' : 'Edit'} onClick={() => setForm({ kind: 'provider', name: it.name, edit: true, fields: it.fields ?? {} })}>
                          <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" aria-hidden><path d="M10.8 2.7 13.3 5.2 5.5 13H3v-2.5z" /></svg>
                        </button>
                        {profile.settings.find((s) => s.key === 'model_provider')?.value !== it.name && (
                          <button type="button" className="nx-hub-iconbtn is-danger" title={zh ? '从 config.toml 删掉' : 'Remove'}
                            onClick={async () => {
                              const ok = await confirmAsync({ title: zh ? `删掉渠道「${it.name}」？` : `Remove provider ${it.name}?`, message: zh ? '从 config.toml 里删掉这一段。原文会存一份在 ~/.neox/director/table-backups。' : 'Removes the [model_providers] block; a copy is kept.', variant: 'danger', confirmLabel: zh ? '删掉' : 'Remove', cancelLabel: zh ? '算了' : 'Cancel' });
                              if (ok) { await mcp({ configDir: profile.configDir, name: it.name, action: 'remove', kind: 'provider' }); onRestored(); }
                            }}>{HubIcon.trash}</button>
                        )}
                      </span>
                    )}
                  </div>
                ))}</div>
              </details>
            ))}
          </div>
          {a.id === 'codex' && (
            <div className="nx-hp-list-add">
              <button type="button" className="nx-hp-btn" onClick={() => setForm({ kind: 'provider', name: '', fields: { wire_api: 'responses' } })}>{HubIcon.plus}{zh ? '渠道' : 'Provider'}</button>
              <button type="button" className="nx-hp-btn" onClick={() => setForm({ kind: 'mcp', name: '', fields: {} })}>{HubIcon.plus}MCP</button>
            </div>
          )}
          {form && <TableForm form={form} zh={zh} onCancel={() => setForm(null)} onSave={async (name, fields) => {
            const r = await mcp({ configDir: profile.configDir, name, action: 'upsert', kind: form.kind, fields });
            if (r?.ok) { setForm(null); onRestored(); }
            return r?.error ?? null;
          }} />}
        </section>
      )}
      <section className="nx-hp-card">
        <header><b>{zh ? '文件' : 'Files'}</b></header>
        <div className="nx-hp-files">
          {profile.files.map((f) => (
            <button key={f.path} type="button" disabled={!f.exists} title={f.path} onClick={() => void api().surfaceOpenExternal?.(f.path)}>
              {HubIcon.file}<b>{f.label}</b><small>{f.exists ? tilde(f.path) : (zh ? '暂无' : 'Not created')}</small>
            </button>
          ))}
        </div>
      </section>
      <RawFile agent={a.id} configDir={profile.configDir} zh={zh} />
      <HubSettingsHistory key={profile.settings.map((s) => s.value ?? '').join('|')} agentId={a.id} isZh={zh} onRestored={onRestored}
        labels={Object.fromEntries(profile.settings.map((s) => [s.key, s.label]))} />
    </div>
  );
};

/* E-01 / E-03 新增 / 编辑一张表: 渠道 (名字 · 地址 · 密钥变量名 · 协议) / MCP (命令 + 参数 或 远程地址)。密钥本身不在这填 */
type FormState = { kind: 'provider' | 'mcp'; name: string; edit?: boolean; fields: Record<string, string> };
const TableForm: React.FC<{ form: FormState; zh: boolean; onCancel: () => void; onSave: (name: string, fields: Record<string, unknown>) => Promise<string | null> }> = ({ form, zh, onCancel, onSave }) => {
  const [name, setName] = React.useState(form.name);
  const [f, setF] = React.useState<Record<string, string>>(form.fields);
  const [err, setErr] = React.useState<string | null>(null);
  const [saving, setSaving] = React.useState(false);
  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement>) => setF((x) => ({ ...x, [k]: e.target.value }));
  const field = (k: string, label: string, ph: string, mono = true) => (
    <label className="nx-hp-form-f"><span>{label}</span><input className={`nx-hub-input${mono ? ' is-mono' : ''}`} value={f[k] ?? ''} placeholder={ph} spellCheck={false} onChange={set(k)} /></label>
  );
  const save = async () => {
    setSaving(true);
    const fields: Record<string, unknown> = { ...f };
    if (form.kind === 'mcp') fields.args = (f.args ?? '').split(/\s+/).filter(Boolean);
    const e = await onSave(name.trim(), fields);
    setSaving(false);
    setErr(e);
  };
  return (
    <div className="nx-hp-form" onKeyDown={(e) => { if (e.key === 'Escape') onCancel(); if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void save(); }}>
      <b>{form.edit ? (zh ? `编辑渠道 ${form.name}` : `Edit ${form.name}`) : form.kind === 'provider' ? (zh ? '新渠道' : 'New provider') : (zh ? '新 MCP' : 'New MCP')}</b>
      <label className="nx-hp-form-f"><span>{zh ? 'id' : 'id'}</span><input className="nx-hub-input is-mono" value={name} disabled={form.edit} autoFocus={!form.edit} placeholder={form.kind === 'provider' ? 'a6' : 'docs'} spellCheck={false} onChange={(e) => setName(e.target.value)} /></label>
      {form.kind === 'provider' ? (<>
        {field('display', zh ? '显示名' : 'Name', 'A6', false)}
        {field('base_url', zh ? '接口地址' : 'Base URL', 'https://api.example.com/v1')}
        {field('env_key', zh ? '密钥变量名' : 'Key env var', 'A6_API_KEY')}
        <label className="nx-hp-form-f"><span>{zh ? '协议' : 'Wire API'}</span><Seg value={f.wire_api ?? ''} options={[['responses', 'responses'], ['chat', 'chat']]} onChange={(v) => setF((x) => ({ ...x, wire_api: v }))} /></label>
      </>) : (<>
        {field('command', zh ? '命令' : 'Command', 'npx')}
        {field('args', zh ? '参数 (空格分开)' : 'Args (space separated)', '-y @upstash/context7-mcp')}
        {field('url', zh ? '或远程地址' : 'Or remote URL', 'https://mcp.example.com/sse')}
      </>)}
      {err && <em className="nx-hub-err-inline">{err}</em>}
      <div className="nx-hp-form-acts">
        <button type="button" className="nx-hp-btn" onClick={onCancel}>{zh ? '算了' : 'Cancel'}</button>
        <button type="button" className="nx-hp-btn is-pri" disabled={saving || !name.trim()} onClick={() => void save()}>{zh ? '写进 config.toml' : 'Save to config.toml'}</button>
      </div>
    </div>
  );
};

/* E-07 原始文件: 只读, 带行号, 键 / 值 / 注释 / 表头上色; 密钥主进程已打码; 一键在编辑器打开 */
const RawFile: React.FC<{ agent: string; configDir: string; zh: boolean }> = ({ agent, configDir, zh }) => {
  const [open, setOpen] = usePersistedState<boolean>(`hub:cfg-raw:${agent}`, false, (v): v is boolean => typeof v === 'boolean');
  const [raw, setRaw] = React.useState<{ file: string; text: string; truncated: boolean } | null>(null);
  React.useEffect(() => {
    if (!open) return;
    void (window as unknown as { neox?: { agentHubRawConfig?: (a: string, d: string) => Promise<typeof raw> } }).neox?.agentHubRawConfig?.(agent, configDir).then(setRaw);
  }, [open, agent, configDir]);
  const paint = (line: string): React.ReactNode => {
    if (/^\s*#/.test(line)) return <span className="is-cm">{line}</span>;
    if (/^\s*\[.*\]\s*$/.test(line)) return <span className="is-tb">{line}</span>;
    const m = /^(\s*"?[\w.-]+"?\s*)([:=])(.*)$/.exec(line);
    if (m) return <><span className="is-k">{m[1]}</span>{m[2]}<span className={/•••/.test(m[3]) ? 'is-red' : 'is-v'}>{m[3]}</span></>;
    return line;
  };
  return (
    <section className={`nx-hp-card nx-hp-adv${open ? ' is-open' : ''}`}>
      <button type="button" className="nx-hp-adv-hd" onClick={() => setOpen(!open)} aria-expanded={open}>
        <svg className="nx-hp-caret" viewBox="0 0 12 12" width="10" height="10" aria-hidden><path d="M4.5 3 7.5 6l-3 3" /></svg>
        <b>{zh ? '原始文件' : 'Raw file'}</b>
        <small>{zh ? '只读 · 密钥已打码' : 'Read-only · secrets masked'}</small>
        <span className="nx-hub-sp" />
        {open && raw?.file && <span className="nx-hp-link" role="button" tabIndex={0} onClick={(e) => { e.stopPropagation(); void api().surfaceOpenExternal?.(raw.file); }}>{HubIcon.file}{zh ? '在编辑器打开' : 'Open in editor'}</span>}
      </button>
      {open && (raw ? (
        raw.text ? (
          <pre className="nx-hp-raw">{raw.text.split('\n').map((l, i) => <div key={i}><i>{i + 1}</i><span>{paint(l)}</span></div>)}{raw.truncated && <div className="is-more">{zh ? '… 文件太长, 只显示开头 64 KB' : '… truncated at 64 KB'}</div>}</pre>
        ) : <HubEmpty art="files" compact text={zh ? '文件不存在' : 'File does not exist yet'} />
      ) : <i className="nx-hp-skel" />)}
    </section>
  );
};

/* ══ 网络: 出口 (跟系统 / 直连 / 代理) · 测 IP + 测速 · 防护 ══════════════ */
/* F-07 常见的订阅出口国家; 别的直接手填两位国家码 */
const EXPECT_COUNTRIES = ['US', 'JP', 'SG', 'HK', 'TW', 'KR', 'GB', 'DE', 'CA', 'AU'] as const;
const COUNTRY_ZH: Record<string, string> = {
  US: '美国', JP: '日本', SG: '新加坡', HK: '香港', TW: '台湾', KR: '韩国', GB: '英国', DE: '德国', CA: '加拿大', AU: '澳大利亚',
  CN: '中国大陆', IN: '印度', MO: '澳门', RU: '俄罗斯', KP: '朝鲜', IR: '伊朗', SY: '叙利亚', CU: '古巴', BY: '白俄罗斯', VN: '越南', TH: '泰国', MY: '马来西亚', ID: '印尼', PH: '菲律宾', FR: '法国', NL: '荷兰',
};
/* L-06 禁止出口地区可选的 (常见的; 别的手填两位码) */
const DENY_CHOICES = ['CN', 'HK', 'MO', 'SG', 'IN', 'RU', 'VN', 'TH', 'MY', 'ID', 'KR', 'JP', 'TW'] as const;
const countryName = (c: string, zh: boolean) => (zh ? COUNTRY_ZH[c] ?? c : c);
const NAME_OF: Record<string, string> = { codex: 'Codex', claude_code: 'Claude Code', antigravity: 'Antigravity', agy: 'Antigravity', kimi_code: 'Kimi Code', opencode: 'OpenCode', pi: 'Pi', deepseek_harness: 'DeepSeek Harness', zcode: 'ZCode', workbuddy: 'WorkBuddy' };
/* L-05 拦截原因的短说法 */
const WHY_ZH: Record<GateBlockLog['why'], string> = { network: '不是常用网络', country: '不是期望国家', ip: '出口 IP 变了', deny: '禁止地区' };

const Network: React.FC<{ a: HubAgentStatus; zh: boolean; onChange: (p: HubSettings) => void }> = ({ a, zh, onChange }) => {
  /* A-07 最近一次测试结果记住, 回来直接看到 (标几分钟前; 超过 10 分钟变淡, 提示再测) */
  const [probe, setProbe] = usePersistedState<Probe | null>(`hub:probe:${a.id}`, null, (v): v is Probe | null => v === null || (!!v && typeof v === 'object' && Array.isArray((v as Probe).hops)));
  const stale = !!probe && Date.now() - probe.at > 10 * 60_000;
  const [probing, setProbing] = React.useState(false);
  const [nets, setNets] = React.useState<Nets | null>(null);
  const [editing, setEditing] = React.useState(false);
  const [err, setErr] = React.useState<null | 'format' | 'dead' | 'denied'>(null);
  const [deniedVia, setDeniedVia] = React.useState<string | null>(null);
  const [checking, setChecking] = React.useState(false);
  /* L-04 锁定出口 IP: 打开时用 10 分钟内测过的 IP, 没有就先测一次; 测不出不锁 */
  const [locking, setLocking] = React.useState(false);
  const [lockErr, setLockErr] = React.useState<string | null>(null);
  const toggleLock = async (on: boolean) => {
    setLockErr(null);
    if (!on) { onChange({ lockIp: '' }); return; }
    setLocking(true);
    try {
      let p = probe && Date.now() - probe.at < 10 * 60_000 ? probe : null;
      if (!p?.ip) { p = (await api().agentHubNetProbe?.(a.id)) ?? null; if (p) setProbe(p); }
      if (!p?.ip) { setLockErr(zh ? '测不出出口 IP, 没锁上' : 'Could not read the exit IP'); return; }
      onChange({ lockIp: p.ip });
    } finally { setLocking(false); }
  };
  const mode = editing ? 'custom' : (a.settings.proxyMode ?? 'system');
  /* F-02 填完先测一次: 拿到出口或任一接口通了才保存, 不通红字提示、不保存 */
  const commitProxy = async (u: string) => {
    if (!u) { setEditing(false); setErr(null); return; }
    if (!/^(https?|socks5h?|socks4):\/\/([^@\s/]+@)?[^\s:/]+:\d{1,5}\/?$/i.test(u)) { setErr('format'); return; }
    if (u === a.settings.proxyUrl) { setErr(null); setEditing(false); return; }
    setErr(null); setChecking(true);
    try {
      const r = await api().agentHubNetProbe?.(a.id, u);
      /* L-06 这个代理从禁止地区出去: 一个接口都没连, 也不保存 */
      if (r?.denied) { setErr('denied'); setDeniedVia(r.denied); return; }
      if (!r || (!r.ip && !r.hops.some((h) => h.ok))) { setErr('dead'); return; }
      setEditing(false); onChange({ proxyMode: 'custom', proxyUrl: u }); setProbe(r);
    } finally { setChecking(false); }
  };
  const run = React.useCallback(async () => { setProbing(true); try { setProbe((await api().agentHubNetProbe?.(a.id)) ?? null); } finally { setProbing(false); } }, [a.id]);
  React.useEffect(() => { void api().directorNetworks?.().then(setNets); }, []);
  const netAct = async (req: { action: 'trust' | 'remove' | 'enable' | 'rename' | 'deny'; id?: string; enabled?: boolean; name?: string; countries?: string[] }) => setNets((await api().directorNetworks?.(req)) ?? nets);
  const deny = nets?.denyCountries ?? [];
  const setDeny = (list: string[]) => void netAct({ action: 'deny', countries: list });
  const [renaming, setRenaming] = React.useState<string | null>(null);
  /* N-02 合规体检: 本机有没有把调用改道 / 凭据谁都能读 —— 跟闸放一张卡上 */
  const [comp, setComp] = React.useState<ComplianceFinding[] | null>(null);
  const [fixing, setFixing] = React.useState(false);
  React.useEffect(() => {
    if (!COMPLIANCE_AGENTS.has(a.id)) { setComp(null); return; }
    let live = true;
    void api().agentHubCompliance?.(a.id).then((r) => { if (live) setComp(r ?? []); });
    return () => { live = false; };
  }, [a.id]);
  const fixComp = async (id: string) => {
    setFixing(true);
    try { setComp((await api().agentHubCompliance?.(a.id, id)) ?? comp); } finally { setFixing(false); }
  };
  return (
    <div className="nx-hp-net">
      {/* L-05 闸的状态: 一眼看出现在安不安全 (出口 / 是否常用 / 禁止地区 / 最近一次拦截) */}
      {(() => {
        /* 11-26 用户「加点插画、多 tag 信息、IP 评分, 布局组件定制, 给用户快捷」: 左插画 · 中结论 + 标签 + 快捷 · 右安全分环 */
        const lastBlock = nets?.recentBlocks?.[0];
        const g = gateScore({
          guardOn: nets ? nets.enabled : null, trusted: nets?.currentTrusted ?? null, denied: probe?.denied ?? null,
          country: probe?.country ?? null, expectCountry: a.settings.expectCountry, ip: probe?.ip ?? null, lockIp: a.settings.lockIp,
          hops: probe ? probe.hops : null, testedAt: probe?.at ?? null,
        }, zh);
        /* 11-28 晚: 一次都没测过时原来写「出口正常 · 还没测出口」自相矛盾 —— 没测就说没测 */
        const title = g.veto ?? (!probe ? (zh ? '未检测' : 'Not tested yet') : g.level === 'safe' ? (zh ? '出口安全' : 'Exit is safe') : g.level === 'ok' ? (zh ? '出口正常' : 'Exit looks fine') : (zh ? '有风险, 建议处理' : 'Needs attention'));
        /* 11-28 设计稿: 一张结论卡 —— 国家方片 · 结论 · IP · 国家 / 机房 / 几天前测 | 再测; 下面两个接口的耗时 ± 抖动; 只摆要处理的标签和快捷 */
        return (
          <section className={`nx-hp-net-card is-${g.level}${stale ? ' is-stale' : ''}`}>
            <div className="nx-hp-net-h">
              <span className="nx-hp-net-flag" title={[
                zh ? '出口安全分 (只用本机信息算)' : 'Exit safety score (local facts only)', `${g.score}`,
                g.tags.filter((t) => t.key !== 'veto').map((t) => t.label).join(' · '),
                comp && comp.length === 0 ? (zh ? '调用合规: 本机没发现账号池、无鉴权代理、模型改名或谁都能读的凭据' : 'Compliant: official calls only') : '',
              ].filter(Boolean).join('\n')}>{probe?.country ?? '—'}</span>
              <div className="nx-hp-net-t">
                <b>{title}</b>
                {probe?.ip && <span className="mono">{probe.ip}</span>}
                <small>{probe ? [probe.country ? countryName(probe.country, zh) : null, probe.colo, probe.proxy ? `${zh ? '经' : 'via'} ${probe.proxy}` : null, zh ? `${ago(probe.at, zh)}测` : `tested ${ago(probe.at, zh)}`].filter(Boolean).join(' · ') : (zh ? '检测当前出口' : 'Test to see where traffic exits')}</small>
              </div>
              <span className="nx-hub-sp" />
              <button type="button" className={`nx-hb-btn2${probing ? ' is-busy' : ''}`} disabled={probing} onClick={() => void run()}>{HubIcon.resume}{probing ? (zh ? '测试中…' : 'Testing…') : probe ? (zh ? '再测' : 'Retest') : (zh ? '检测' : 'Test')}</button>
            </div>
            {/* L-06 出口在禁止地区: 测速到此为止, 一个接口都没连 */}
            {probe?.denied && (
              <div className="nx-hp-denied">
                {HubIcon.shield}
                <span>{zh ? `出口在禁止地区 (${probe.denied === '??' ? '测不出国家' : countryName(probe.denied, zh)}), 没有连 ${a.id === 'claude_code' ? 'Anthropic' : a.id === 'antigravity' ? 'Google' : 'OpenAI'} 的接口; 派活和控制台也一样不会连。换一个出口再测。` : `Exit is in a blocked region — no provider endpoints were contacted.`}</span>
              </div>
            )}
            {probe && probe.hops.length > 0 && (
              <div className="nx-hp-net-hops">
                {probe.hops.map((h) => (
                  <div key={h.host} className={h.ok ? '' : 'is-bad'} title={h.ok ? [`TCP ${h.connectMs ?? '—'}ms · TLS ${h.tlsMs ?? '—'}ms · HTTP ${h.status}`, h.runs && h.runs > 1 ? (zh ? `测 ${h.runs} 次取中位数${h.okRuns !== h.runs ? `, 通了 ${h.okRuns} 次` : ''}` : `median of ${h.runs}${h.okRuns !== h.runs ? `, ${h.okRuns} ok` : ''}`) : null].filter(Boolean).join('\n') : h.error}>
                    <span className="mono">{h.host}</span>
                    <b>{h.ok ? <>{h.ms ?? '—'}<small>ms</small></> : (zh ? '不通' : 'Fail')}</b>
                    {h.ok && typeof h.jitterMs === 'number' && <em className={h.jitterMs > 400 ? 'is-warn' : ''}>±{h.jitterMs}</em>}
                  </div>
                ))}
              </div>
            )}
            <div className="nx-hp-net-more">
              <div className="nx-hp-gate-tags">
                {/* 11-28 减字: 没问题的 (防护开 / 常用网络 / 调用合规 …) 不再一颗颗摆, 只摆要处理的; 全部在安全分环的悬停里 */}
                {g.tags.filter((t) => t.key !== 'veto' && (t.tone === 'warn' || t.tone === 'bad')).map((t) => <span key={t.key} className={`nx-hp-gtag is-${t.tone}`}>{t.label}</span>)}
                {comp?.map((f) => <span key={f.id} className={`nx-hp-gtag is-${f.tone}`} title={zh ? f.detail.zh : f.detail.en}>{zh ? f.label.zh : f.label.en}</span>)}
              </div>
              {lastBlock && (
                <small className="nx-hp-gate-last" title={new Date(lastBlock.at).toLocaleString()}>
                  {zh ? `最近拦截 · ${NAME_OF[lastBlock.agentId] ?? lastBlock.agentId} · ${WHY_ZH[lastBlock.why]} (${lastBlock.detail}) · ${ago(lastBlock.at, zh)}`
                    : `Last block · ${lastBlock.agentId} · ${lastBlock.why} · ${ago(lastBlock.at, zh)}`}
                </small>
              )}
              {/* 快捷: 只给现在用得上的 (再测在右上) */}
              {(nets?.currentTrusted === false || comp?.some((f) => f.fixable)) && (
                <div className="nx-hp-gate-acts">
                  {nets?.currentTrusted === false && (
                    <button type="button" className="nx-hp-gact" onClick={() => void netAct({ action: 'trust' })}>{HubIcon.plus}{zh ? '记为常用网络' : 'Trust this network'}</button>
                  )}
                  {comp?.filter((f) => f.fixable).map((f) => (
                    <button key={f.id} type="button" className="nx-hp-gact" disabled={fixing} title={zh ? f.detail.zh : f.detail.en} onClick={() => void fixComp(f.id)}>{HubIcon.key}{zh ? '收紧权限' : 'Lock down files'}</button>
                  ))}
                </div>
              )}
            </div>
          </section>
        );
      })()}
      {/* 11-28 设计稿: 出口 / 只从 / 锁 IP 三行 (名字 | 控件), 不再是一张带标题的卡 */}
      <section className="nx-ha3-plate nx-hp-kv nx-hp-net-kv">
        <div className="nx-hp-q">
          <span>{zh ? '出口' : 'Exit'}</span>
          <Seg value={mode} options={[['system', zh ? '跟系统' : 'System'], ['direct', zh ? '直连' : 'Direct'], ['custom', zh ? '代理' : 'Proxy']]}
            onChange={(k) => { if (k === 'custom' && !a.settings.proxyUrl) setEditing(true); else { setEditing(false); onChange({ proxyMode: k as 'system' | 'direct' | 'custom' }); } }} />
        </div>
        {(mode === 'custom') && (
          <div className="nx-hp-proxy">
            <TextField mono autoFocus={editing} value={a.settings.proxyUrl} placeholder="http://127.0.0.1:7890 · socks5://…"
              onCommit={(u) => void commitProxy(u)} />
            {checking && <em className="nx-hp-proxy-chk"><Spinner />{zh ? '检测连通性…' : 'Checking…'}</em>}
            {err === 'format' && <em className="nx-hub-err-inline">{zh ? '要写全：协议://主机:端口' : 'Use scheme://host:port'}</em>}
            {err === 'dead' && <em className="nx-hub-err-inline">{zh ? '这个代理连不上, 没保存' : 'Proxy unreachable — not saved'}</em>}
            {err === 'denied' && <em className="nx-hub-err-inline">{zh ? `这个代理从${deniedVia === '??' ? '测不出的地区' : ` ${countryName(deniedVia ?? '', zh)} `}出去, 在禁止名单里, 没保存` : `Exits via a blocked region (${deniedVia}) — not saved`}</em>}
          </div>
        )}
        {/* F-07 只从这个国家出去 (比常用网络更严): 不符直接挡; 开源版不联网查出口, 不给这一项 */}
        {nets?.egressAware !== false && (
          <div className="nx-hp-q">
            <span title={zh ? '限定出口国家，不符则拦截' : 'Block runs unless the exit is in this country'}>{zh ? '只从' : 'Only via'}</span>
            <Picker isZh={zh} custom value={a.settings.expectCountry ?? ''} placeholder={zh ? '不限国家' : 'Any country'}
              options={[{ value: '', label: zh ? '不限国家' : 'Any country' }, ...EXPECT_COUNTRIES.map((c) => ({ value: c, label: `${c} · ${zh ? COUNTRY_ZH[c] : c}` }))]}
              onChange={(v) => { const c = v.trim().toUpperCase(); if (c === '' || /^[A-Z]{2}$/.test(c)) onChange({ expectCountry: c }); }} />
            {a.settings.expectCountry && probe?.country && probe.country.toUpperCase() !== a.settings.expectCountry && (
              <em className="nx-hub-err-inline">{zh ? `上次测是 ${probe.country}, 现在派活会被挡下` : `Last test: ${probe.country} — runs will be blocked`}</em>
            )}
          </div>
        )}
        {/* L-04 锁定出口 IP (最严): 打开 = 锁在现在测到的 IP 上, 换了派活 / 控制台都挡; 开源版不联网查出口, 不给 */}
        {nets?.egressAware !== false && (
          <div className="nx-hp-q">
            <span title={zh ? '锁在现在测到的 IP 上, 换了派活 / 控制台都挡' : 'Lock to the current exit IP'}>{zh ? '锁 IP' : 'Lock IP'}</span>
            <Switch on={!!a.settings.lockIp} disabled={locking} label={zh ? '锁定出口 IP' : 'Lock exit IP'} onChange={(on) => void toggleLock(on)} />
            {a.settings.lockIp ? <code className="nx-hp-lockip">{a.settings.lockIp}</code> : <small className="nx-hp-net-note">{zh ? '换了 IP 就先停下' : 'Pause if the IP changes'}</small>}
            {a.settings.lockIp && probe?.ip && probe.ip !== a.settings.lockIp && (
              <em className="nx-hub-err-inline">{zh ? `上次测是 ${probe.ip}, 现在会被挡下` : `Last test: ${probe.ip} — will be blocked`}</em>
            )}
            {lockErr && <em className="nx-hub-err-inline">{lockErr}</em>}
          </div>
        )}
      </section>

      {/* 接口 / API Key (DSH 等自带 API 配置的 Agent; 账号页「填 Key / 改 Key」会跳到这里) */}
      {a.api && (<>
        <div className="nx-ha3-sec"><span>{zh ? '接口' : 'API'}</span></div>
        <section className="nx-ha3-plate nx-hp-kv nx-hp-net-kv">
          <div className="nx-hp-q">
            <span>{zh ? '地址' : 'Base URL'}</span>
            <TextField mono value={a.settings.apiBaseUrl} placeholder={a.id === 'deepseek_harness' ? 'https://api.deepseek.com' : 'https://api.anthropic.com'} onCommit={(apiBaseUrl) => onChange({ apiBaseUrl })} />
          </div>
          <div className="nx-hp-q">
            <span>{zh ? '密钥' : 'API key'}</span>
            <span className="nx-hub-key">
              <TextField mono secret value="" placeholder={a.apiKeySet ? (zh ? '已保存 · 输入新的会替换' : 'Saved · type to replace') : (zh ? '粘贴 API Key' : 'Paste API key')} onCommit={(apiKey) => { if (apiKey) onChange({ apiKey }); }} />
              {a.apiKeySet && <button type="button" className="nx-hub-btn" onClick={() => onChange({ apiKey: '' })}>{zh ? '清除' : 'Clear'}</button>}
            </span>
          </div>
        </section>
      </>)}
      {(a.id === 'zcode' || a.id === 'opencode') && (<>
        <div className="nx-ha3-sec"><span>{zh ? '额度来源' : 'Quota source'}</span></div>
        <section className="nx-ha3-plate nx-hp-kv nx-hp-net-kv">
          <div className="nx-hp-q">
            <span>{a.id === 'zcode' ? (zh ? 'Coding Plan Key' : 'Coding plan key') : (zh ? 'Console Cookie' : 'Console cookie')}</span>
            <span className="nx-hub-key">
              <TextField mono secret value="" placeholder={a.quotaKeySet ? (zh ? '已保存 · 输入新的会替换' : 'Saved · type to replace') : (a.id === 'zcode' ? (zh ? '粘 GLM Coding Plan Key（不用开 ZCode 客户端）' : 'Paste a GLM Coding Plan key') : (zh ? '整串 Cookie（含 __Host-console_session）' : 'Full cookie incl. __Host-console_session'))} onCommit={(quotaKey) => { if (quotaKey) onChange({ quotaKey }); }} />
              {a.quotaKeySet && <button type="button" className="nx-hub-btn" onClick={() => onChange({ quotaKey: '' })}>{zh ? '清除' : 'Clear'}</button>}
            </span>
          </div>
          {a.id === 'zcode' && (
            <div className="nx-hp-q">
              <span>{zh ? '区域' : 'Region'}</span>
              <Seg value={a.settings.quotaRegion ?? 'global'} options={[['global', 'Z.AI'], ['cn', 'BigModel']]} onChange={(v) => onChange({ quotaRegion: v as 'global' | 'cn' })} />
            </div>
          )}
        </section>
      </>)}

      {/* Claude Code 现查额度开关已移除，避免调 Anthropic 用量接口 */}

      {/* 网络防护: 小灰标题 + 开关; 常用网络一行一个 (当前那个标出来), 悬停给改名 / 移除 */}
      <div className="nx-ha3-sec">
        <span title={nets?.egressAware === false
          /* F-06 开源版: 不联网查出口, 只认本机网络 */
          ? (zh ? '订阅账号换网络容易被风控: 打开后, 不是下面这些常用网络 (按本机 Wi-Fi / 网关认, 不联网查出口) 时派活会先停下等你确认。' : 'Runs pause for confirmation on networks not listed below (matched by local Wi-Fi / gateway; no egress lookup).')
          : (zh ? '订阅账号换出口容易被风控: 打开后, 不是下面这些常用网络时派活会先停下等你确认。' : 'Runs pause for confirmation when the network is not one of these.')}>{zh ? '网络防护' : 'Network guard'}</span>
        <span className="nx-hub-sp" />
        {nets && <Switch on={nets.enabled} onChange={(v) => void netAct({ action: 'enable', enabled: v })} label={zh ? '网络防护' : 'Network guard'} />}
      </div>
      <section className="nx-ha3-plate nx-hp-net-guard">
        {nets?.trusted.length === 0 && <div className="nx-hp-net-none">{zh ? '暂无常用网络' : 'No trusted networks yet'}</div>}
        {nets?.trusted.map((t) => (
          <div key={t.id} className="nx-hp-trust">
            <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" aria-hidden><path d="M2 6.5a9 9 0 0 1 12 0M4.2 9a5.6 5.6 0 0 1 7.6 0M6.5 11.4a2.3 2.3 0 0 1 3 0" /></svg>
            {renaming === t.id ? (
              /* F-05 改名: 回车 / 失焦保存, Esc 取消, 清空 = 用回自动的名字 */
              <input className="nx-hp-rename" autoFocus defaultValue={t.name ?? ''} placeholder={zh ? `家 / 公司 · ${t.label}` : `Home / Office · ${t.label}`} maxLength={24}
                onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { e.currentTarget.dataset.cancel = '1'; e.currentTarget.blur(); } }}
                onBlur={(e) => { const v = e.currentTarget.value.trim(); const cancel = e.currentTarget.dataset.cancel === '1'; setRenaming(null); if (!cancel && v !== (t.name ?? '')) void netAct({ action: 'rename', id: t.id, name: v }); }} />
            ) : (
              <b className="nx-hp-trust-name" title={t.name ? t.label : undefined}>
                {t.name ?? t.label}
                {t.name && <small>{t.label}</small>}
                <button type="button" className="nx-hp-pen" title={zh ? '改个名字 (家 / 公司)' : 'Rename'} onClick={() => setRenaming(t.id)}>
                  <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden><path d="M10.8 2.7 13.3 5.2 5.5 13H3v-2.5z" /></svg>
                </button>
              </b>
            )}
            {nets.currentTrusted && t.lastSeenAt === Math.max(...nets.trusted.map((y) => y.lastSeenAt)) && <i className="nx-hp-cur2">{zh ? '当前' : 'Current'}</i>}
            <span className="nx-hub-sp" />
            <em className="nx-hp-trust-at">{ago(t.lastSeenAt, zh)}</em>
            <button type="button" className="nx-hub-iconbtn is-danger nx-hp-trust-rm" title={zh ? '移除' : 'Remove'} onClick={() => void netAct({ action: 'remove', id: t.id })}>{HubIcon.trash}</button>
          </div>
        ))}
        {nets && nets.currentTrusted === false && (
          <button type="button" className="nx-hp-rc is-ic nx-hp-net-add" onClick={() => void netAct({ action: 'trust' })}><span>{HubIcon.plus}{zh ? '把当前网络记为常用' : 'Trust current network'}</span></button>
        )}
      </section>
      {/* L-06 禁止出口地区 (全局, 每家都管; 防护开关关着也照样管): 出口在这些地方一律不连 —— 派活 / 控制台 / 测速 / 额度 */}
      {nets?.egressAware !== false && (<>
          <div className="nx-ha3-sec"><span title={zh ? '出口在这些地方时不连任何接口 (派活、控制台、测速、额度都不去); 测不出国家时也不连' : 'Nothing connects when the exit is in one of these regions'}>{zh ? '禁止出口地区' : 'Blocked regions'}</span></div>
          <div className="nx-hp-deny">
            <div className="nx-hp-deny-chips">
              {deny.map((c) => (
                <span key={c} className="nx-hp-deny-chip">
                  {countryName(c, zh)}<small>{c}</small>
                  <button type="button" aria-label={zh ? `去掉 ${c}` : `Remove ${c}`} onClick={() => setDeny(deny.filter((x) => x !== c))}>
                    <svg viewBox="0 0 12 12" width="9" height="9" aria-hidden><path d="m3 3 6 6M9 3 3 9" /></svg>
                  </button>
                </span>
              ))}
              <div className="nx-hp-deny-add">
                <Picker isZh={zh} custom value="" placeholder={zh ? '+ 添加' : '+ Add'}
                  options={[{ value: '', label: zh ? '+ 添加' : '+ Add' }, ...DENY_CHOICES.filter((c) => !deny.includes(c)).map((c) => ({ value: c, label: countryName(c, zh), hint: c }))]}
                  onChange={(v) => { const c = v.trim().toUpperCase(); if (/^[A-Z]{2}$/.test(c) && !deny.includes(c)) setDeny([...deny, c]); }} />
              </div>
            </div>
          </div>
      </>)}
    </div>
  );
};

/* ══ 调用: Neox 派活时怎么用它 ═══════════════════════════════════════ */
const Dispatch: React.FC<{
  a: HubAgentStatus; zh: boolean; onChange: (p: HubSettings) => void; models: string[];
  /** G-03 多账号的家才给; 空 = 不显示「派活用的账号」 */
  accounts: Account[]; onDispatchAccount: (id: string | null) => void;
}> = ({ a, zh, onChange, models, accounts, onDispatchAccount }) => {
  const s = a.settings;
  const cap = s.maxSessions ?? 0;
  /* G-06 最近 10 次派活 */
  const [runs, setRuns] = React.useState<RecentRun[] | null>(null);
  React.useEffect(() => { void api().agentHubRecentRuns?.(a.id).then((r) => setRuns(r ?? [])).catch(() => setRuns([])); }, [a.id]);
  /* 11-28 设计稿: 一块 名字 | 控件 (参与派活 · 同时最多 · 每小时 · 每天 · 超时 · 默认模型 …), 下面最近派活一行一条;
   *   派活用哪个号挪到账号页 (多号才有) */
  const d0 = new Date(); d0.setHours(0, 0, 0, 0);
  const today = runs?.filter((r) => r.at >= d0.getTime()).length ?? 0;
  const per = a.accountBadge && a.accountBadge.count > 1 ? (zh ? '每个账号' : 'per account') : '';
  return (
    <div className="nx-hp-disp">
      <section className="nx-ha3-plate nx-hp-kv nx-hp-disp-kv">
        <div className="nx-hp-q">
          <span title={zh ? '关掉后 Mevrel 不会把任务交给它' : 'Mevrel won’t hand it tasks when off'}>{zh ? '参与派活' : 'Take tasks'}</span>
          <Switch on={s.enabled !== false} onChange={(v) => onChange({ enabled: v })} label={zh ? '参与派活' : 'Take team tasks'} />
          <span className="nx-hub-sp" />
          {runs && <small className="nx-hp-net-note">{zh ? `今天派了 ${today} 次` : `${today} today`}</small>}
        </div>
        <div className="nx-hp-q">
          <span title={[zh ? '到上限的派活排队等空位, 不会失败' : 'Extra tasks queue for a free slot', per].filter(Boolean).join(' · ')}>{zh ? '同时最多' : 'At once'}</span>
          {/* 不限传 0 (不传 undefined: 过 IPC 会被丢掉, 主进程就不知道要放排队的) */}
          <Seg value={String(cap)} options={[0, 1, 2, 3, 4, 6].map((n): [string, string] => [String(n), n === 0 ? (zh ? '不限' : 'Any') : String(n)])} onChange={(v) => onChange({ maxSessions: Number(v) } as HubSettings)} />
        </div>
        {/* G-04 次数上限 (防风控, 到数挡下) / G-05 超时 —— 传 0 = 不限 / 默认 (undefined 过 IPC 会丢); E-02 订阅账号没设过 = 保守默认 20 / 200 */}
        <div className="nx-hp-q">
          <span title={[zh ? '最近 1 小时内最多派几次, 到数挡下' : 'Max dispatches in any hour', per].filter(Boolean).join(' · ')}>{zh ? '每小时' : 'Per hour'}</span>
          <Seg value={String(s.maxPerHour ?? (a.account.kind === 'subscription' ? 20 : 0))} options={[['0', zh ? '不限' : 'Any'], ['5', '5'], ['10', '10'], ['20', '20'], ['50', '50']]}
            onChange={(v) => onChange({ maxPerHour: Number(v) } as HubSettings)} />
        </div>
        <div className="nx-hp-q">
          <span title={[zh ? '最近 24 小时内最多派几次' : 'Max dispatches in any 24h', per].filter(Boolean).join(' · ')}>{zh ? '每天' : 'Per day'}</span>
          <Seg value={String(s.maxPerDay ?? (a.account.kind === 'subscription' ? 200 : 0))} options={[['0', zh ? '不限' : 'Any'], ['30', '30'], ['60', '60'], ['100', '100'], ['200', '200']]}
            onChange={(v) => onChange({ maxPerDay: Number(v) } as HubSettings)} />
        </div>
        <div className="nx-hp-q">
          <span title={zh ? '单次运行超时后中止' : 'Stop a task after this long'}>{zh ? '超时' : 'Timeout'}</span>
          <Seg value={String(s.timeoutMin ?? 0)} options={[['10', zh ? '10 分' : '10m'], ['0', zh ? '30 分' : '30m'], ['60', zh ? '1 时' : '1h'], ['120', zh ? '2 时' : '2h']]}
            onChange={(v) => onChange({ timeoutMin: Number(v) } as HubSettings)} />
        </div>
        <div className="nx-hp-q">
          <span>{zh ? '默认模型' : 'Model'}</span>
          <Picker mono isZh={zh} custom value={s.model ?? ''} options={[{ value: '', label: zh ? '使用自身配置' : 'Its own default', hint: a.ownModel }, ...models.map((m) => ({ value: m, label: m }))]} onChange={(model) => onChange({ model })} />
        </div>
        {(a.efforts?.length ?? 0) > 0 && (
          <div className="nx-hp-q">
            <span>{zh ? '推理' : 'Effort'}</span>
            <Seg value={s.effort ?? ''} options={[['', zh ? '默认' : 'Default'], ...(a.efforts ?? []).map((e): [string, string] => [e, zh ? OPTION_ZH[e] ?? e : e])]} onChange={(effort) => onChange({ effort })} />
          </div>
        )}
        <div className="nx-hp-q">
          <span>{zh ? '工作区' : 'Workspace'}</span>
          <Seg value={s.isolation ?? 'worktree'} options={[['worktree', zh ? '独立副本' : 'Own worktree'], ['workspace', zh ? '当前目录' : 'Current folder']]} onChange={(v) => onChange({ isolation: v as 'worktree' | 'workspace' })} />
        </div>
        <div className="nx-hp-q">
          <span>{zh ? '权限' : 'Access'}</span>
          <Seg value={s.permission ?? ''} options={[['', zh ? '跟会话' : 'Session'], ['readonly', zh ? '只读' : 'Read-only'], ['workspace', zh ? '工作区内' : 'Workspace'], ['full', zh ? '全自动' : 'Full auto']]} onChange={(v) => onChange({ permission: (v || '') as HubSettings['permission'] })} />
        </div>
      </section>
      {runs && runs.length > 0 && (<>
        <div className="nx-ha3-sec"><span>{zh ? '最近派活' : 'Recent tasks'}</span></div>
        <div className="nx-ha3-plate nx-hp-dpl">
          {runs.map((r) => {
            const go = r.sessionId ? () => window.dispatchEvent(new CustomEvent('neox:select-session', { detail: { sessionId: r.sessionId } })) : undefined;
            /* 11-28 晚: 老记录没存任务文本时原来直接写模型名 (「deepseek-v4.1-flash」), 看着像任务标题 —— 明说没记下, 模型放后面淡字 */
            const label = r.task || <span className="nx-hp-dpr-none">{zh ? '没记下任务' : 'No task recorded'}{r.model ? <small> · {r.model}</small> : null}</span>;
            const tip = [r.task, r.ok ? null : r.error, r.model, new Date(r.at).toLocaleString()].filter(Boolean).join('\n');
            return (
              <button key={r.id} type="button" className={`nx-hp-dpr${r.ok ? '' : ' is-bad'}`} disabled={!go} onClick={go} title={tip}>
                <i />
                <span>{label}</span>
                <em>{fmtDur(r.durationMs, zh)}</em>
                <em>{r.tokens ? formatTokens(r.tokens, zh) : '—'}</em>
                <small>{ago(r.at, zh)}</small>
              </button>
            );
          })}
        </div>
      </>)}
    </div>
  );
};

export default HubAgentPage;
