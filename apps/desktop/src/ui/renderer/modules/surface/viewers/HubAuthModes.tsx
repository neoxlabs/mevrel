import React from 'react';
import { CONSOLE_LOGOUT, ContextMenu, HubEmpty, HubIcon, HubLogoTile, confirmAgentLogout, openAgentConsole, type MenuItem } from './hubControls';
import { confirmAsync } from '../../../components/confirmEvents';
import { authModeQuota, type BalanceLike } from './hubAcctModel';

const NAME: Record<string, string> = { zcode: 'ZCode', workbuddy: 'WorkBuddy', deepseek_harness: 'DeepSeek Harness', kimi_code: 'Kimi Code', opencode: 'OpenCode', pi: 'Pi' };

type Meter = { name: string; used: number; total: number; unit: 'token' | 'credit'; resetAt?: number };
export type AuthMode = {
  id: string; kind: 'account' | 'apiKey'; label: string; detail?: string; loggedIn: boolean; dispatch: boolean; where: 'client' | 'cli' | 'both';
  region?: 'cn' | 'global'; plan?: string; planEndsAt?: number; meters: Meter[];
  spent?: Array<{ label: string; value: number; unit: 'credit' | 'token' }>;
  percent?: { label: string; used: number; resetAt?: number }; at?: number;
  checkin?: { checkedIn: boolean; credit: number; streak: number; at: number }; site?: string;
};
type Balance = BalanceLike & { at?: number };
type Api = {
  agentHubAuthModes?: (agent: string, opts?: { live?: boolean }) => Promise<AuthMode[]>;
  agentHubBalances?: (agent: string, force?: boolean) => Promise<Record<string, Balance>>;
  agentHubOpenApp?: (id: string) => Promise<unknown>;
  surfaceOpenExternal?: (u: string) => unknown;
};
const api = (): Api => ((window as unknown as { neox?: Api }).neox ?? {});

