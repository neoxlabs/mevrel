import React from 'react';
import { createPortal } from 'react-dom';
import { useI18n } from '../../hooks/useI18n';
import { SidebarToolDock, type DockTool } from './SidebarToolDock';
import AvatarMenu from './AvatarMenu';
import { UiSlot } from './uiSlots';
import './sidebar-rail.css';
import { NavIcon } from './sidebarNavIcons';

/* 左轨 / 左侧栏当前面板: 会话列表 (agent) · 文件树 (explorer) · Git (git); 其余是历史取值 */
export type RailKey =
  | 'home'
  | 'agent'
  | 'workflow'
  | 'team'
  | 'history'
  | 'settings'
  | 'explorer'
  | 'git';

const S = (d: React.ReactNode) => (
  <svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{d}</svg>
);
const NAV: Array<{ key: RailKey; zh: string; en: string; icon: React.ReactNode; codeOnly?: boolean }> = [
  { key: 'agent', zh: '会话', en: 'Chats', icon: S(<path d="M4 5.5A2.5 2.5 0 0 1 6.5 3h7A2.5 2.5 0 0 1 16 5.5v5a2.5 2.5 0 0 1-2.5 2.5H9l-3.5 3v-3A2.5 2.5 0 0 1 4 10.5z" />) },
  { key: 'explorer', zh: '文件', en: 'Files', codeOnly: true, icon: S(<path d="M3.5 6V15a1.5 1.5 0 0 0 1.5 1.5h10A1.5 1.5 0 0 0 16.5 15V8A1.5 1.5 0 0 0 15 6.5H10L8.5 4.5H5A1.5 1.5 0 0 0 3.5 6z" />) },
  { key: 'git', zh: 'Git', en: 'Git', codeOnly: true, icon: S(<><circle cx="6" cy="5" r="1.8" /><circle cx="6" cy="15" r="1.8" /><circle cx="14" cy="8" r="1.8" /><path d="M6 6.8v6.4M14 9.8c0 2.6-8 1.8-8 3.4" /></>) },
];

interface IconRailProps {
  activeKey?: RailKey;
  onSelect?: (key: RailKey) => void;
  onOpenSettings?: () => void;
  onShowWorkspacePanel?: () => void;
  /** 轨中段那排工具 (useDockTools) */
  tools?: DockTool[];
  activeUtility?: string | null;
  /** 有没有文件 / Git 面板 (Work 没有) */
  showFileNav?: boolean;
  onSelectSession?: (id: string) => void;
  onOpenImageStudio?: () => void;
  onOpenAutomations?: () => void;
}

