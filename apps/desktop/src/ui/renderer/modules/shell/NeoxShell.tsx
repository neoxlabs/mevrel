import React, { useState, useCallback, useEffect, useLayoutEffect, useMemo, useRef, type ReactNode } from 'react';
import TopBar from './TopBar';
import { ProjectTrustBanner } from './ProjectTrustBanner';
import { useTopBarSlotOccupant } from './TopBarSlot';
import IconRail, { SidebarAccountRow, SidebarFeatureRow, SidebarFileRow, type RailKey } from './IconRail';
import { NeoxModePicker } from './NeoxModePicker';
import { EDITION_AGENT_MODES } from '@mevrel/platform/runtime/agentMode.js';
import Sidebar, { type SessionItem } from './Sidebar';
import { type RightPanelProps } from './RightPanel';
import TaskDetailPopover from './TaskDetailPopover';
import {
  ShellResizer,
  computeRightMaxForViewport,
  computeSidebarMaxForViewport,
  readSidebarWidth,
  readRightWidth,
  SIDEBAR_DEFAULT,
  RESIZER_STORAGE_KEY_SIDEBAR,
  RESIZER_STORAGE_KEY_RIGHT,
} from './ShellResizer';
import { shellPerf } from '../../perf/shellPerf';
import { getGlobalLanguage, useI18n } from '../../hooks/useI18n';
import { useDockTools } from './useDockTools';
import { usePanelLayout, useActivePanelTab } from '../../state/panelLayoutStore';
import { useSurfaces, useActiveSurfaceId } from '../../state/surfaceStore';
import { useSurfaceAutoFloat, surfaceFitsBeside, windowWidthForSurface, SURFACE_SPLIT_MIN } from './useSurfaceAutoFloat';
import { dispatchHint } from '../../components/notifyEvents';
import SurfaceFloatFrame from './SurfaceFloatFrame';
import './clay-studio.css';
import './type-system.css';

/* ============================================================
 * NeoxShell — 5 区 grid 主容器
 *
 *   ┌─────────────────────────────────────┐ topbar
 *   ├──┬──────┬─────────────────┬────────┤
 *   │Ra│ Side │      Main       │ Right  │
 *   │il│      │  (children)     │ Panel  │
 *   └──┴──────┴─────────────────┴────────┘
 *
 *   - 只负责布局 + 左轨/顶部/侧栏/右栏的组装
 *   - main 区的内容由调用方通过 children 传入
 *   - 左轨的 activeKey 由调用方控制 (完全可控), 不给默认 state
 * ============================================================ */

/* ============================================================
 * Shell 内置 loading 骨架 — 替代旧的"Loading workspace"暗色弹层
 *   · 顶部细进度条 (indeterminate 滑动)
 *   · 主区出消息流 + composer 骨架
 *   · 不阻塞 sidebar / right panel — 它们各自渲染真实数据(可能为空也没事)
 * ============================================================ */
const ShellLoadingSkeleton: React.FC = () => {
  return (
    <div className="neox-shell__loading" aria-live="polite" aria-busy="true">
      <div className="neox-shell__loading-bar">
        <div className="neox-shell__loading-bar__inner" />
      </div>
      <div className="neox-shell__loading-stage">
        <span className="neox-shell__loading-spinner" aria-hidden="true" />
        <span>{getGlobalLanguage() === 'zh' ? '正在打开工作空间' : 'Opening workspace'}</span>
        <span className="neox-shell__loading-dots" aria-hidden="true">
          <span>.</span><span>.</span><span>.</span>
        </span>
      </div>
      <div className="neox-shell__loading-body">
        <div className="neox-shell__skel-row" style={{ width: '38%' }} />
        <div className="neox-shell__skel-row" style={{ width: '72%' }} />
        <div className="neox-shell__skel-msg">
          <div className="neox-shell__skel-avatar" />
          <div className="neox-shell__skel-msg-body">
            <div className="neox-shell__skel-row" style={{ width: '54%' }} />
            <div className="neox-shell__skel-row" style={{ width: '88%' }} />
          </div>
        </div>
        <div className="neox-shell__skel-msg">
          <div className="neox-shell__skel-avatar" />
          <div className="neox-shell__skel-msg-body">
            <div className="neox-shell__skel-row" style={{ width: '46%' }} />
          </div>
        </div>
        <div className="neox-shell__skel-msg">
          <div className="neox-shell__skel-avatar" />
          <div className="neox-shell__skel-msg-body">
            <div className="neox-shell__skel-row" style={{ width: '64%' }} />
            <div className="neox-shell__skel-row" style={{ width: '40%' }} />
          </div>
        </div>
        <div className="neox-shell__skel-composer">
          <div className="neox-shell__skel-row" style={{ width: '34%', height: 12 }} />
          <div className="neox-shell__skel-row" style={{ width: '90%', height: 14 }} />
        </div>
      </div>
    </div>
  );
};