export const HubAuthModes: React.FC<{ agentId: string; hasApp: boolean; zh: boolean; onTab: (t: 'network' | 'config') => void }> = ({ agentId, hasApp, zh, onTab }) => {
  const [modes, setModes] = React.useState<AuthMode[] | null>(null);
  const [bal, setBal] = React.useState<Record<string, Balance>>({});
  const [busy, setBusy] = React.useState(false);
  const [menu, setMenu] = React.useState<{ at: { x: number; y: number }; items: MenuItem[] } | null>(null);
  const load = React.useCallback(async (force = false) => {
    setBusy(true);
    try {
      /* 默认仅读本机配置文件，不主动携带用户凭据/Cookie 联网查额度或余额（防风控）；仅用户手动点击刷新时才 live 探测 */
      const m = await api().agentHubAuthModes?.(agentId, force ? { live: true } : undefined);
      setModes(m ?? []);
      if (force) {
        const b = await Promise.race([api().agentHubBalances?.(agentId, true), new Promise<null>((r) => window.setTimeout(() => r(null), 20_000))]);
        if (b) setBal(b);
      }
    } finally { setBusy(false); }
  }, [agentId]);
  React.useEffect(() => { void load(false); }, [load]);

  if (!modes) return <div className="nx-uh-skel"><i /><i /></div>;
  const openApp = () => void api().agentHubOpenApp?.(agentId);
  /* 退出 / 登录之后状态会变: 每 2 秒重读一次, 最多 40 秒 (变了就停) */
  const watchUntilChanged = (m: AuthMode) => {
    let n = 0;
    const tick = async () => {
      n++;
      const next = await api().agentHubAuthModes?.(agentId);
      const now = next?.find((x) => x.id === m.id);
      if (next && (!now || now.loggedIn !== m.loggedIn)) { setModes(next); return; }
      if (n < 20) window.setTimeout(() => void tick(), 2000);
    };
    window.setTimeout(() => void tick(), 2000);
  };
  /* 菜单跟着登录状态走: 登着 → 退出登录 (+ ZCode 改登另一个站); 没登 → 登录。Key 方式 → 去配置里改 */
  const zcodeOther = (m: AuthMode): 'cn' | 'global' => (m.region === 'global' ? 'cn' : 'global');
  const siteName = (r: 'cn' | 'global') => (r === 'cn' ? (zh ? '智谱 (国内)' : 'BigModel (China)') : (zh ? 'Z.ai (海外)' : 'Z.ai (global)'));
  const signInOf = (m: AuthMode) => () => {
    if (agentId === 'zcode') openAgentConsole({ agent: agentId, action: 'login' });
    else if (hasApp) openApp();
    else openAgentConsole({ agent: agentId, action: 'login' });
    watchUntilChanged(m);
  };
  const accountItems = (m: AuthMode): MenuItem[] => {
    if (m.loggedIn) {
      const out: MenuItem[] = [];
      if (agentId === 'zcode') out.push({ key: 'switch', label: zh ? `改登${siteName(zcodeOther(m))}` : `Switch to ${siteName(zcodeOther(m))}`, icon: HubIcon.login, onSelect: () => openAgentConsole({ agent: agentId, action: 'login', region: zcodeOther(m) }) });
      if (CONSOLE_LOGOUT.has(agentId)) {
        out.push({ key: 'logout', label: zh ? '退出登录' : 'Sign out', icon: HubIcon.power, danger: true, onSelect: () => {
          void confirmAgentLogout({ agent: agentId, name: NAME[agentId] ?? agentId, who: m.label }, zh, confirmAsync).then((ok) => { if (ok) watchUntilChanged(m); });
        } });
      } else if (hasApp) {
        out.push({ key: 'logout', label: zh ? '退出登录 (在客户端里)' : 'Sign out in the app', hint: zh ? '它的命令行不能退' : undefined, icon: HubIcon.power, danger: true, onSelect: () => { openApp(); watchUntilChanged(m); } });
      }
      return out;
    }
    if (agentId === 'zcode') return (['cn', 'global'] as const).map((r) => ({ key: `in:${r}`, label: zh ? `登录${siteName(r)}` : `Sign in: ${siteName(r)}`, icon: HubIcon.login, onSelect: () => { openAgentConsole({ agent: agentId, action: 'login', region: r }); watchUntilChanged(m); } }));
    return [{ key: 'login', label: hasApp ? (zh ? '登录 (在客户端里)' : 'Sign in in the app') : (zh ? '登录' : 'Sign in'), icon: HubIcon.login, onSelect: signInOf(m) }];
  };
  const itemsFor = (m: AuthMode): MenuItem[] => [
    ...(m.kind === 'account' && hasApp ? [{ key: 'app', label: zh ? '打开客户端' : 'Open app', icon: HubIcon.app, onSelect: openApp }] : []),
    ...(m.kind === 'account' ? accountItems(m) : []),
    ...(m.kind === 'apiKey' && agentId === 'deepseek_harness' ? [{ key: 'key', label: zh ? '改 Key / 地址' : 'Edit key', icon: HubIcon.key, onSelect: () => onTab('network') }] : []),
    ...(m.kind === 'apiKey' && agentId !== 'deepseek_harness' ? [{ key: 'cfg', label: zh ? '在配置里改 / 删' : 'Edit in config', icon: HubIcon.settings, onSelect: () => onTab('config') }] : []),
    ...(m.site ? [{ key: 'site', label: zh ? '官网用量 / 充值' : 'Usage on site', icon: HubIcon.globe, onSelect: () => void api().surfaceOpenExternal?.(m.site!) }] : []),
    ...(m.detail ? [{ key: 'copy', label: zh ? `复制 ${m.detail}` : `Copy ${m.detail}`, icon: HubIcon.copy, onSelect: () => void navigator.clipboard?.writeText(m.detail ?? '') }] : []),
    { key: 's', sep: true as const },
    { key: 'refresh', label: zh ? '刷新 (现查额度)' : 'Refresh', icon: HubIcon.resume, onSelect: () => void load(true) },
  ];
  const openMenu = (m: AuthMode, x: number, y: number) => setMenu({ at: { x, y }, items: itemsFor(m) });

  /* 11-28 设计稿: 跟账号页同一种行 —— 方片 (账号 = 这家 logo, Key = 钥匙) · 名字 (派活用的带星) · 档位 · 到期 / 地区 / 哪里能用
   *   | 剩多少 + 一行小字 (共多少 · 签到); 没配 / 没登 = 右边一个按钮; 悬停出 ⋯。下面「积分 / 用量去向」近 30 天 */
  const md = (t: number) => { const d = new Date(t); return `${d.getMonth() + 1}/${d.getDate()}`; };
  const spent = modes.flatMap((m) => m.spent ?? []);
  const unitOf = (u: 'credit' | 'token') => (u === 'credit' ? (zh ? '积分' : 'credits') : 'tokens');
  return (
    <section className={`nx-ha3${busy ? ' is-busy' : ''}`}>
      {menu && <ContextMenu at={menu.at} items={menu.items} onClose={() => setMenu(null)} />}
      <div className="nx-ha3-sec">
        <span>{zh ? '登录方式' : 'Sign-in methods'}</span><em>{modes.length}</em>
        <span className="nx-hub-sp" />
        <button type="button" className={`nx-hub-iconbtn${busy ? ' is-busy' : ''}`} disabled={busy} title={zh ? '刷新 (现查额度)' : 'Refresh'} onClick={() => void load(true)}>{HubIcon.resume}</button>
      </div>
      {modes.length === 0 && <HubEmpty art="signin" text={zh ? '未配置登录方式' : 'No sign-in method'} />}
      {modes.length > 0 && <div className="nx-ha3-plate">
        {modes.map((m) => {
          const where = (m.where === 'both' ? ['client', 'cli'] : [m.where]).map((w) => (w === 'client' ? (zh ? '客户端' : 'App') : (zh ? '命令行' : 'CLI'))).join(' + ');
          const wantsBal = m.kind === 'apiKey' || (m.kind === 'account' && (agentId === 'deepseek_harness' || (agentId === 'kimi_code' && m.id === 'account')));
          const { quota, hint } = authModeQuota(m, bal[m.id], wantsBal, zh);
          const off = !m.loggedIn;
          const sub = off && m.kind === 'apiKey' ? (zh ? '没配' : 'Not set')
            : [m.region ? (m.region === 'cn' ? (zh ? '国内' : 'China') : (zh ? '海外' : 'Global')) : '', m.kind === 'apiKey' ? m.detail ?? 'API Key' : m.plan ?? '',
              m.planEndsAt && !/到期|ends|expire/i.test(quota?.foot ?? '') ? (zh ? `${md(m.planEndsAt)} 到期` : `ends ${md(m.planEndsAt)}`) : '', off ? (zh ? '未登录' : 'Signed out') : where].filter(Boolean).join(' · ');
          const fix = off ? (m.kind === 'apiKey'
            ? { label: zh ? '填 Key' : 'Add key', go: () => onTab(agentId === 'deepseek_harness' ? 'network' : 'config') }
            : { label: zh ? '登录' : 'Sign in', go: signInOf(m) }) : null;
          return (
            <div key={m.id} className={`nx-ha3-row${off ? ' is-off' : ''}`} onContextMenu={(e) => { e.preventDefault(); openMenu(m, e.clientX, e.clientY); }}
              title={[m.label, ...(quota?.detail ?? [])].join('\n')}>
              {m.kind === 'apiKey' ? <span className="nx-hb-tile is-28 nx-ham-key" aria-hidden>{HubIcon.key}</span> : <HubLogoTile id={agentId} size={28} />}
              <div className="nx-ha3-who">
                <b><span>{m.label}</span>{m.dispatch && <em className="nx-hp-star" title={zh ? '派活用它' : 'Used for tasks'}>{HubIcon.star}</em>}</b>
                <span>{sub}</span>
              </div>
              <div className="nx-ha3-end">
                {fix ? <button type="button" className={`nx-hb-btn2${m.kind === 'account' ? ' is-pri' : ''}`} onClick={fix.go}>{fix.label}</button> : (<>
                  <div className="nx-ha3-q">
                    {quota ? <b className={quota.tone === 'hot' ? 'is-bad' : quota.tone === 'warn' ? 'is-warn' : ''}>{quota.value}{quota.unit && <small>{quota.unit}</small>}</b> : <b className="is-no">—</b>}
                    <small>{quota ? quota.foot : hint}</small>
                  </div>
                  <div className="nx-ha3-acts">
                    <button type="button" className="nx-hub-iconbtn" aria-haspopup="menu" title={zh ? '更多' : 'More'}
                      onClick={(e) => { const r = (e.currentTarget as HTMLElement).getBoundingClientRect(); openMenu(m, r.right - 200, r.bottom + 6); }}>{HubIcon.more}</button>
                  </div>
                </>)}
              </div>
            </div>
          );
        })}
      </div>}
      {/* 积分 / 用量去向 (客户端自己报的累计, 有才给) */}
      {spent.length > 0 && (<>
        {/* 客户端报的是「近 5 小时 / 近 7 天用掉多少」这种窗口, 行名就是时间段 */}
        <div className="nx-ha3-sec"><span>{spent.every((x) => x.unit === 'credit') ? (zh ? '用掉的积分' : 'Credits used') : (zh ? '用掉的量' : 'Usage')}</span></div>
        <div className="nx-ha3-plate nx-hp-kv nx-ad-use">
          {spent.map((x, i) => (
            <div key={`${x.label}-${i}`} className="nx-hp-q"><span>{x.label}</span><b>{x.value.toLocaleString()}</b><small className="nx-hp-net-note">{unitOf(x.unit)}</small></div>
          ))}
        </div>
      </>)}
    </section>
  );
};