const IconRailImpl: React.FC<IconRailProps> = ({
  activeKey = 'agent',
  onSelect,
  onOpenSettings,
  onShowWorkspacePanel,
  tools,
  activeUtility,
  showFileNav = true,
  onSelectSession,
  onOpenImageStudio,
  onOpenAutomations,
}) => {
  const { isZh } = useI18n();
  /* 开着工具页时, 「会话」不算选中 —— 一条轨上只亮一个 */
  const navActive = activeUtility ? null : activeKey;
  return (
    <nav className="neox-rail neox-shell__rail" aria-label={isZh ? '主导航' : 'Main navigation'}>
      {NAV.filter((n) => showFileNav || !n.codeOnly).map((n) => {
        const label = isZh ? n.zh : n.en;
        return (
          <button
            key={n.key}
            type="button"
            className={`neox-rail__btn${navActive === n.key ? ' is-active' : ''}`}
            title={label}
            aria-label={label}
            aria-pressed={navActive === n.key}
            onClick={() => onSelect?.(n.key)}
          >
            {n.icon}
          </button>
        );
      })}
      {onOpenAutomations && (
        <button
          type="button"
          className={`neox-rail__btn${activeUtility === 'automations' ? ' is-active' : ''}`}
          title={isZh ? '定时任务' : 'Scheduled tasks'}
          aria-label={isZh ? '定时任务' : 'Scheduled tasks'}
          aria-pressed={activeUtility === 'automations'}
          onClick={onOpenAutomations}
        >
          {S(<><circle cx="10" cy="10" r="6.5" /><path d="M10 6.5V10l2.5 1.5" /></>)}
        </button>
      )}
      {tools && tools.length > 0 && (
        <>
          <span className="neox-rail__sep" aria-hidden="true" />
          <SidebarToolDock
            variant="rail"
            tools={tools}
            active={activeUtility}
            zh={isZh}
            onSelectSession={onSelectSession}
            onOpenImageStudio={onOpenImageStudio}
          />
        </>
      )}
      <div className="neox-rail__spacer" />
      {/* Skydive 语音操控悬浮条快捷入口 (⌘⇧K 同款) */}
      <SkydiveRailButton zh={isZh} />
      {/* 通知铃铛 —— 插槽名沿用 topbar.notifications, 发行版注册的组件不变 */}
      <span className="neox-rail__notif"><UiSlot name="topbar.notifications" props={{}} /></span>
      <button
        type="button"
        className="neox-rail__btn"
        title={isZh ? '设置' : 'Settings'}
        aria-label={isZh ? '设置' : 'Settings'}
        onClick={() => onOpenSettings?.()}
      >
        {S(<><path d="M8.23 4.37L8.57 2.54A7.6 7.6 0 0 1 11.43 2.54L11.77 4.37A5.9 5.9 0 0 1 13.29 5.11L14.94 4.23A7.6 7.6 0 0 1 16.73 6.46L15.5 7.88A5.9 5.9 0 0 1 15.88 9.52L17.6 10.27A7.6 7.6 0 0 1 16.96 13.05L15.09 12.98A5.9 5.9 0 0 1 14.04 14.3L14.53 16.1A7.6 7.6 0 0 1 11.95 17.35L10.84 15.84A5.9 5.9 0 0 1 9.16 15.84L8.05 17.35A7.6 7.6 0 0 1 5.47 16.1L5.96 14.3A5.9 5.9 0 0 1 4.91 12.98L3.04 13.05A7.6 7.6 0 0 1 2.4 10.27L4.12 9.52A5.9 5.9 0 0 1 4.5 7.88L3.27 6.46A7.6 7.6 0 0 1 5.06 4.23L6.71 5.11A5.9 5.9 0 0 1 8.23 4.37Z" /><circle cx="10" cy="10" r="2.4" /></>)}
      </button>
      {/* 账户: 'iconrail.footer' 插槽 (带账号的发行版 = 头像菜单, 往右弹; 公开构建 = 本地入口竖排) */}
      <div className="neox-rail__acct">
        <AvatarMenu variant="rail" onOpenAccount={onOpenSettings} onOpenSettings={onOpenSettings} onShowWorkspacePanel={onShowWorkspacePanel} />
      </div>
    </nav>
  );
};

/* ── 12-10 侧栏改版 (对标 WorkBuddy): 侧栏展开时不要左轨, 轨上的东西进侧栏 ──
 *   功能行: 会话 · 文件 · Git + 工具架 (技能 / MCP / 知识库 / 图片…), 横排一行图标, 放在「新建任务…定时任务」四行下面
 *   底部行: 头像 · 通知 · 设置
 *   侧栏收起时还是窄轨 (IconRail), 入口不丢。 */