export interface NeoxShellProps {
  /** 工作区切换/打开过程中渲染骨架占位, sidebar/right 仍照常渲染. */
  loading?: boolean;
  /** 当前激活的左轨项 */
  activeNav: RailKey;
  onChangeNav: (key: RailKey) => void;

  /** 顶栏 title (通常是 workspace 名) */
  title?: string;
  /** 顶栏中间的标题 (会话名 / 当前页名) */
  workTitle?: string;
  onOpenSettings?: () => void;
  onToggleTheme?: () => void;

  agentMode?: 'work' | 'code' | 'pilot' | null;

  /** 侧栏会话 */
  sessions?: SessionItem[];
  /** 首次会话加载是否仍 inflight. Sidebar 据此决定显示骨架行还是真实"无会话"空状态. */
  sessionsLoading?: boolean;
  activeSessionId?: string | null;
  /** active session 是否流式中. Sidebar SessionRow 据此显 "进行中" 高亮.
   *  从 runtime.streaming 透传, **不打进 SessionItem** — 避免 streaming chunk 抖动整列. */
  streaming?: boolean;
  /** per-session 运行态 — Sidebar 用来给"切走的会话"也显示转圈. */
  runningSessionIds?: ReadonlySet<string>;
  onNewSession?: () => void;
  /** Sidebar "+ 新建任务 ▼" caret 菜单 → "在云端新建". undefined 时 caret 不渲染. */
  onNewCloudSession?: () => void;
  onSelectSession?: (id: string) => void;
  onRenameSession?: (id: string, name: string) => void;
  onDeleteSession?: (id: string) => void;
  onExportSession?: (id: string) => void;
  onPushSessionToCloud?: (id: string) => void;
  onPullSessionToLocal?: (id: string) => void;

  /** 当前生效模式 — Work / Code 两个会话池严格隔离, 侧栏只列这一池 */
  currentAgentMode?: 'work' | 'code' | 'pilot';
  /** 右键"移动到文件夹…" (仅 Code 会话) — 只改会话 workspacePath 标签 */
  onMoveSessionToWorkspace?: (id: string, target: { path: string }) => void;
  modeHomes?: { work?: string };

  /** 多工作区分组 — 当前工作区 / 最近列表 / 切换 / 添加 / 移除 / 管理 */
  currentWorkspace?: { path: string; name: string; roots?: string[] };
  recentWorkspaces?: Array<{ path: string; name: string; roots?: string[] }>;
  onSelectWorkspace?: (path: string, opts?: { silent?: boolean }) => void;
  onAddWorkspace?: () => void;
  onRemoveWorkspace?: (path: string) => void;
  onRenameWorkspace?: (path: string, newName: string) => void;
  onShowWorkspacePanel?: () => void;
  onCreateSessionInWorkspace?: (path: string) => void;
  onManageWorkspaces?: () => void;
  onOpenKnowledgeBase?: () => void;
  onOpenSkills?: () => void;
  onOpenMcp?: () => void;
  onOpenLibrary?: () => void;
  onOpenTeam?: () => void;
  onOpenImageStudio?: () => void;
  onOpenFileExplorer?: () => void;
  onNewImageSession?: () => void;
  onOpenPlugins?: () => void;
  onOpenTools?: () => void;
  /** 定时任务页 (12-03, 左轨) */
  onOpenAutomations?: () => void;
  activeUtility?: 'knowledge' | 'library' | 'image' | 'team' | 'plugins' | 'skills' | 'mcp' | 'automations' | null;

  /** 完全替换默认 sessions Sidebar (文件树 / Git / 工作区面板) */
  sidebarOverride?: ReactNode;

  /** 右栏 override */
  rightPanel?: Partial<RightPanelProps> | ReactNode;

  /** 右栏折叠控制 */
  rightPanelCollapsed?: boolean;
  onToggleRightPanel?: () => void;

  /** 左侧 sessions sidebar 折叠 */
  sidebarCollapsed?: boolean;
  onToggleSidebar?: () => void;

  fullPage?: boolean;
  /** Workspace pane geometry; independent of Surface placement and the active color theme. */
  workspaceLayout?: 'edge' | 'cards';

  /** 重页面切换/右栏展开时使用瞬时布局提交，避免 grid 列宽动画拖着 Monaco/Timeline 重排掉帧。 */
  layoutInstant?: boolean;

  /** TopBar 右侧操作 — 由调用方决定怎么响应 (帮助 / 通知按钮都自管 dropdown 不需暴露) */
  onSearch?: (query?: string) => void;
  /** 头像菜单「我的账户」点击 — 应跳设置页 Account tab */
  onOpenAccount?: () => void;

  /** 主内容 */
  children: ReactNode;
}

const isRightPanelNode = (x: unknown): x is ReactNode => {
  return React.isValidElement(x) || typeof x === 'string' || typeof x === 'number';
};

type RightSurfaceMotion = 'closed' | 'opening' | 'open' | 'closing';
const RIGHT_SURFACE_MOTION_MS = 260;
type SidebarMotion = 'closed' | 'opening' | 'open' | 'closing';
const SIDEBAR_MOTION_MS = 260;

