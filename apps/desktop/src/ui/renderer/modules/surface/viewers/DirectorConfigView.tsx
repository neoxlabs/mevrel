
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { NeoxIllus } from '../../../media/illus';
import { brandMarkRingUrl } from '../../../utils/brandAssets';
import { HUB_NAME } from '../../agentHub/hubLogos';
import { useSwipeNav } from '../../../hooks/useSwipeNav';
import { ContextMenu, HubLogoTile, Seg, Switch, type MenuItem } from './hubControls';
import { accountOptions, type DirectorConfig, type OverviewVendor, type PinRow } from './directorConfigModel';
import {
  MAX_MEMBERS, MAX_ROLES, dropMember, editRole, freshByAgent, maxOf, memberState, moveMember, moveRole, newRoleName, runningOf,
  type LiveRun, type LocalAgent, type Roster, type RosterMember, type RosterRole,
} from './directorRosterModel';
import './director-config.css';

type Api = {
  directorOverview?: () => Promise<OverviewVendor[]>;
  directorSettings?: (patch?: Partial<DirectorConfig>) => Promise<DirectorConfig>;
  directorPins?: (req?: { remove?: { repo: string; role: string }; clear?: { repo: string } }) => Promise<PinRow[]>;
  directorPlans?: (req?: PlansReq) => Promise<PlansRes>;
  getSessionsLite?: () => Promise<Array<{ workspacePath?: string; ts?: number; updatedAt?: number }>>;
};
type RuleKey = 'confirm' | 'spread' | 'review' | 'reviewRounds' | 'quotaFloor' | 'failSwitch' | 'merge' | 'maxParallel';
type Rules = Pick<DirectorConfig, RuleKey>;
type Plan = { id: string; name: string; roles: RosterRole[]; rules?: Partial<Rules>; updatedAt: number; by?: 'user' | 'agent' };
type PlansRes = { plans: Plan[]; projects: Record<string, string>; defaultRules: Rules; live: LiveRun[]; agents: LocalAgent[]; created?: string; error?: string };
type PlansReq = {
  saveRoles?: { id: string; roster: Roster }; create?: { name: string; from?: string }; rename?: { id: string; name: string };
  remove?: string; bind?: { repo: string; id: string | null }; rules?: { id: string; patch: Partial<Rules> };
};
const DEFAULT_PLAN = 'default';
/* 项目 = 会话里出现过的工作区 (跟侧栏「项目」同一来源); Neox 自己的 Work / Pilot 目录不算 */
const isProjectDir = (p: string) => !/\/(?:Mevrel|Mentonte|Neox)\/(Work|Pilot)\/?$/.test(p);
const baseName = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;

/* 剩余额度小圆环 (同 Agent 列表那一列): 偏移量 = 用掉的 */
const Ring: React.FC<{ pct: number }> = ({ pct }) => {
  const p = Math.max(0, Math.min(100, pct));
  return (
    <svg className={`nx-mg-ring nx-dr-ring${p < 10 ? ' is-hot' : p < 25 ? ' is-warn' : ''}`} viewBox="0 0 16 16" width="14" height="14" aria-hidden>
      <circle cx="8" cy="8" r="6" className="bg" />
      {p > 0 && <circle cx="8" cy="8" r="6" className="fg" pathLength={100} strokeDasharray="100 100" style={{ strokeDashoffset: 100 - p }} transform="rotate(-90 8 8)" />}
    </svg>
  );
};
const api = (): Api => ((window as unknown as { neox?: Api }).neox ?? {});

const Chev = ({ dir = 'right' }: { dir?: 'right' | 'left' }) => (
  <svg className="nx-dc-chev" viewBox="0 0 12 12" width="10" height="10" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d={dir === 'right' ? 'M4.5 3 7.5 6l-3 3' : 'M7.5 3 4.5 6l3 3'} />
  </svg>
);
type Sub = null | 'rules';

/* 本机各家的探测要好几秒: 60 秒内复用, 页签来回切不再等; 设置先出来, 各家的额度后补 */
let ovCache: { at: number; data: OverviewVendor[] } | null = null;
const cachedOverview = (): OverviewVendor[] | null => (ovCache && Date.now() - ovCache.at < 60_000 ? ovCache.data : null);

