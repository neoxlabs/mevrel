/**
 * 模式模块注册表 —— 一套客户端, 办公 / 编码 / Pilot 之外的模式以模块方式挂进来 (现在没有)。
 *
 *   · 模块自己住在自己的目录, 启动时经唯一注册点 (renderer/main.tsx) 报名;
 *     共享代码只认这张表, 不 import 模块目录。
 *   · 报了名不等于显示: 切换器只列「已开通」的模式 (billing/modeEntitlements.ts), 没开通的完全不露出。
 *   · 当前模式是某个模块时, 外壳各处 (顶栏字标、首页招呼语、起手卡片、侧栏叫法) 问这张表要它的版本;
 *     问不到 (办公 / 编码 / Pilot) 就用组件原来那份 —— 内置模式零变化。
 */
import type React from 'react';
import { Fragment, createElement, useEffect, useReducer } from 'react';

export interface ModeModule {
  id: string;
  /** 切换器分段上的字 (办公 / 编码 / Pilot 那三段是 Work / Code / Pilot) */
  label: (zh: boolean) => string;
  /** 模式切换器里那一格: 亮 / 暗两版字标 */
  brand: { light: string; dark: string; alt: string };
  hint: (zh: boolean) => string;
  /** 首次引导「你开通了这些模式」那页的卡片: 陶土图 + 两行能干什么 */
  onboarding?: { art: string; lines: (zh: boolean) => [string, string] };
  /** 顶栏左上 (当前模式是它时) */
  TopbarBrand?: React.ComponentType<{ onGoHome?: () => void }>;
  /** 首页招呼语 + 副标题 */
  homeGreeting?: (zh: boolean) => { title: string; sub: string };
  /** 首页输入框下的起手卡片 */
  Starters?: React.ComponentType<{ isZh: boolean }>;
  /** 侧栏 / 工作台里「项目」的叫法 */
  projectsLabel?: (zh: boolean) => string;
  /** 输入框占位提示 */
  composerPlaceholder?: (zh: boolean) => string;
  /** 新会话默认名 */
  newChatName?: (now: Date, zh: boolean) => string;
  /** 设置页只留这些 tab (白名单, 值是 SettingsPage 的 tab id); 不填 = 跟办公一样。
   *  导航、设置搜索、深链落点都按它过, 一项都不剩的分组连组头一起不出。 */
  settingsTabs?: readonly string[];
  /** 模块自己的设置页, 排在「偏好」组; id 也要写进 settingsTabs 才显示 */
  settingsPages?: readonly ModeSettingsPage[];
  /**
   * 第一次进这个模式时要用户确认的告知 (如: AI 输出须专业人士复核)。
   * version 变了会再问一次; onDecline = 用户不同意, 外壳切回办公模式。
   */
  entryNotice?: { version: string; Component: React.ComponentType<{ zh: boolean; onAccept: () => void; onDecline: () => void }> };
  productIntro?: { product: string; title: (zh: boolean) => string; sub: (zh: boolean) => string; items: (zh: boolean) => Array<{ art: string; title: string; sub: string }> };
  /** 叠在内置模式上的模块 (见 OverlayModeParts); 不填 = 独立模式 */
  overlay?: OverlayModeParts;
}

export interface ModeSettingsPage {
  /** tab id, 跟内置 tab 不重名 (如 <模块>-recording) */
  id: string;
  label: (zh: boolean) => string;
  /** 搜索用关键词 (中英都放) */
  keywords?: string;
  icon: 'mic' | 'doc' | 'agents';
  Component: React.ComponentType<{ zh: boolean }>;
}

/**
 * 叠在内置模式上的模块 (11-30, Orch 用): 选它 = 底层还是 baseMode (会话池 / 工作区 / 时间线都照 baseMode),
 * 外加这个模块的几处替换。模块自己认领一部分会话 (claimsSession), 侧栏规则:
 *   · 这个模块激活 → 只列它认领的会话
 *   · 没有模块激活 (纯 baseMode) → 被任何模块认领的会话都不列 (各看各的, 不串)
 */