const NeoxShellImpl: React.FC<NeoxShellProps> = ({
  fullPage = false,
  workspaceLayout = 'edge',
  activeNav,
  onChangeNav,
  title,
  workTitle,
  onOpenSettings,
  agentMode,
  sessions,
  sessionsLoading = false,
  activeSessionId,
  streaming = false,
  runningSessionIds,
  onNewSession,
  onNewCloudSession,
  onSelectSession,
  onRenameSession,
  onDeleteSession,
  onExportSession,
  onPushSessionToCloud,
  onPullSessionToLocal,
  currentAgentMode,
  onMoveSessionToWorkspace,
  modeHomes,
  currentWorkspace,
  recentWorkspaces,
  onSelectWorkspace,
  onAddWorkspace,
  onRemoveWorkspace,
  onRenameWorkspace,
  onShowWorkspacePanel,
  onCreateSessionInWorkspace,
  onManageWorkspaces,
  onOpenKnowledgeBase,
  onOpenSkills,
  onOpenMcp,
  onOpenLibrary,
  onOpenTeam,
  onOpenImageStudio,
  onOpenFileExplorer,
  onNewImageSession,
  onOpenPlugins,
  onOpenTools,
  onOpenAutomations,
  activeUtility,
  sidebarOverride,
  rightPanel,
  rightPanelCollapsed = false,
  onToggleRightPanel,
  sidebarCollapsed = false,
  onToggleSidebar,
  layoutInstant = false,
  onSearch,
  onOpenAccount,
  loading,
  children,
}) => {
  /* 用户拖动出来的列宽 (CSS var 覆盖) — sidebar/right 各自持久化, 启动从 localStorage 读.
   * null = 未拖动过, 让 CSS 默认值 (var(--neox-sidebar-width) clamp(280,25vw,480) / right clamp(420,50vw,900)) 生效. */
  const [sidebarW, setSidebarW] = useState<number | null>(() => readSidebarWidth());
  const [rightW, setRightW] = useState<number | null>(() => readRightWidth());

  const [sessHist, setSessHist] = useState<{ ids: string[]; idx: number }>(() => (
    activeSessionId ? { ids: [activeSessionId], idx: 0 } : { ids: [], idx: -1 }
  ));
  const sessHistNavRef = useRef<string | null>(null);
  /* 裁剪已删除或失效的会话 ID，避免 < > 后退/前进游标与存活 sessions 脱节 */
  useEffect(() => {
    if (!sessions || sessions.length === 0) return;
    const live = new Set(sessions.map((s) => s.id));
    setSessHist((prev) => {
      if (prev.ids.length === 0) return prev;
      let nextIdx = prev.idx;
      const nextIds: string[] = [];
      for (let i = 0; i < prev.ids.length; i++) {
        const id = prev.ids[i]!;
        if (live.has(id)) {
          nextIds.push(id);
        } else if (i <= prev.idx) {
          nextIdx -= 1;
        }
      }
      if (nextIds.length === prev.ids.length) return prev;
      if (nextIds.length === 0) {
        return activeSessionId && live.has(activeSessionId)
          ? { ids: [activeSessionId], idx: 0 }
          : { ids: [], idx: -1 };
      }
      const clampedIdx = Math.max(0, Math.min(nextIds.length - 1, nextIdx));
      return { ids: nextIds, idx: clampedIdx };
    });
  }, [sessions, activeSessionId]);
  useEffect(() => {
    if (!activeSessionId) return;
    if (sessHistNavRef.current === activeSessionId) {
      sessHistNavRef.current = null;
      return;
    }
    sessHistNavRef.current = null;
    setSessHist((prev) => {
      if (prev.ids[prev.idx] === activeSessionId) return prev;
      const sliced = prev.ids.slice(0, prev.idx + 1);
      sliced.push(activeSessionId);
      const trimmed = sliced.length > 40 ? sliced.slice(sliced.length - 40) : sliced;
      return { ids: trimmed, idx: trimmed.length - 1 };
    });
  }, [activeSessionId]);
  const canGoBack = sessHist.idx > 0 && !!onSelectSession;
  const canGoForward = sessHist.idx >= 0 && sessHist.idx < sessHist.ids.length - 1 && !!onSelectSession;
  const navigateHistory = useCallback((dir: -1 | 1) => {
    if (!onSelectSession) return;
    const live = sessions && sessions.length > 0 ? new Set(sessions.map((s) => s.id)) : null;
    let nextIdx = sessHist.idx + dir;
    while (nextIdx >= 0 && nextIdx < sessHist.ids.length) {
      const candidate = sessHist.ids[nextIdx];
      if (candidate && (!live || live.has(candidate))) {
        sessHistNavRef.current = candidate;
        setSessHist((prev) => ({ ...prev, idx: nextIdx }));
        onSelectSession(candidate);
        return;
      }
      nextIdx += dir;
    }
  }, [onSelectSession, sessHist, sessions]);
  const handleSessionBack = useCallback(() => navigateHistory(-1), [navigateHistory]);
  const handleSessionForward = useCallback(() => navigateHistory(1), [navigateHistory]);
  /* inline 写一个"user override" var, CSS 那边 default 用 var(--*-user, calc(...)) fallback —
   *   旧实现直接覆盖 --neox-sidebar-width / --neox-rightpanel-width 本身, 优先级永远赢, default
   *   calc 1:1 / 1:2:2 永远不会生效. 现在拆开: 没拖时 user var 不存在 fallback 到 default. */
  const rootStyle: React.CSSProperties & Record<string, string> = {};
  if (sidebarW !== null) rootStyle['--neox-shell-sidebar-user'] = `${sidebarW}px`;
  if (rightW !== null) rootStyle['--neox-shell-right-user'] = `${rightW}px`;
  if (fullPage) {
    rootStyle['--neox-rail-width'] = '0px';
    rootStyle['--neox-sidebar-width'] = '0px';
    rootStyle['--neox-rightpanel-width'] = '0px';
  }
  const sidebarVisible = !sidebarCollapsed;
  /* 左轨中段那排工具 (12-03 从侧栏底部「工具」弹格搬上轨) */
  const { isZh: railZh } = useI18n();
  const railTools = useDockTools({ onOpenSettings, onOpenSkills, onOpenMcp, onOpenKnowledgeBase, onOpenImageStudio, onOpenPlugins, onOpenLibrary, onOpenTeam, onOpenAutomations }, railZh);
  /* panelLayout 必须在这儿就拿到 —— rightPanelVisible 要用它 (见下一行的说明)。
   * 原来它声明在三十行之后, 跟 panelTab 放在一起。 */
  const storedPanelLayout = usePanelLayout();
  const surfaceSqueezedOut = useSurfaceAutoFloat(storedPanelLayout === 'split' || storedPanelLayout === 'swap', sidebarW, sidebarCollapsed);
  const panelLayout = storedPanelLayout;
  /* Settings covers the workspace; it isn't a request to close the user's Surface.
   * Keep its ordinary motion/width state behind the page so Back restores it without replaying an open. */
  const rightPanelVisible = !surfaceSqueezedOut && (panelLayout === 'tabs' || !rightPanelCollapsed);
  const handleToggleRightPanel = useCallback(async () => {
    const sideBySide = storedPanelLayout === 'split' || storedPanelLayout === 'swap';
    const opening = rightPanelCollapsed || surfaceSqueezedOut;
    if (sideBySide && opening && !surfaceFitsBeside(window.innerWidth, sidebarW, sidebarCollapsed)) {
      const surfaceW = Math.max(SURFACE_SPLIT_MIN, rightW ?? 420);
      const need = windowWidthForSurface(sidebarW, sidebarCollapsed, surfaceW);
      const api = (window as any).neox;
      const r = typeof api?.windowEnsureWidth === 'function'
        ? await api.windowEnsureWidth(need).catch(() => null) as { ok?: boolean } | null
        : null;
      if (!r?.ok) {
        dispatchHint(railZh ? '窗口太窄, 放不下右栏 —— 收起左侧栏或拉宽窗口' : 'Window too narrow for the side panel — collapse the sidebar or widen the window');
        return;
      }
      /* 右栏本来就是开着的 (只是被挤掉了), 窗口变宽它自己就出来, 别再把它关掉 */
      if (!rightPanelCollapsed) return;
    }
    onToggleRightPanel?.();
  }, [storedPanelLayout, rightPanelCollapsed, surfaceSqueezedOut, sidebarW, sidebarCollapsed, rightW, railZh, onToggleRightPanel]);
  const showSidebarResizer = sidebarVisible;
  const rootRef = useRef<HTMLDivElement>(null);
  const sidebarWRef = useRef<number | null>(sidebarW);
  const rightWRef = useRef<number | null>(rightW);
  const [sidebarMotion, setSidebarMotion] = useState<SidebarMotion>(() => (
    sidebarVisible ? 'open' : 'closed'
  ));
  const [rightSurfaceMotion, setRightSurfaceMotion] = useState<RightSurfaceMotion>(() => (
    rightPanelVisible ? 'open' : 'closed'
  ));
  const effectiveSidebarMotion: SidebarMotion = sidebarVisible
    ? (sidebarMotion === 'closing' || sidebarMotion === 'closed' ? 'opening' : sidebarMotion)
    : (sidebarMotion === 'opening' || sidebarMotion === 'open' ? 'closing' : sidebarMotion);
  const effectiveRightSurfaceMotion: RightSurfaceMotion = rightPanelVisible
    ? (rightSurfaceMotion === 'closing' || rightSurfaceMotion === 'closed' ? 'opening' : rightSurfaceMotion)
    : (rightSurfaceMotion === 'opening' || rightSurfaceMotion === 'open' ? 'closing' : rightSurfaceMotion);
  const panelTab = useActivePanelTab();
  const hasHoistedTabs = useTopBarSlotOccupant() !== null;
  const sidebarLayoutCollapsed = sidebarCollapsed;
  const sidebarContentMounted = sidebarVisible || effectiveSidebarMotion !== 'closed';
  const rightPanelLayoutVisible = rightPanelVisible || rightSurfaceMotion !== 'closed';
  const hasSurface = !fullPage && rightPanelLayoutVisible;
  /* 悬浮版面 Surface 是浮层, 没有列边可拖 —— 拉伸走浮层自己的右下角 */
  const showRightResizer = rightPanelVisible && panelLayout !== 'tabs' && panelLayout !== 'float';
  sidebarWRef.current = sidebarW;
  rightWRef.current = rightW;

  useLayoutEffect(() => {
    const reduceMotion =
      typeof window !== 'undefined'
      && typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (sidebarVisible) {
      setSidebarMotion((prev) => (prev === 'open' ? 'open' : 'opening'));
      if (reduceMotion) {
        setSidebarMotion('open');
        return;
      }
      const timer = window.setTimeout(() => setSidebarMotion('open'), SIDEBAR_MOTION_MS);
      return () => window.clearTimeout(timer);
    }

    setSidebarMotion((prev) => (prev === 'closed' ? 'closed' : 'closing'));
    if (reduceMotion) {
      setSidebarMotion('closed');
      return;
    }
    const timer = window.setTimeout(() => setSidebarMotion('closed'), SIDEBAR_MOTION_MS);
    return () => window.clearTimeout(timer);
  }, [sidebarVisible]);

  useLayoutEffect(() => {
    const reduceMotion =
      typeof window !== 'undefined'
      && typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (rightPanelVisible) {
      setRightSurfaceMotion((prev) => (prev === 'open' ? 'open' : 'opening'));
      if (reduceMotion) {
        setRightSurfaceMotion('open');
        return;
      }
      const timer = window.setTimeout(() => setRightSurfaceMotion('open'), RIGHT_SURFACE_MOTION_MS);
      return () => window.clearTimeout(timer);
    }

    setRightSurfaceMotion((prev) => (prev === 'closed' ? 'closed' : 'closing'));
    if (reduceMotion) {
      setRightSurfaceMotion('closed');
      return;
    }
    const timer = window.setTimeout(() => setRightSurfaceMotion('closed'), RIGHT_SURFACE_MOTION_MS);
    return () => window.clearTimeout(timer);
  }, [rightPanelVisible]);

  useEffect(() => {
    const root = rootRef.current;
    if (!root || typeof ResizeObserver === 'undefined') return;
    let count = 0;
    let raf = 0;
    const observer = new ResizeObserver((entries) => {
      count += entries.length;
      if (raf) return;
      raf = window.requestAnimationFrame(() => {
        raf = 0;
        if (count > 1) {
          shellPerf.mark('shell-resize-observer-batch', {
            count,
            rightPanelCollapsed,
            sidebarCollapsed,
          });
        }
        count = 0;
      });
    });
    observer.observe(root);
    return () => {
      if (raf) window.cancelAnimationFrame(raf);
      observer.disconnect();
    };
  }, [rightPanelCollapsed, sidebarCollapsed]);


  /* window resize 时把已保存的列宽 clamp 回合法范围。
   * 关键优化:
   *   1. ref 读最新 width, listener 不因 sidebarW/rightW 变化反复重挂。
   *   2. rAF 合并同帧多个 resize 事件, 一帧最多一次 setState/clamp。
   *   3. resize 进行期间给 .neox-shell 挂 .is-resizing → shell.css 里 `.is-resizing *`
   *      规则瞬间杀掉所有 transition (尤其要命的 `grid-template-columns 320ms`)。
   *      去掉这条动画后, 拖窗口 grid 直接吃新的列宽, 不再每帧插值 → 60fps 拖动。
   *      最后一次 resize 事件后 120ms 清掉 class, 让正常 layout 动画恢复。 */
  useEffect(() => {
    if (typeof window === 'undefined') return;
    let raf = 0;
    let stopTimer: number | null = null;
    let eventCount = 0;
    let resizingClassOn = false;
    let resizeSamplerOn = false;
    const setResizingClass = (on: boolean) => {
      const root = rootRef.current;
      if (!root || on === resizingClassOn) return;
      resizingClassOn = on;
      root.classList.toggle('is-resizing', on);
      root.classList.toggle('is-window-resizing', on);
    };
    const clampWidths = () => {
      const start = performance.now();
      const currentSidebarW = sidebarWRef.current;
      const currentRightW = rightWRef.current;
      const currentRight = showRightResizer ? (currentRightW ?? 600) : 0;
      const currentSidebar = sidebarCollapsed ? 0 : (currentSidebarW ?? 360);
      const sidebarCap = computeSidebarMaxForViewport(currentRight);
      const nextSidebar = currentSidebarW !== null && currentSidebarW > sidebarCap ? sidebarCap : currentSidebarW;
      const rightCap = computeRightMaxForViewport(Math.min(currentSidebar, sidebarCap));
      const nextRight = currentRightW !== null && currentRightW > rightCap ? rightCap : currentRightW;
      if (nextSidebar !== currentSidebarW) setSidebarW(nextSidebar);
      if (nextRight !== currentRightW) setRightW(nextRight);
      const cost = performance.now() - start;
      if (eventCount > 2 || cost > 4 || nextSidebar !== currentSidebarW || nextRight !== currentRightW) {
        shellPerf.mark('shell-window-resize-clamp', {
          events: eventCount,
          cost: Number(cost.toFixed(2)),
          sidebarCap,
          rightCap,
          sidebarChanged: nextSidebar !== currentSidebarW,
          rightChanged: nextRight !== currentRightW,
        });
      }
    };
    const flushResizeClamp = () => {
      raf = 0;
      clampWidths();
      eventCount = 0;
    };
    const scheduleResizingOff = () => {
      if (stopTimer !== null) window.clearTimeout(stopTimer);
      stopTimer = window.setTimeout(() => {
        stopTimer = null;
        setResizingClass(false);
        if (resizeSamplerOn) {
          resizeSamplerOn = false;
          shellPerf.stopSampler('window-resize-settled', {
            rightPanelCollapsed,
            sidebarCollapsed,
          });
        }
      }, 260);
    };
    const onResize = () => {
      eventCount += 1;
      if (!resizeSamplerOn) {
        resizeSamplerOn = true;
        shellPerf.startSampler('window-resize', {
          rightPanelCollapsed,
          sidebarCollapsed,
        });
      }
      if (!resizingClassOn) setResizingClass(true);
      scheduleResizingOff();
      if (raf) return;
      raf = window.requestAnimationFrame(flushResizeClamp);
    };
    window.addEventListener('resize', onResize, { passive: true });
    /* mount 时直接同步 clamp 一次, 不进 resize 流水线 (不挂 .is-resizing). */
    clampWidths();
    return () => {
      window.removeEventListener('resize', onResize);
      if (raf) window.cancelAnimationFrame(raf);
      if (stopTimer !== null) window.clearTimeout(stopTimer);
      if (resizeSamplerOn) shellPerf.stopSampler('window-resize-cleanup');
      setResizingClass(false);
    };
  }, [sidebarCollapsed, showRightResizer]);

  /* 只在用户显式折叠/展开侧栏或右栏时重算默认比例；瞬态缩窄窗口 (surfaceSqueezedOut)
   * 或进出全页工具 (fullPage) 不得清零用户保存在 localStorage 的列宽。 */
  const prevUserTopologyRef = useRef<{ sidebar: boolean; right: boolean } | null>(null);
  useEffect(() => {
    if (
      sidebarMotion === 'opening'
      || sidebarMotion === 'closing'
      || rightSurfaceMotion === 'opening'
      || rightSurfaceMotion === 'closing'
    ) {
      return;
    }
    const cur = { sidebar: sidebarCollapsed, right: rightPanelCollapsed };
    const prev = prevUserTopologyRef.current;
    prevUserTopologyRef.current = cur;
    if (!prev) return;
    if (prev.sidebar === cur.sidebar && prev.right === cur.right) return;
    if (sidebarW !== null) setSidebarW(null);
    if (rightW !== null) setRightW(null);
    try {
      window.localStorage.removeItem(RESIZER_STORAGE_KEY_SIDEBAR);
      window.localStorage.removeItem(RESIZER_STORAGE_KEY_RIGHT);
    } catch { /* ignore */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sidebarCollapsed, rightPanelCollapsed, sidebarMotion, rightSurfaceMotion]);

  /* 布局自适应 hint 已移除 — 不再弹 toast 打扰用户. */

  /* 同步模式到 <html>, 让 createPortal 挂在 document.body 上的弹窗/菜单 (模型选择、回复风格、右键菜单)
   * 也能一致拿到对应专版的强调色与质感。 */
  useEffect(() => {
    const html = document.documentElement;
    if (agentMode) html.dataset.agentMode = agentMode;
    else delete html.dataset.agentMode;
  }, [agentMode]);

  const activeSurfaces = useSurfaces(activeSessionId);
  const activeSurfaceId = useActiveSurfaceId(activeSessionId);
  const activeSurfaceKind = activeSurfaces.find((s) => s.id === activeSurfaceId)?.kind ?? activeSurfaces[0]?.kind;
  const filesNavActive = !activeUtility && (activeNav === 'explorer' || (rightPanelVisible && activeSurfaceKind === 'files'));

  const hasSidebarBrand = EDITION_AGENT_MODES.length > 1 && agentMode !== 'pilot';
  const sidebarBrandNode = useMemo(
    () => (hasSidebarBrand ? <NeoxModePicker currentMode={agentMode ?? null} /> : undefined),
    [hasSidebarBrand, agentMode],
  );
  const sidebarFeatureNode = useMemo(
    () => (agentMode !== 'pilot' ? (
      <SidebarFeatureRow
        activeKey={activeNav}
        onSelect={onChangeNav}
        tools={railTools}
        activeUtility={activeUtility}
        showFileNav={agentMode !== 'work'}
        onSelectSession={onSelectSession}
        onOpenImageStudio={onOpenImageStudio}
      />
    ) : undefined),
    [agentMode, activeNav, onChangeNav, railTools, activeUtility, onSelectSession, onOpenImageStudio],
  );
  const handleOpenFilesNav = useCallback(() => onChangeNav?.('explorer'), [onChangeNav]);
  const sidebarFileNode = useMemo(
    () => (agentMode !== 'pilot' && agentMode !== 'work'
      ? <SidebarFileRow active={filesNavActive} onOpen={handleOpenFilesNav} />
      : undefined),
    [agentMode, filesNavActive, handleOpenFilesNav],
  );
  const sidebarFooterNode = useMemo(
    () => (agentMode !== 'pilot' ? <SidebarAccountRow onOpenSettings={onOpenSettings} onShowWorkspacePanel={onShowWorkspacePanel} /> : undefined),
    [agentMode, onOpenSettings, onShowWorkspacePanel],
  );

  return (
    <div
      ref={rootRef}
      className={`neox-shell${sidebarLayoutCollapsed ? ' is-sidebar-collapsed' : ''}${hasSidebarBrand ? ' has-sidebar-brand' : ''}${hasSurface ? ' has-surface' : ''}${layoutInstant || fullPage ? ' is-layout-instant' : ''}${fullPage ? ' is-fullpage' : ''}${hasHoistedTabs ? ' has-hoisted-tabs' : ''}${agentMode === 'pilot' ? ' is-pilot' : ''}${activeUtility || fullPage ? ' is-utility-page' : ''}`}
      /* 版面 (timeline / Surface 谁在左谁在右, 或者只留一个) —— 交换靠 CSS 改
         grid-column, 组件树一动不动 (见 panelLayoutStore 的说明)。 */
      data-agent-mode={agentMode}
      data-workspace-layout={workspaceLayout}
      data-panel-layout={panelLayout}
      data-panel-tab={panelLayout === 'tabs' ? (fullPage ? 'timeline' : panelTab) : undefined}
      data-sidebar-motion={effectiveSidebarMotion}
      style={rootStyle}
    >
      <TopBar
        title={title}
        workTitle={workTitle}
        agentMode={agentMode}
        rightPanelCollapsed={rightPanelCollapsed}
        onToggleRightPanel={onToggleRightPanel ? () => { void handleToggleRightPanel(); } : undefined}
        onSearch={onSearch}
        onOpenAccount={onOpenAccount}
        onOpenSettings={onOpenSettings}
        onShowWorkspacePanel={onShowWorkspacePanel}
        sidebarCollapsed={sidebarCollapsed}
        onToggleSidebar={onToggleSidebar}
        onGoHome={onManageWorkspaces}
        onNewSession={onNewSession}
        canGoBack={canGoBack}
        canGoForward={canGoForward}
        onGoBack={onSelectSession ? handleSessionBack : undefined}
        onGoForward={onSelectSession ? handleSessionForward : undefined}
      />
      <div className="neox-shell__glass-card">
        <IconRail
          activeKey={activeNav}
          onSelect={onChangeNav}
          onOpenSettings={onOpenSettings}
          onShowWorkspacePanel={onShowWorkspacePanel}
          tools={railTools}
          activeUtility={activeUtility}
          showFileNav={agentMode !== 'work'}
          onSelectSession={onSelectSession}
          onOpenImageStudio={onOpenImageStudio}
        />
        {!sidebarContentMounted ? (
          <aside className="neox-sidebar neox-shell__sidebar neox-sidebar--placeholder" data-motion="closed" aria-hidden="true" />
        ) : sidebarOverride
          ? <aside className="neox-sidebar neox-shell__sidebar neox-sidebar--ide" data-motion={effectiveSidebarMotion} style={{ padding: 0, display: 'flex', flexDirection: 'column' }}>{sidebarOverride}</aside>
          : (
          <Sidebar
            brand={sidebarBrandNode}
            featureRow={sidebarFeatureNode}
            fileRow={sidebarFileNode}
            footer={sidebarFooterNode}
            motion={effectiveSidebarMotion}
            sessions={sessions}
            sessionsLoading={sessionsLoading}
            activeSessionId={activeSessionId}
            streaming={streaming}
            runningSessionIds={runningSessionIds}
            onNewSession={onNewSession}
            onNewCloudSession={onNewCloudSession}
            onSelectSession={onSelectSession}
            onRenameSession={onRenameSession}
            onDeleteSession={onDeleteSession}
            onExportSession={onExportSession}
            onPushSessionToCloud={onPushSessionToCloud}
            onPullSessionToLocal={onPullSessionToLocal}
            currentAgentMode={currentAgentMode}
            onMoveSessionToWorkspace={onMoveSessionToWorkspace}
            modeHomes={modeHomes}
            onOpenPlugins={onOpenPlugins}
            onOpenAutomations={onOpenAutomations}
            onOpenTools={onOpenTools}
            onOpenSettings={onOpenSettings}
            currentWorkspace={currentWorkspace}
            recentWorkspaces={recentWorkspaces}
            onSelectWorkspace={onSelectWorkspace}
            onAddWorkspace={onAddWorkspace}
            onRemoveWorkspace={onRemoveWorkspace}
            onRenameWorkspace={onRenameWorkspace}
            onShowWorkspacePanel={onShowWorkspacePanel}
            onCreateSessionInWorkspace={onCreateSessionInWorkspace}
            onManageWorkspaces={onManageWorkspaces}
            onOpenKnowledgeBase={onOpenKnowledgeBase}
            onSearch={onSearch}
            onOpenSkills={onOpenSkills}
            onOpenMcp={onOpenMcp}
            onOpenLibrary={onOpenLibrary}
            onOpenTeam={onOpenTeam}
            onOpenImageStudio={onOpenImageStudio}
            onOpenFileExplorer={onOpenFileExplorer}
            onNewImageSession={onNewImageSession}
            activeUtility={activeUtility}
          />
        )}
        <main className="neox-shell__main">
          <div className="neox-shell__dragstrip" aria-hidden="true" />
          {!fullPage && !activeUtility && (
            <ProjectTrustBanner workspacePath={currentWorkspace?.path} zh={getGlobalLanguage() === 'zh'} />
          )}
          {loading ? <ShellLoadingSkeleton /> : children}
        </main>
        {/* 右栏 = Surface 系统(产出物画布/浏览器/图表/...). 外部传 rightPanel 节点 (SurfacePanel);
         *   收起时 grid-template-columns 右列塌缩为 0, 不占空间. */}
        <div
          className="neox-shell__right neox-shell__right--surface-slot"
          data-motion={fullPage ? 'closed' : effectiveRightSurfaceMotion}
          inert={fullPage || undefined}
          aria-hidden={fullPage || undefined}
        >
          {isRightPanelNode(rightPanel) ? rightPanel : null}
          {panelLayout === 'float' && rightPanelVisible && (
            <SurfaceFloatFrame rootRef={rootRef} zh={getGlobalLanguage() === 'zh'} />
          )}
        </div>

        {/* 列宽 splitter 放进真实白雾卡片内，位置和裁剪都以卡片为准。 */}
        {!fullPage && showSidebarResizer && (
          <ShellResizer
            side="sidebar"
            width={sidebarW ?? SIDEBAR_DEFAULT}
            onChange={setSidebarW}
            getDynamicMax={() => {
              if (!showRightResizer) return computeSidebarMaxForViewport(0);
              const el = rootRef.current?.querySelector('.neox-shell__right');
              const measured = el instanceof HTMLElement ? el.getBoundingClientRect().width : NaN;
              return computeSidebarMaxForViewport(
                Number.isFinite(measured) && measured > 0 ? measured : (rightW ?? 600),
              );
            }}
          />
        )}
        {!fullPage && showRightResizer && (
          <ShellResizer
            side="right"
            width={rightW ?? 600}
            onChange={setRightW}
            inverted={panelLayout === 'swap'}
            getDynamicMax={() => {
              if (sidebarCollapsed) return computeRightMaxForViewport(0);
              const el = rootRef.current?.querySelector('.neox-shell__sidebar');
              const measured = el instanceof HTMLElement ? el.getBoundingClientRect().width : NaN;
              return computeRightMaxForViewport(
                Number.isFinite(measured) && measured > 0 ? measured : (sidebarW ?? SIDEBAR_DEFAULT),
              );
            }}
          />
        )}
      </div>

      <TaskDetailPopover {...(isRightPanelNode(rightPanel) ? {} : ((rightPanel as Partial<RightPanelProps>) ?? {}))} />
    </div>
  );
};

/* ============================================================
 * NeoxShellAuto — 带内置 activeNav state 的懒人包装
 *   调用方只关心 children / session / onNewSession, 不想管左轨
 * ============================================================ */

export const NeoxShell = React.memo(NeoxShellImpl);
NeoxShell.displayName = 'NeoxShell';

export const NeoxShellAuto: React.FC<Omit<NeoxShellProps, 'activeNav' | 'onChangeNav'> & {
  defaultNav?: RailKey;
}> = ({ defaultNav = 'home', ...rest }) => {
  const [activeNav, setActiveNav] = useState<RailKey>(defaultNav);
  const handleChange = useCallback((k: RailKey) => setActiveNav(k), []);
  return (
    <NeoxShell
      {...rest}
      activeNav={activeNav}
      onChangeNav={handleChange}
    />
  );
};

export default NeoxShell;