export const SidebarFeatureRow: React.FC<Omit<IconRailProps, 'onOpenSettings' | 'onShowWorkspacePanel' | 'onOpenAutomations'>> = ({
  activeKey = 'agent', onSelect, tools, activeUtility, showFileNav = true, onSelectSession, onOpenImageStudio,
}) => {
  /* 侧栏顶部 6 行菜单: 新建任务 / 文件 / 插件 / 定时任务 (Sidebar 自己画) + 技能 + 更多 (收拢 Git · MCP · 知识库 · 图片 · 团队) */
  void onSelectSession; void onOpenImageStudio;
  const { isZh } = useI18n();
  const [more, setMore] = React.useState<DOMRect | null>(null);
  const skills = tools?.find((t) => t.id === 'skills');
  const rest = (tools ?? []).filter((t) => !['skills', 'plugins', 'automations'].includes(t.id));
  const nav = NAV.filter((n) => n.key !== 'agent' && n.key !== 'explorer' && (showFileNav || !n.codeOnly));
  const navActive = activeUtility ? null : activeKey;
  React.useEffect(() => {
    if (!more) return;
    const close = (e: MouseEvent) => { if (!(e.target as HTMLElement).closest('.neox-feat__pop, .neox-feat__more')) setMore(null); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setMore(null); };
    document.addEventListener('mousedown', close); document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', esc); };
  }, [more]);
  const row = (key: string, label: string, icon: React.ReactNode, onClick: () => void, active = false, extra?: string) => (
    <button key={key} type="button" className={`neox-sidebar__newchat neox-sidebar__nav-row${active ? ' is-active' : ''}${extra ? ` ${extra}` : ''}`} onClick={onClick} title={label}>
      <span className="neox-sidebar__newchat-label">{label}</span>
      <span className="neox-sidebar__newchat-plus" aria-hidden="true">{icon}</span>
    </button>
  );
  const activePopTool = rest.find((t) => t.id === activeUtility);
  const moreActive = !!activePopTool || nav.some((n) => n.key === navActive);
  const moreLabel = activePopTool
    ? `${isZh ? '更多' : 'More'} · ${activePopTool.label}`
    : (isZh ? '更多' : 'More');
  const toolIcon = (id: string) =>
    RAIL_TOOL_ICONS[id] ?? S(<circle cx="10" cy="10" r="6" />);
  return (
    <div className="neox-feat">
      {skills && row('skills', skills.label, NavIcon.skills, () => skills.onClick?.(), activeUtility === 'skills')}
      {row('more', moreLabel,
        NavIcon.more,
        () => setMore((m) => (m ? null : (document.querySelector('.neox-feat__more') as HTMLElement | null)?.getBoundingClientRect() ?? null)),
        moreActive || !!more, 'neox-feat__more')}
      {more && (() => {
        const popW = 188;
        const estH = (nav.length + rest.length) * 32 + 18;
        const left = Math.max(8, Math.min(more.left, window.innerWidth - popW - 8));
        const top = Math.max(8, Math.min(more.bottom + 4, window.innerHeight - estH - 8));
        return createPortal(
          <div className="neox-feat__pop" role="menu" style={{ left, top, width: popW }}>
            {nav.map((n) => (
              <button key={n.key} type="button" role="menuitem" className={navActive === n.key ? 'is-on' : ''} onClick={() => { setMore(null); onSelect?.(n.key); }}>
                {n.icon}<span>{isZh ? n.zh : n.en}</span>
              </button>
            ))}
            {nav.length > 0 && rest.length > 0 && <div className="neox-feat__sep" role="separator" />}
            {rest.map((t) => (
              <button key={t.id} type="button" role="menuitem" className={activeUtility === t.id ? 'is-on' : ''} disabled={t.disabled} onClick={() => { setMore(null); t.onClick?.(); }}>
                {toolIcon(t.id)}<span>{t.label}</span>
              </button>
            ))}
          </div>,
          document.body,
        );
      })()}
    </div>
  );
};

const RAIL_TOOL_ICONS: Record<string, React.ReactNode> = {
  mcp: S(<path d="M7 3v4M13 3v4M5 7h10v3a5 5 0 0 1-10 0zM10 15v2.5" />),
  knowledge: S(<path d="M4 4.5A1.5 1.5 0 0 1 5.5 3H15v12H5.5A1.5 1.5 0 0 0 4 16.5zM4 16.5A1.5 1.5 0 0 0 5.5 18H15v-3" />),
  image: S(<><rect x="3" y="4" width="14" height="12" rx="2" /><circle cx="7.5" cy="8.5" r="1.4" /><path d="m3.5 14 4-3.5 3 2.5 2.5-2 3.5 3" /></>),
  library: S(<><rect x="3" y="3.5" width="14" height="4" rx="1.2" /><path d="M4.5 7.5V16h11V7.5M8 11h4" /></>),
  team: S(<><circle cx="7.5" cy="7" r="2.5" /><path d="M3 16a4.5 4.5 0 0 1 9 0" /><circle cx="14" cy="8" r="2" /><path d="M13 12.2a3.8 3.8 0 0 1 4.5 3.8" /></>),
};

export const SidebarFileRow: React.FC<{ active: boolean; onOpen: () => void }> = ({ active, onOpen }) => {
  const { isZh } = useI18n();
  return (
    <button type="button" className={`neox-sidebar__newchat neox-sidebar__nav-row${active ? ' is-active' : ''}`} onClick={onOpen} title={isZh ? '文件' : 'Files'}>
      <span className="neox-sidebar__newchat-label">{isZh ? '文件' : 'Files'}</span>
      <span className="neox-sidebar__newchat-plus" aria-hidden="true">{NavIcon.files}</span>
    </button>
  );
};

/** Skydive 语音操控悬浮条一键开关 (⌘⇧K 同款，放在左下角账户行与折叠左轨)
 *  点击直接打开并进入语音监听/指令就绪态（再点收起），使用专属 Sonic-Delta 标志。 */