export const DirectorConfigView: React.FC<{ isZh: boolean; onGoAgents: () => void }> = ({ isZh: zh, onGoAgents }) => {
  const [cfg, setCfg] = useState<DirectorConfig | null>(null);
  const [ov, setOv] = useState<OverviewVendor[] | null>(cachedOverview);
  const [pins, setPins] = useState<PinRow[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ items: MenuItem[]; at: { x: number; y: number } } | null>(null);
  /* 方案: 全部方案 + 项目绑定 + 默认规则; planId = 页上正在看 / 改的那个 */
  const [ps, setPs] = useState<PlansRes | null>(null);
  const [planId, setPlanId] = useState<string>(DEFAULT_PLAN);
  const [renaming, setRenaming] = useState(false);
  const [projects, setProjects] = useState<string[]>([]);
  const plan = ps?.plans.find((p) => p.id === planId) ?? ps?.plans[0];
  const rs = useMemo(() => (ps && plan ? { roster: { roles: plan.roles, updatedAt: plan.updatedAt } as Roster, live: ps.live, agents: ps.agents } : null), [ps, plan]);
  /* 拖拽: 拖成员 (换顺序 / 挪到别的角色) 或拖角色 (换顺序) */
  const [drag, setDrag] = useState<{ kind: 'member'; role: string; use: string } | { kind: 'role'; role: string } | null>(null);
  const [drop, setDrop] = useState<{ role: string; index: number } | null>(null);
  const [roleDrop, setRoleDrop] = useState<number | null>(null);
  const endDrag = useCallback(() => { setDrag(null); setDrop(null); setRoleDrop(null); }, []);
  const [sub, setSub] = useState<Sub>(null);
  const [root, setRoot] = useState<HTMLDivElement | null>(null);

  useEffect(() => {
    let live = true;
    void api().directorSettings?.().then((s) => { if (live) setCfg(s); }).catch(() => { if (live) setErr(zh ? '设置读取失败' : 'Could not read settings'); });
    if (!cachedOverview()) {
      void api().directorOverview?.().then((o) => { ovCache = { at: Date.now(), data: o }; if (live) setOv(o); }).catch(() => { if (live) setOv([]); });
    }
    return () => { live = false; };
  }, [zh]);
  /* 仓库记住的分工会在对话里变 (pin / 第一次点开始): 每次进出二级页都重读一次 */
  useEffect(() => {
    let live = true;
    void api().directorPins?.().then((p) => { if (live) setPins(p); }).catch(() => {});
    return () => { live = false; };
  }, [sub]);

  /* 二级页: 两指右扫 / Esc 回首页 */
  useSwipeNav(root, { onBack: sub ? () => setSub(null) : undefined });
  useEffect(() => {
    if (!sub) return;
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape' && !document.querySelector('.nx-hub-ctx')) setSub(null); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [sub]);

  /* 先改界面再落盘; 没存上退回去并说一声 */
  const save = useCallback(async (patch: Partial<DirectorConfig>) => {
    const prev = cfg;
    if (!prev) return;
    setCfg({ ...prev, ...patch });
    try { setCfg(await api().directorSettings!(patch)); setErr(null); }
    catch { setCfg(prev); setErr(zh ? '保存失败' : 'Could not save'); }
  }, [cfg, zh]);

  const opts = useMemo(() => accountOptions(ov ?? [], zh, cfg?.quotaFloor ?? 10), [ov, zh, cfg?.quotaFloor]);

  /* 方案: 跟 Agent 的 director_roster 工具同一份。窗口回到前台就重读 (Agent 在对话里改了、成员跑完了都看得到) */
  const call = useCallback(async (req?: PlansReq): Promise<PlansRes | null> => {
    const r = await api().directorPlans?.(req);
    if (!r) return null;
    if (r.error) { setErr(r.error); return null; }
    setPs(r);
    return r;
  }, []);
  const loadRoster = useCallback(() => call().catch(() => null), [call]);
  useEffect(() => {
    void loadRoster();
    void api().getSessionsLite?.().then((list) => {
      const last = new Map<string, number>();
      for (const s of list ?? []) if (s.workspacePath && isProjectDir(s.workspacePath)) last.set(s.workspacePath, Math.max(last.get(s.workspacePath) ?? 0, s.ts ?? s.updatedAt ?? 0));
      setProjects([...last.entries()].sort((a, b) => b[1] - a[1]).map(([p]) => p));
    }).catch(() => {});
    const onFocus = () => { if (document.visibilityState === 'visible') void loadRoster(); };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);
    return () => { window.removeEventListener('focus', onFocus); document.removeEventListener('visibilitychange', onFocus); };
  }, [loadRoster]);
  useEffect(() => {
    if (!cfg?.enabled) return;
    const t = window.setInterval(() => { if (document.visibilityState === 'visible') void loadRoster(); }, 2_000);
    return () => window.clearInterval(t);
  }, [cfg?.enabled, loadRoster]);
  /* 先改界面再落盘; 没存上退回去并说一声 */
  const saveRoster = useCallback((next: Roster, then?: () => void) => {
    const id = plan?.id ?? DEFAULT_PLAN;
    setPs((cur) => (cur ? { ...cur, plans: cur.plans.map((p) => (p.id === id ? { ...p, roles: next.roles } : p)) } : cur));
    then?.();
    void call({ saveRoles: { id, roster: next } }).then(() => setErr(null))
      .catch(() => { setErr(zh ? '保存失败' : 'Could not save'); void loadRoster(); });
  }, [zh, loadRoster, call, plan?.id]);
  /* 这个方案的规则: 默认方案 = 全局设置; 其它 = 全局设置上叠自己的 */
  const rules: Rules | null = ps && plan ? { ...ps.defaultRules, ...(plan.id === DEFAULT_PLAN ? {} : plan.rules ?? {}) } : null;
  const saveRules = useCallback((patch: Partial<Rules>) => {
    const id = plan?.id ?? DEFAULT_PLAN;
    setPs((cur) => (cur ? id === DEFAULT_PLAN ? { ...cur, defaultRules: { ...cur.defaultRules, ...patch } }
      : { ...cur, plans: cur.plans.map((p) => (p.id === id ? { ...p, rules: { ...(p.rules ?? {}), ...patch } } : p)) } : cur));
    if (id === DEFAULT_PLAN) setCfg((c) => (c ? { ...c, ...patch } : c));
    void call({ rules: { id, patch } }).catch(() => { setErr(zh ? '保存失败' : 'Could not save'); void loadRoster(); });
  }, [plan?.id, call, zh, loadRoster]);
  const projectsOf = (id: string) => Object.entries(ps?.projects ?? {}).filter(([, v]) => v === id).map(([k]) => k);

  const clearRepo = async (repo: string) => {
    setPins((cur) => cur.filter((x) => x.repo !== repo));
    try { setPins(await api().directorPins!({ clear: { repo } })); }
    catch { setErr(zh ? '重置失败' : 'Could not reset'); void api().directorPins?.().then(setPins); }
  };

  if (!cfg) {
    return <div className="nx-dc" aria-busy="true"><div className="nx-hb-plate">{[0, 1, 2].map((i) => <div key={i} className="nx-hub-row is-skel"><i /><div><s /><s /></div></div>)}</div></div>;
  }
  if (rs && !rs.agents.some((a) => a.available)) {
    return (
      <div className="nx-dc">
        <div className="nx-hb-empty">
          <img src={NeoxIllus.accSignin} alt="" draggable={false} />
          <b>{zh ? '未检测到编码 Agent' : 'No coding agent found'}</b>
          <button type="button" className="nx-hb-pri" onClick={onGoAgents}>{zh ? '安装' : 'Install'}</button>
        </div>
      </div>
    );
  }

  /* ── 二级页 ─────────────────────────────────────────────── */
  if (sub) {
    const title = `${zh ? '规则' : 'Rules'} · ${plan?.name ?? (zh ? '默认' : 'Default')}`;
    const n = (v: number | string) => String(v);
    const R = rules ?? cfg;
    const put = saveRules;
    return (
      <div className="nx-dc nx-page-in" ref={setRoot}>
        <div className="nx-dc-subhd">
          <button type="button" className="nx-dc-back" onClick={() => setSub(null)} aria-label={zh ? '返回' : 'Back'}><Chev dir="left" /><span>{zh ? '调度' : 'Director'}</span></button>
          <b>{title}</b>
        </div>
        {err && <div className="nx-hub-err">{err}</div>}

        {sub === 'rules' && (<>
          {/* 一块板, 一行一项: 名称 | 控件; 不分组、不写解释 */}
          <div className="nx-hb-plate">
            <div className="nx-dc-row">
              <span className="nx-dc-k">{zh ? '启动确认' : 'Confirm'}</span>
              <Seg value={R.confirm} onChange={(v) => put({ confirm: v as DirectorConfig['confirm'] })}
                options={zh ? [['always', '每次'], ['big', '大任务'], ['never', '不确认']] : [['always', 'Always'], ['big', 'Large'], ['never', 'Never']]} />
            </div>
            <div className="nx-dc-row">
              <span className="nx-dc-k">{zh ? '分派力度' : 'Delegation'}</span>
              <Seg value={R.spread} onChange={(v) => put({ spread: v as DirectorConfig['spread'] })}
                options={zh ? [['less', '低'], ['balanced', '中'], ['more', '高']] : [['less', 'Low'], ['balanced', 'Medium'], ['more', 'High']]} />
            </div>
            <div className="nx-dc-row">
              <span className="nx-dc-k">{zh ? '交叉审查' : 'Cross review'}</span>
              <Switch on={R.review} label={zh ? '交叉审查' : 'Cross review'} onChange={(v) => put({ review: v })} />
              <span className="nx-hub-sp" />
              {R.review && (<>
                <span className="nx-dc-m">{zh ? '轮数' : 'Rounds'}</span>
                <Seg value={n(R.reviewRounds)} onChange={(v) => put({ reviewRounds: Number(v) as DirectorConfig['reviewRounds'] })} options={[['1', '1'], ['2', '2'], ['3', '3']]} />
              </>)}
            </div>
            <div className="nx-dc-row">
              <span className="nx-dc-k">{zh ? '额度下限' : 'Quota floor'}</span>
              <Seg value={n(R.quotaFloor)} onChange={(v) => put({ quotaFloor: Number(v) as DirectorConfig['quotaFloor'] })} options={[['5', '5%'], ['10', '10%'], ['20', '20%']]} />
            </div>
            <div className="nx-dc-row">
              <span className="nx-dc-k">{zh ? '失败切换' : 'Failover'}</span>
              <Seg value={n(R.failSwitch)} onChange={(v) => put({ failSwitch: Number(v) as DirectorConfig['failSwitch'] })}
                options={zh ? [['1', '1 次'], ['2', '2 次'], ['3', '3 次']] : [['1', '1×'], ['2', '2×'], ['3', '3×']]} />
            </div>
            <div className="nx-dc-row">
              <span className="nx-dc-k">{zh ? '合并' : 'Merge'}</span>
              <Seg value={R.merge} onChange={(v) => put({ merge: v as DirectorConfig['merge'] })}
                options={zh ? [['auto', '自动'], ['ask', '手动确认']] : [['auto', 'Auto'], ['ask', 'Confirm']]} />
            </div>
            <div className="nx-dc-row">
              <span className="nx-dc-k">{zh ? '并发上限' : 'Concurrency'}</span>
              <Seg value={n(R.maxParallel)} onChange={(v) => put({ maxParallel: Number(v) as DirectorConfig['maxParallel'] })}
                options={[['2', '2'], ['3', '3'], ['4', '4'], ['0', zh ? '不限' : 'Any']]} />
            </div>
          </div>
        </>)}

      </div>
    );
  }

  /* ── 首页: 分工图 ─────────────────────────────────────────
   * 一块板: 顶上 Director (Neox 统筹) 是树根, 往下每个角色一枝; 每枝右边是这个角色的成员, 排前的优先 (› 表示满了 / 到线就往后换)。
   * 成员上: 圆环 = 额度还剩多少, 小点 = 同时能跑几个 / 正在跑几个。有人在跑的那枝, 根上会有光点往外流。 */
  const roster = rs?.roster;
  const live = rs?.live ?? [];
  const agents = rs?.agents ?? [];

  const nameOf = (use: string) => agents.find((a) => a.id === use)?.name ?? (HUB_NAME as Record<string, string>)[use] ?? use;
  const leftLabel = (s: ReturnType<typeof memberState>) => (s.off ? s.off : s.left == null ? '' : zh ? `剩 ${s.left}%` : `${s.left}% left`);

  const addMenu = (role: RosterRole): MenuItem[] => {
    const cands = agents.filter((a) => !role.members.some((m) => m.use === a.id));
    if (!cands.length) return [{ key: 'none', label: zh ? '无可添加' : 'Nothing to add', disabled: true, onSelect: () => {} }];
    return cands.map((a): MenuItem => {
      const s = memberState(a.id, opts, agents, zh);
      return {
        key: a.id, label: a.name, icon: <HubLogoTile id={a.id} size={22} />, hint: leftLabel(s), disabled: !a.available,
        onSelect: () => saveRoster(editRole(roster!, role.name, (r) => ({ ...r, members: [...r.members, { use: a.id }] }))),
      };
    });
  };
  const memberMenu = (role: RosterRole, m: RosterMember): MenuItem[] => {
    const i = role.members.indexOf(m);
    const cap = maxOf(m, agents);
    const put = (fn: (r: RosterRole) => RosterRole | null) => saveRoster(editRole(roster!, role.name, fn));
    return [
      ...(i > 0 ? [{ key: 'up', label: zh ? '上移' : 'Move up', onSelect: () => put((r) => moveMember(r, m.use, -1)) }] : []),
      ...(i < role.members.length - 1 ? [{ key: 'down', label: zh ? '下移' : 'Move down', onSelect: () => put((r) => moveMember(r, m.use, 1)) }] : []),
      ...(role.members.length > 1 ? [{ key: 's1', sep: true as const }] : []),
      ...[1, 2, 3, 4].map((n): MenuItem => ({
        key: `max${n}`, label: zh ? `并发 ${n}` : `Concurrency ${n}`, checked: cap === n,
        onSelect: () => put((r) => ({ ...r, members: r.members.map((x) => (x.use === m.use ? { use: x.use, max: n } : x)) })),
      })),
      { key: 's2', sep: true },
      { key: 'rm', label: zh ? '移除' : 'Remove', danger: true, onSelect: () => put((r) => ({ ...r, members: r.members.filter((x) => x.use !== m.use) })) },
    ];
  };
  const openMenu = (e: React.MouseEvent, items: MenuItem[]) => {
    const b = (e.currentTarget as HTMLElement).getBoundingClientRect();
    setMenu({ items, at: { x: b.left, y: b.bottom + 6 } });
  };
  /* 名字 / 职责就地改: 回车或点别处存, Esc 放弃; 名字清空 = 不改 */
  const commitText = (role: RosterRole, field: 'name' | 'duty', el: HTMLInputElement) => {
    const v = el.value.trim();
    if (field === 'name' && (!v || roster!.roles.some((x) => x !== role && x.name === v))) { el.value = role.name; return; }
    if (v === (field === 'name' ? role.name : role.duty ?? '')) return;
    saveRoster(editRole(roster!, role.name, (r) => (field === 'name' ? { ...r, name: v } : { ...r, duty: v || undefined })));
  };
  const textKeys = (e: React.KeyboardEvent<HTMLInputElement>, reset: string) => {
    if (e.key === 'Enter') e.currentTarget.blur();
    if (e.key === 'Escape') { e.stopPropagation(); e.currentTarget.value = reset; e.currentTarget.blur(); }
  };

  const pinRepos = [...new Set(pins.map((p) => p.repo))];
  const boundOf = (dir: string) => ps?.projects[dir] ?? Object.entries(ps?.projects ?? {}).find(([k]) => k.endsWith(dir) || dir.endsWith(k))?.[1] ?? DEFAULT_PLAN;
  const planName = (id: string) => ps?.plans.find((p) => p.id === id)?.name ?? id;
  const planMenu = (): MenuItem[] => [
    ...(ps?.plans ?? []).map((p): MenuItem => {
      const n = projectsOf(p.id).length;
      return { key: p.id, label: p.name, checked: p.id === plan?.id, hint: p.id === DEFAULT_PLAN ? (zh ? '其余项目' : 'Others') : n ? (zh ? `${n} 个项目` : `${n} projects`) : '', onSelect: () => setPlanId(p.id) };
    }),
    { key: 's1', sep: true },
    /* 新方案从当前方案复制 (分工 + 规则), 建好直接改名 */
    { key: 'new', label: zh ? '新建方案' : 'New plan', onSelect: () => void call({ create: { name: zh ? '新方案' : 'New plan', from: plan?.id } }).then((r) => { if (r?.created) { setPlanId(r.created); setRenaming(true); } }) },
    ...(plan && plan.id !== DEFAULT_PLAN ? [
      { key: 'ren', label: zh ? '重命名' : 'Rename', onSelect: () => setRenaming(true) },
      { key: 'del', label: zh ? '删除方案' : 'Delete plan', danger: true, onSelect: () => { const id = plan.id; setPlanId(DEFAULT_PLAN); void call({ remove: id }); } },
    ] : []),
  ];
  const projMenu = (): MenuItem[] => {
    if (!plan) return [];
    const items: MenuItem[] = projects.length ? projects.slice(0, 24).map((dir): MenuItem => {
      const bound = boundOf(dir);
      const on = bound === plan.id;
      return {
        key: dir, label: baseName(dir), checked: on, hint: on ? '' : planName(bound),
        /* 勾上 = 这个项目改用当前方案; 取消 = 回到默认 */
        onSelect: () => void call({ bind: { repo: dir, id: on ? null : plan.id } }),
        ...(plan.id === DEFAULT_PLAN && on ? { disabled: true } : {}),
      };
    }) : [{ key: 'none', label: zh ? '暂无项目' : 'No projects', disabled: true, onSelect: () => {} }];
    if (pinRepos.length) {
      items.push({ key: 'sp', sep: true });
      for (const repo of pinRepos.slice(0, 6)) items.push({ key: `pin:${repo}`, label: zh ? `清除对话记住的分工 · ${baseName(repo)}` : `Clear chat pins · ${baseName(repo)}`, onSelect: () => void clearRepo(repo) });
    }
    return items;
  };
  const scope = !plan ? '' : plan.id === DEFAULT_PLAN
    ? (zh ? '其余项目' : 'Other projects')
    : (() => { const list = projectsOf(plan.id).map(baseName); return !list.length ? (zh ? '未用于项目' : 'No projects') : list.length <= 2 ? list.join('、') : zh ? `${list.slice(0, 2).join('、')} 等 ${list.length} 个` : `${list.slice(0, 2).join(', ')} +${list.length - 2}`; })();
  const commitPlanName = (el: HTMLInputElement) => {
    setRenaming(false);
    const v = el.value.trim();
    if (plan && v && v !== plan.name) void call({ rename: { id: plan.id, name: v } });
  };
  const Caret = () => <svg viewBox="0 0 12 12" width="10" height="10" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="m3 4.5 3 3 3-3" /></svg>;

  const running = live.length;
  return (
    <div className="nx-dc nx-page-back" ref={setRoot}>
      {err && <div className="nx-hub-err">{err}</div>}

      <div className="nx-dr-bar">
        {renaming && plan ? (
          <input className="nx-dr-planname" autoFocus defaultValue={plan.name} maxLength={24} spellCheck={false} aria-label={zh ? '方案名' : 'Plan name'}
            onFocus={(e) => e.currentTarget.select()} onBlur={(e) => commitPlanName(e.currentTarget)}
            onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { e.stopPropagation(); e.currentTarget.value = plan.name; e.currentTarget.blur(); } }} />
        ) : (
          <button type="button" className="nx-dr-pill is-plan" aria-haspopup="menu" title={zh ? '方案' : 'Plan'} onClick={(e) => openMenu(e, planMenu())}>
            <b>{plan?.name ?? (zh ? '默认' : 'Default')}</b><Caret />
          </button>
        )}
        <button type="button" className="nx-dr-pill" aria-haspopup="menu" title={zh ? '用于' : 'Used by'} onClick={(e) => openMenu(e, projMenu())}>
          <svg viewBox="0 0 14 14" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" aria-hidden><path d="M1.5 4a1 1 0 0 1 1-1h3l1.2 1.4h4.8a1 1 0 0 1 1 1V11a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1z" /></svg>
          <span>{scope}</span><Caret />
        </button>
        <span className="nx-hub-sp" />
        <button type="button" className="nx-dr-gear" aria-label={zh ? '规则' : 'Rules'} title={zh ? '规则' : 'Rules'} onClick={() => setSub('rules')}>
          <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" aria-hidden><path d="M2.5 4.5h6M11.5 4.5h2M2.5 11.5h2M7.5 11.5h6" /><circle cx="10" cy="4.5" r="1.5" /><circle cx="6" cy="11.5" r="1.5" /></svg>
        </button>
      </div>

      <div className={`nx-hb-plate nx-dr${cfg.enabled ? '' : ' is-off'}`}>
        <div className="nx-dr-root">
          <span className={`nx-dr-mk${running ? ' is-live' : ''}`}><img src={brandMarkRingUrl()} alt="" draggable={false} /></span>
          <span className="nx-dc-t">
            <b>Director</b>
            <span>{!cfg.enabled ? (zh ? '已关闭' : 'Off') : running ? (zh ? `运行中 ${running}` : `${running} running`) : (zh ? '空闲' : 'Idle')}</span>
          </span>
          {/* 没人能派时不让打开, 但开着的永远能关 */}
          <Switch on={cfg.enabled} disabled={!!rs && !agents.some((a) => a.available) && !cfg.enabled} label="Director" onChange={(v) => void save({ enabled: v })} />
        </div>

        {!roster ? (
          [0, 1, 2].map((i) => <div key={i} className="nx-dr-role is-skel"><span className="nx-dr-branch" /><div className="nx-dr-who"><s /><s /></div></div>)
        ) : (<>
          {roster.roles.map((role, ri) => {
            const roleLive = live.filter((l) => role.members.some((m) => m.use === l.use) && (!l.role || l.role === role.name)).length;
            const dropHere = drop?.role === role.name;
            return (
              <div key={role.name}
                className={`nx-dr-role${roleLive ? ' is-live' : ''}${freshByAgent(role) ? ' is-fresh' : ''}${drag?.kind === 'role' && drag.role === role.name ? ' is-drag' : ''}${roleDrop === ri ? ' is-drop-before' : ''}${dropHere && drag?.kind === 'member' && drag.role !== role.name ? ' is-drop' : ''}`}
                title={freshByAgent(role) ? (zh ? '由 Mevrel 修改' : 'Changed by Mevrel') : undefined}
                onDragOver={(e) => {
                  if (!drag) return;
                  if (drag.kind === 'member') {
                    /* 成员拖到这一行的空白 (不在成员链上) = 放到这个角色的最后 */
                    if ((e.target as Element).closest('.nx-dr-chain')) return;
                    e.preventDefault();
                    setDrop({ role: role.name, index: role.members.length });
                    return;
                  }
                  e.preventDefault();
                  const b = e.currentTarget.getBoundingClientRect();
                  setRoleDrop(e.clientY < b.top + b.height / 2 ? ri : ri + 1);
                }}
                onDrop={(e) => {
                  if (drag?.kind === 'member' && drop && !(e.target as Element).closest('.nx-dr-chain')) {
                    e.preventDefault();
                    saveRoster(dropMember(roster, { role: drag.role, use: drag.use }, drop));
                    endDrag();
                    return;
                  }
                  if (drag?.kind !== 'role' || roleDrop == null) return;
                  e.preventDefault();
                  saveRoster(moveRole(roster, drag.role, roleDrop));
                  endDrag();
                }}>
                <span className="nx-dr-branch" aria-hidden><i /></span>
                {/* 拖这里换角色顺序 */}
                <span className="nx-dr-grip" draggable aria-hidden title={zh ? '拖动排序' : 'Drag to reorder'}
                  onDragStart={(e) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', role.name); setDrag({ kind: 'role', role: role.name }); }}
                  onDragEnd={endDrag}>
                  <svg viewBox="0 0 8 12" width="8" height="12" aria-hidden><circle cx="2" cy="2" r="1" /><circle cx="6" cy="2" r="1" /><circle cx="2" cy="6" r="1" /><circle cx="6" cy="6" r="1" /><circle cx="2" cy="10" r="1" /><circle cx="6" cy="10" r="1" /></svg>
                </span>
                <div className="nx-dr-who">
                  <input className="nx-dr-name" defaultValue={role.name} key={`n-${role.name}`} maxLength={16} spellCheck={false} aria-label={zh ? '角色名' : 'Role name'}
                    onBlur={(e) => commitText(role, 'name', e.currentTarget)} onKeyDown={(e) => textKeys(e, role.name)} />
                  <input className="nx-dr-duty" defaultValue={role.duty ?? ''} key={`d-${role.name}-${role.duty ?? ''}`} maxLength={200} spellCheck={false}
                    placeholder={zh ? '职责' : 'Duty'} aria-label={zh ? '职责' : 'Duty'}
                    onBlur={(e) => commitText(role, 'duty', e.currentTarget)} onKeyDown={(e) => textKeys(e, role.duty ?? '')} />
                </div>
                {/* 成员链: 拖成员换顺序, 拖到别的角色上是挪过去; 落点画一道竖线 */}
                <div className="nx-dr-chain"
                  onDragOver={(e) => {
                    if (drag?.kind !== 'member') return;
                    e.preventDefault();
                    e.dataTransfer.dropEffect = 'move';
                    const chips = [...e.currentTarget.querySelectorAll<HTMLElement>('.nx-dr-m')];
                    const idx = chips.findIndex((c) => { const b = c.getBoundingClientRect(); return e.clientY < b.bottom && e.clientX < b.left + b.width / 2; });
                    setDrop({ role: role.name, index: idx < 0 ? chips.length : idx });
                  }}
                  onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDrop((d) => (d?.role === role.name ? null : d)); }}
                  onDrop={(e) => {
                    if (drag?.kind !== 'member' || !drop) return;
                    e.preventDefault();
                    saveRoster(dropMember(roster, { role: drag.role, use: drag.use }, drop));
                    endDrag();
                  }}>
                  {role.members.length === 0 && !dropHere && (<>
                    <span className="nx-dr-auto">{zh ? '自动' : 'Auto'}</span>
                    {/* 空角色: 淡色给两个建议 (本机能用的), 点一下加入 */}
                    {agents.filter((a) => a.available).slice(0, 2).map((a) => (
                      <button key={a.id} type="button" className="nx-dr-m is-suggest" title={zh ? `添加 ${a.name}` : `Add ${a.name}`}
                        onClick={() => saveRoster(editRole(roster, role.name, (r) => ({ ...r, members: [...r.members, { use: a.id }] })))}>
                        <HubLogoTile id={a.id} size={22} /><span className="nx-dr-m-n">{a.name}</span>
                      </button>
                    ))}
                  </>)}
                  {role.members.map((m, i) => {
                    const s = memberState(m.use, opts, agents, zh);
                    const cap = maxOf(m, agents);
                    const run = runningOf(m.use, live);
                    return (
                      <React.Fragment key={m.use}>
                        {dropHere && drop!.index === i && <i className="nx-dr-caret" aria-hidden />}
                        {i > 0 && <Chev />}
                        <button type="button" draggable
                          className={`nx-dr-m${s.off ? ' is-off' : ''}${s.low ? ' is-low' : ''}${run ? ' is-run' : ''}${drag?.kind === 'member' && drag.role === role.name && drag.use === m.use ? ' is-drag' : ''}`}
                          title={[nameOf(m.use), leftLabel(s), zh ? `运行 ${run} / ${cap}` : `${run} / ${cap} running`].filter(Boolean).join(' · ')}
                          onDragStart={(e) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', m.use); setDrag({ kind: 'member', role: role.name, use: m.use }); }}
                          onDragEnd={endDrag}
                          onClick={(e) => openMenu(e, memberMenu(role, m))}>
                          {s.local ? <HubLogoTile id={m.use} size={22} /> : <span className="nx-dr-m-neox"><img src={brandMarkRingUrl()} alt="" draggable={false} /></span>}
                          <span className="nx-dr-m-n">{nameOf(m.use)}</span>
                          {s.left != null && !s.off && <Ring pct={s.left} />}
                          <span className="nx-dr-dots" aria-hidden>{Array.from({ length: Math.min(cap, 8) }, (_, k) => <i key={k} className={k < run ? 'on' : ''} />)}</span>
                        </button>
                      </React.Fragment>
                    );
                  })}
                  {dropHere && drop!.index >= role.members.length && <i className="nx-dr-caret" aria-hidden />}
                  {role.members.length < MAX_MEMBERS && (
                    <button type="button" className="nx-dr-add" aria-label={zh ? '添加成员' : 'Add member'} title={zh ? '添加成员' : 'Add member'} onClick={(e) => openMenu(e, addMenu(role))}>
                      <svg viewBox="0 0 12 12" width="11" height="11" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden><path d="M6 2v8M2 6h8" /></svg>
                    </button>
                  )}
                </div>
                <button type="button" className="nx-dr-del" aria-label={zh ? '删除角色' : 'Delete role'} title={zh ? '删除角色' : 'Delete role'}
                  onClick={() => saveRoster({ ...roster, roles: roster.roles.filter((x) => x !== role) })}>
                  <svg viewBox="0 0 12 12" width="10" height="10" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden><path d="M3 3l6 6M9 3 3 9" /></svg>
                </button>
              </div>
            );
          })}
          {roster.roles.length < MAX_ROLES && (
            <div className={`nx-dr-role is-new${roleDrop === roster.roles.length ? ' is-drop-before' : ''}`}
              onDragOver={(e) => { if (drag?.kind === 'role') { e.preventDefault(); setRoleDrop(roster.roles.length); } }}
              onDrop={(e) => { if (drag?.kind === 'role') { e.preventDefault(); saveRoster(moveRole(roster, drag.role, roster.roles.length)); endDrag(); } }}>
              <span className="nx-dr-branch" aria-hidden />
              <button type="button" className="nx-dr-newrole" onClick={() => {
                const name = newRoleName(roster, zh);
                saveRoster({ ...roster, roles: [...roster.roles, { name, members: [], by: 'user', at: Date.now() }] }, () => {
                  window.setTimeout(() => { const els = root?.querySelectorAll<HTMLInputElement>('.nx-dr-name'); const el = els?.[els.length - 1]; el?.focus(); el?.select(); }, 30);
                });
              }}>{zh ? '+ 角色' : '+ Role'}</button>
            </div>
          )}
        </>)}
      </div>

      {menu && <ContextMenu at={menu.at} items={menu.items} onClose={() => setMenu(null)} />}
    </div>
  );
};

export default DirectorConfigView;