export interface OverlayModeParts {
  baseMode: 'work' | 'code' | 'pilot';
  /** 这个会话归不归本模块 */
  claimsSession?: (sessionId: string) => boolean;
  /** 认领集合变化时通知外壳重算 (返回取消订阅) */
  subscribe?: (cb: () => void) => () => void;
  /** 侧栏会话标题前的小标 (如 Agent logo) */
  SessionLeading?: React.ComponentType<{ sessionId: string; size?: number }>;
  /** 侧栏「刚做完」卡片右边的缩略图 (认领的会话用它替掉按标题猜的插画; 有它时标题前不再画小标) */
  SessionArt?: React.ComponentType<{ sessionId: string }>;
  /**
   * 会话右键菜单 (认领的会话): items 排在最前 (后面跟一条分隔线), hide 里列的 Neox 自带项去掉
   * (如外部 Agent 跑的会话没有「推到云端继续」「移到其他模式」)。
   */
  sessionMenu?: {
    items: (sessionId: string, zh: boolean) => OverlayMenuItem[];
    hide?: string[];
  };
  /** 「新建任务」: 有这个就不直接建, 先弹它 (anchor = 按钮位置); 建会话由模块自己做 */
  NewTaskMenu?: React.ComponentType<{ anchor: DOMRect; zh: boolean; onClose: () => void }>;
  /** 输入框里的模型胶囊: 本模块认领的会话用它替掉 Neox 的模型选择 / 思考档 / Director (那一轮不是 Neox 的模型在跑) */
  ComposerModelSlot?: React.ComponentType<OverlayComposerSlotProps>;
  /** 哪些会话由 ComposerModelSlot 接管 (不填 = 认领的全部); 例: Orch 里 Neox 自己当主力的会话仍用 Neox 的模型选择 */
  ownsComposer?: (sessionId: string) => boolean;
  /** 主区时间线上叠一层 (本模块认领的会话): 例如「时间线 / 原生终端」切换。
   *  渲染成时间线的兄弟节点 (绝对定位盖在卡片上) —— 时间线本身不动, 切会话不重挂 */
  SessionLayer?: React.ComponentType<{ sessionId: string }>;
  /** 右栏: 本模块激活时替掉 Surface 启动台 (例: Orch 右卡 = 同一任务里并排的其他 Agent + 改动) */
  RightPanel?: React.ComponentType<{ sessionId: string | null; workspacePath: string | null }>;
}

const modules = new Map<string, ModeModule>();

export function registerModeModule(m: ModeModule): void {
  modules.set(m.id, m);
}

/* ── 当前激活的叠加模块 (存本机; 发行版可在启动时钉死) ── */
const ACTIVE_KEY = 'neox.mode.overlay';
let activeOverlay: string | null = (() => { try { return localStorage.getItem(ACTIVE_KEY); } catch { return null; } })();
const overlayListeners = new Set<() => void>();

export function getActiveOverlayId(): string | null {
  return activeOverlay && modules.get(activeOverlay)?.overlay ? activeOverlay : null;
}

export function getActiveOverlay(): (ModeModule & { overlay: OverlayModeParts }) | null {
  const id = getActiveOverlayId();
  return id ? (modules.get(id) as ModeModule & { overlay: OverlayModeParts }) : null;
}

export function setActiveOverlay(id: string | null): void {
  if (id === activeOverlay) return;
  activeOverlay = id;
  try { if (id) localStorage.setItem(ACTIVE_KEY, id); else localStorage.removeItem(ACTIVE_KEY); } catch { /* ignore */ }
  for (const l of overlayListeners) l();
}

export function subscribeOverlay(cb: () => void): () => void {
  overlayListeners.add(cb);
  const subs = [...modules.values()].map((m) => m.overlay?.subscribe?.(cb)).filter(Boolean) as Array<() => void>;
  return () => { overlayListeners.delete(cb); subs.forEach((u) => u()); };
}

/** 侧栏用: 当前视角下这个会话该不该列出来 */
export function sessionVisibleInOverlay(sessionId: string): boolean {
  const active = getActiveOverlay();
  if (active) return active.overlay.claimsSession?.(sessionId) ?? true;
  for (const m of modules.values()) if (m.overlay?.claimsSession?.(sessionId)) return false;
  return true;
}

export function getModeModule(id: string | null | undefined): ModeModule | undefined {
  return id ? modules.get(id) : undefined;
}

export function listModeModules(): ModeModule[] {
  return [...modules.values()];
}

/** 测试用 */
export function __resetModeModulesForTests(): void {
  modules.clear();
}

/** React: 当前叠加模块 + 认领集合变化时重渲染 */
export function useActiveOverlay(): (ModeModule & { overlay: OverlayModeParts }) | null {
  const [, bump] = useReducer((x: number) => x + 1, 0);
  useEffect(() => subscribeOverlay(bump), []);
  return getActiveOverlay();
}