const SkydiveRailButton: React.FC<{ zh: boolean }> = ({ zh }) => {
  const [active, setActive] = React.useState(false);
  const [pillVisible, setPillVisible] = React.useState(false);

  React.useEffect(() => {
    const api = (window as any).neox;
    if (!api?.skydiveGetState) return;
    let disposed = false;
    void api.skydiveGetState().then((snap: any) => {
      if (!disposed && snap) {
        setActive(!!snap.active);
        if (typeof snap.pillVisible === 'boolean') setPillVisible(snap.pillVisible);
      }
    }).catch(() => {});
    const off = typeof api.onSkydiveState === 'function'
      ? api.onSkydiveState((snap: any) => {
          if (!disposed && snap) {
            setActive(!!snap.active);
            if (typeof snap.pillVisible === 'boolean') setPillVisible(snap.pillVisible);
          }
        })
      : undefined;
    return () => {
      disposed = true;
      off?.();
    };
  }, []);

  if (typeof (window as any).neox?.skydiveToggle !== 'function') return null;

  return (
    <button
      type="button"
      className={`neox-rail__btn neox-rail__skydive${active ? ' is-active' : pillVisible ? ' is-open' : ''}`}
      title={zh ? 'Skydive · 全双工语音操控电脑 (⌘⇧K)' : 'Skydive · Full-duplex voice control (⌘⇧K)'}
      aria-label={zh ? 'Skydive 语音操控' : 'Skydive voice control'}
      aria-pressed={active || pillVisible}
      onClick={() => {
        void (window as any).neox.skydiveToggle(true).then((res: any) => {
          if (res && typeof res.visible === 'boolean') setPillVisible(res.visible);
          if (res?.state) setActive(!!res.state.active);
        }).catch(() => {});
      }}
    >
      {S(
        <>
          {/* Skydive 专属 Sonic-Delta 图标：超音速俯冲指针 + 双层同心声波弧 */}
          <path d="M3.2 4.2 14.4 9.4 9.7 10.9 8.0 16.4Z" fill="currentColor" fillOpacity="0.16" />
          <path d="M11.75 5.75A4.4 4.4 0 0 1 14.85 8.85" />
          <path d="M12.1 2.95A7.2 7.2 0 0 1 17.65 8.5" />
        </>,
      )}
      {(active || pillVisible) && <span className="neox-rail__skydive-dot" aria-hidden="true" />}
    </button>
  );
};

export const SidebarAccountRow: React.FC<Pick<IconRailProps, 'onOpenSettings' | 'onShowWorkspacePanel'>> = ({ onOpenSettings, onShowWorkspacePanel }) => {
  const { isZh } = useI18n();
  return (
    <div className="neox-acct-row">
      {/* 头像 + 名字一整块, 点开账户面板 (12-11 对标 WorkBuddy); 占满到图标前 */}
      <div className="neox-rail__acct neox-acct-row__main">
        <AvatarMenu variant="row" onOpenAccount={onOpenSettings} onOpenSettings={onOpenSettings} onShowWorkspacePanel={onShowWorkspacePanel} />
      </div>
      <SkydiveRailButton zh={isZh} />
      <span className="neox-rail__notif"><UiSlot name="topbar.notifications" props={{}} /></span>
      <button type="button" className="neox-rail__btn" title={isZh ? '设置' : 'Settings'} aria-label={isZh ? '设置' : 'Settings'} onClick={() => onOpenSettings?.()}>
        {S(<><path d="M8.23 4.37L8.57 2.54A7.6 7.6 0 0 1 11.43 2.54L11.77 4.37A5.9 5.9 0 0 1 13.29 5.11L14.94 4.23A7.6 7.6 0 0 1 16.73 6.46L15.5 7.88A5.9 5.9 0 0 1 15.88 9.52L17.6 10.27A7.6 7.6 0 0 1 16.96 13.05L15.09 12.98A5.9 5.9 0 0 1 14.04 14.3L14.53 16.1A7.6 7.6 0 0 1 11.95 17.35L10.84 15.84A5.9 5.9 0 0 1 9.16 15.84L8.05 17.35A7.6 7.6 0 0 1 5.47 16.1L5.96 14.3A5.9 5.9 0 0 1 4.91 12.98L3.04 13.05A7.6 7.6 0 0 1 2.4 10.27L4.12 9.52A5.9 5.9 0 0 1 4.5 7.88L3.27 6.46A7.6 7.6 0 0 1 5.06 4.23L6.71 5.11A5.9 5.9 0 0 1 8.23 4.37Z" /><circle cx="10" cy="10" r="2.4" /></>)}
      </button>
    </div>
  );
};

export const IconRail = React.memo(IconRailImpl);
IconRail.displayName = 'IconRail';

export default IconRail;