/** 输入框: 这个会话归某个叠加模块、且它带了模型胶囊 → 返回胶囊组件 (调用方用它替掉 Neox 自己的模型选择) */
/**
 * 输入框把 Neox 自己的模型状态交给胶囊 —— 叠加模块接管了胶囊, 但这一轮仍是 Neox 引擎在跑时 (如 Orch 里的 neox-1),
 * 胶囊要能列 / 选 Neox 的模型、调思考档。只给形状, 不暴露输入框内部。
 */
export interface OverlayComposerHost {
  models: Array<{ id: string; name: string; providerId?: string }>;
  selectedId?: string;
  select: (id: string) => void;
  /** 这个模型这一轮要发的档 */
  effortOf: (modelId: string) => string | undefined;
  setEffort: (modelId: string, level: string) => void;
}
/** 叠加模块往会话右键菜单里加的项 (跟 ContextMenuItem 同形的子集, 不让模块依赖菜单组件) */
export interface OverlayMenuItem {
  id: string;
  label: string;
  icon?: React.ReactNode;
  disabled?: boolean;
  onClick?: () => void;
  submenu?: OverlayMenuItem[];
}

/** 会话右键菜单: 认领这个会话的叠加模块要加 / 要藏的项 */
export function overlaySessionMenu(sessionId: string, zh: boolean): { items: OverlayMenuItem[]; hide: Set<string> } {
  const o = getActiveOverlay()?.overlay;
  if (!o?.sessionMenu || !o.claimsSession?.(sessionId)) return { items: [], hide: new Set() };
  return { items: o.sessionMenu.items(sessionId, zh), hide: new Set(o.sessionMenu.hide ?? []) };
}

export interface OverlayComposerSlotProps { sessionId: string; zh: boolean; host?: OverlayComposerHost }

export function useOverlayComposerSlot(sessionId: string | null | undefined): React.ComponentType<OverlayComposerSlotProps> | null {
  const [, bump] = useReducer((x: number) => x + 1, 0);
  useEffect(() => subscribeOverlay(bump), []);
  if (!sessionId) return null;
  for (const m of modules.values()) {
    const o = m.overlay;
    if (o?.ComposerModelSlot && o.claimsSession?.(sessionId) && (o.ownsComposer?.(sessionId) ?? true)) return o.ComposerModelSlot;
  }
  return null;
}

/** 主区: 时间线原样放第一位; 会话归某个叠加模块且它带了 SessionLayer → 后面叠上它 */
export function OverlaySessionView({ sessionId, children }: { sessionId: string | null | undefined; children: React.ReactNode }): React.ReactElement {
  const [, bump] = useReducer((x: number) => x + 1, 0);
  useEffect(() => subscribeOverlay(bump), []);
  let layer: React.ReactElement | null = null;
  if (sessionId) {
    for (const [id, m] of modules) {
      const L = m.overlay?.SessionLayer;
      if (L && m.overlay?.claimsSession?.(sessionId)) { layer = createElement(L, { key: `layer:${id}`, sessionId }); break; }
    }
  }
  return createElement(Fragment, null, children, layer);
}

/** 右栏: 当前激活的叠加模块带了 RightPanel 就用它, 否则用 fallback (Surface) */
export function OverlayRightPanel({ sessionId, workspacePath, fallback }: { sessionId: string | null; workspacePath: string | null; fallback: React.ReactNode }): React.ReactElement {
  const ov = useActiveOverlay();
  const P = ov?.overlay.RightPanel;
  return P ? createElement(P, { sessionId, workspacePath }) : createElement(Fragment, null, fallback);
}

/** 侧栏会话标题前: 当前叠加模块的小标 (没有就不渲染) */
/** 侧栏卡片缩略图: 这个会话归叠加模块且它带了 SessionArt → 它的组件; 否则 null (调用方画自己的) */
export function useOverlaySessionArt(sessionId: string): React.ComponentType<{ sessionId: string }> | null {
  const ov = useActiveOverlay();
  const o = ov?.overlay;
  return o?.SessionArt && o.claimsSession?.(sessionId) ? o.SessionArt : null;
}

export function OverlaySessionLeading({ sessionId, size }: { sessionId: string; size?: number }): React.ReactElement | null {
  const ov = useActiveOverlay();
  const C = ov?.overlay.SessionLeading;
  return C ? createElement(C, { sessionId, size }) : null;
}
