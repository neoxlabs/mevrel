/**
 * computerOverlayHandlers — "computer use 被操控" 叠加层的 IPC
 *
 * 状态机见 computerOverlaySession.ts. 这里只负责执行 show / hide:
 *   driving → 亮罩, 整层穿透 (注入打到下面的应用; 停靠 Esc / 左上角退出钮)
 *   idle    → 立刻关罩, 鼠标归用户
 *
 * 通道:
 *   overlay:show / overlay:hide     生命周期
 *   overlay:state / overlay:pointer 主→叠加层
 *   overlay:hello / overlay:stop    叠加层→main
 *   overlay:set-ignore-mouse        仅 mac: 停在「退出」钮上时窗口收点击
 */

import { ipcMain, BrowserWindow, screen, app } from 'electron';
import {
  onComputerPointer,
  onSkydiveAnnotation,
  type SkydiveAnnotationEvent,
} from '@mevrel/platform/shared/computerPointerBus.js';
import { readFileSync, statSync, watch, writeFileSync, type FSWatcher } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  showOverlay,
  hideOverlay,
  getOverlayWindow,
  prewarmOverlay,
  setOverlayWanted,
  isOverlayWanted,
  setOverlayClickThrough,
} from '../services/computerOverlayWindowFactory.js';
import {
  classifyPointerAction,
  createOverlaySession,
  overlayHoldMs,
  reduceOverlaySession,
  type OverlaySessionState,
} from './computerOverlaySession.js';

export interface OverlayStatePayload {
  visible: boolean;
  app?: string;
  steps?: string[];
  activeIndex?: number;
}

export interface OverlayPointerPayload {
  app: string;
  action: string;
  label: string;
  x: number;
  y: number;
  phase: 'move' | 'act' | 'done';
  risk?: 'safe' | 'high';
}

interface RegisterComputerOverlayIpcHandlersOpts {
  isDev: boolean;
  dirname: string;
  onUserStop?: () => void;
}

let lastState: OverlayStatePayload = { visible: false };
let lastPointer: OverlayPointerPayload | null = null;
let lastAnnotation: SkydiveAnnotationEvent | null = null;
let annotationHideTimer: NodeJS.Timeout | null = null;
let overlaySession: OverlaySessionState = createOverlaySession();

export function pushOverlayState(win: BrowserWindow | null, state: OverlayStatePayload): void {
  lastState = {
    visible: !!state.visible,
    app: state.app,
    steps: state.steps,
    activeIndex: state.activeIndex,
  };
  const target = win && !win.isDestroyed() ? win : getOverlayWindow();
  if (target && !target.isDestroyed()) {
    target.webContents.send('overlay:state', lastState);
  }
}

export function pushOverlayPointer(win: BrowserWindow | null, evt: OverlayPointerPayload): void {
  lastPointer = evt;
  const target = win && !win.isDestroyed() ? win : getOverlayWindow();
  if (target && !target.isDestroyed()) {
    target.webContents.send('overlay:pointer', evt);
  }
}

export function pushOverlayAnnotation(win: BrowserWindow | null, evt: SkydiveAnnotationEvent): void {
  const clearedOnly = evt.annotations.length > 0 && evt.annotations.every((a) => a.kind === 'clear') && !evt.ghostTarget;
  lastAnnotation = clearedOnly ? null : evt;
  const target = win && !win.isDestroyed() ? win : getOverlayWindow();
  if (target && !target.isDestroyed()) {
    target.webContents.send('overlay:annotate', evt);
  }
}

export function registerComputerOverlayIpcHandlers(opts: RegisterComputerOverlayIpcHandlersOpts): void {
  ipcMain.handle('overlay:show', async () => {
    try {
      const win = await showOverlay({ isDev: opts.isDev, dirname: opts.dirname });
      if (!win) return { ok: false, error: 'overlay window unavailable' };
      setOverlayClickThrough(win, true);
      return { ok: true, windowId: win.id };
    } catch (err: any) {
      console.error('[computerOverlayHandlers] show failed:', err);
      return { ok: false, error: err?.message ?? String(err) };
    }
  });

  ipcMain.handle('overlay:hide', async () => {
    try {
      forceIdle();
      return { ok: true };
    } catch (err: any) {
      console.error('[computerOverlayHandlers] hide failed:', err);
      return { ok: false, error: err?.message ?? String(err) };
    }
  });

  ipcMain.on('overlay:hello', (e) => {
    if (!isFromOverlayWindow(e.sender.id)) return;
    const win = getOverlayWindow();
    if (!win || win.isDestroyed()) return;
    win.webContents.send('overlay:state', lastState);
    if (lastPointer) win.webContents.send('overlay:pointer', lastPointer);
    if (lastAnnotation) win.webContents.send('overlay:annotate', lastAnnotation);
    console.log(`[computerOverlay] 叠加层就绪, 补推 state(visible=${lastState.visible}) + pointer(${lastPointer ? lastPointer.action : '无'})`);
  });

  /* Windows: 整层永远穿透, 退出靠桥的钩子. mac 没有钩子, 才按热区关穿透. */
  ipcMain.on('overlay:set-ignore-mouse', (e, ignore: unknown) => {
    if (!isFromOverlayWindow(e.sender.id)) return;
    if (process.platform === 'win32') return;
    const win = getOverlayWindow();
    if (!win || win.isDestroyed()) return;
    setOverlayClickThrough(win, ignore !== false);
  });

  ipcMain.on('overlay:stop', (e) => {
    if (!isFromOverlayWindow(e.sender.id)) return;
    console.log('[computerOverlay] 用户点了停止');
    try { opts.onUserStop?.(); } catch (err) {
      console.warn('[computerOverlay] onUserStop failed:', err);
    }
    applySessionEvent('user_stop');
  });

  ipcMain.on('overlay:pointer', (_e, evt: OverlayPointerPayload) => {
    if (!evt || typeof evt.x !== 'number' || typeof evt.y !== 'number') return;
    pushOverlayPointer(getOverlayWindow(), evt);
  });

  ipcMain.handle('overlay:annotate', async (_e, evt: SkydiveAnnotationEvent) => {
    if (!evt || !Array.isArray(evt.annotations)) return { ok: false, error: 'invalid annotations payload' };
    dispatchAnnotationEvent(evt, opts);
    return { ok: true };
  });

  /* Computer Use / Skydive 按需权限引导 IPC（绝不在启动时自动弹系统设置） */
  ipcMain.handle('computer-use:check-access', async () => {
    const { checkComputerUseAccess } = await import('../../../plugins/computerUseAccess.js');
    return checkComputerUseAccess();
  });

  ipcMain.handle('computer-use:open-permission-pane', async (_e, payload: { pane?: 'accessibility' | 'screen' } = {}) => {
    const { openComputerUsePermissionPane } = await import('../../../plugins/computerUseAccess.js');
    return openComputerUsePermissionPane(payload?.pane === 'screen' ? 'screen' : 'accessibility');
  });

  ipcMain.handle('computer-use:prompt-guide', async (_e, payload: { source?: 'skydive' | 'tool' | 'settings'; reason?: string } = {}) => {
    const { checkComputerUseAccess } = await import('../../../plugins/computerUseAccess.js');
    const state = await checkComputerUseAccess();
    broadcastComputerUsePermissionGuide({
      source: payload?.source ?? 'settings',
      reason: payload?.reason,
      state,
    });
    return { ok: true, state };
  });

  attachToOsPointerBridge(opts);
  /* PERF P0-1: 不在 app.whenReady() t=0 抢跑创建全屏透明 alwaysOnTop 叠加窗口，
   * 避免冷启动多起一个完整 Chromium 渲染进程 + 5K 透明合成层；首次调用 Computer Use / Skydive 标注时按需创建。 */
}

export interface ComputerUsePermissionGuidePayload {
  source: 'skydive' | 'tool' | 'settings';
  reason?: string;
  startListening?: boolean;
  state: import('../../../plugins/computerUseAccess.js').ComputerUseAccessState;
}

const AUX_GUIDE_PAGES = ['/call.html', '/pet.html', '/pet3d.html', '/overlay.html', '/skydive.html'];

/** 向主窗口推送按需权限引导弹窗（并把主窗口带回前台，绝不直接强弹 macOS 系统设置） */
export function broadcastComputerUsePermissionGuide(payload: ComputerUsePermissionGuidePayload): void {
  const wins = BrowserWindow.getAllWindows().filter((w) => {
    if (!w || w.isDestroyed() || w.webContents.isDestroyed()) return false;
    const url = w.webContents.getURL();
    return !AUX_GUIDE_PAGES.some((p) => url.includes(p));
  });
  const target = wins.find((w) => w.isFocused()) ?? wins[0];
  if (target) {
    if (target.isMinimized()) target.restore();
    target.show();
    target.focus();
  }
  for (const w of wins) {
    try { w.webContents.send('computer-use:permission-guide', payload); } catch { /* ignore */ }
  }
}

const USER_STOP_FLAG = join(tmpdir(), 'neox-os-bridge.user-stop');

let idleTimer: NodeJS.Timeout | null = null;
let stopFlagTimer: NodeJS.Timeout | null = null;
let lastStopFlagMtime = 0;
let optsCached: RegisterComputerOverlayIpcHandlersOpts | null = null;
let offPointerBridge: (() => void) | null = null;
let offAnnotationBridge: (() => void) | null = null;

function dispatchAnnotationEvent(evt: SkydiveAnnotationEvent, opts: RegisterComputerOverlayIpcHandlersOpts): void {
  if (annotationHideTimer) {
    clearTimeout(annotationHideTimer);
    annotationHideTimer = null;
  }
  const clearedOnly = evt.annotations.length > 0 && evt.annotations.every((a) => a.kind === 'clear') && !evt.ghostTarget;
  if (clearedOnly) {
    pushOverlayAnnotation(getOverlayWindow(), evt);
    if (overlaySession.phase !== 'driving') hideOverlay();
    return;
  }
  const maxTtl = Math.max(
    evt.ttlMs ?? 6500,
    ...evt.annotations.map((a) => ('ttlMs' in a && typeof a.ttlMs === 'number' ? a.ttlMs : 0)),
  );
  void showOverlay(opts).then((win) => {
    if (!win || win.isDestroyed()) return;
    setOverlayClickThrough(win, true);
    pushOverlayAnnotation(win, evt);
    annotationHideTimer = setTimeout(() => {
      annotationHideTimer = null;
      lastAnnotation = null;
      if (overlaySession.phase !== 'driving') hideOverlay();
    }, maxTtl + 600);
  });
}

function toOverlayLocal(x: number, y: number): { x: number; y: number } {
  const win = getOverlayWindow();
  const b = win && !win.isDestroyed() ? win.getBounds() : { x: 0, y: 0 };
  if (process.platform === 'win32') {
    const dip = screen.screenToDipPoint({ x, y });
    return { x: dip.x - b.x, y: dip.y - b.y };
  }
  return { x: x - b.x, y: y - b.y };
}

function cursorOnOverlay(): { x: number; y: number } {
  const pt = screen.getCursorScreenPoint();
  const win = getOverlayWindow();
  const b = win && !win.isDestroyed() ? win.getBounds() : { x: 0, y: 0 };
  return { x: pt.x - b.x, y: pt.y - b.y };
}

function clearWatchdog(): void {
  if (idleTimer) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
}

function armWatchdog(ms: number): void {
  clearWatchdog();
  idleTimer = setTimeout(() => {
    idleTimer = null;
    applySessionEvent('session_end');
  }, ms);
}

function forceIdle(): void {
  overlaySession = createOverlaySession();
  syncStopFlagWatch();
  lastPointer = null;
  lastState = { visible: false, app: lastState.app };
  setOverlayWanted(false);
  clearWatchdog();
  const win = getOverlayWindow();
  if (win && !win.isDestroyed()) {
    pushOverlayState(win, lastState);
    setOverlayClickThrough(win, true);
  }
  hideOverlay();
}

function hideNow(): void {
  lastPointer = null;
  lastState = { visible: false, app: lastState.app };
  setOverlayWanted(false);
  clearWatchdog();
  const win = getOverlayWindow();
  if (win && !win.isDestroyed()) {
    pushOverlayState(win, lastState);
    setOverlayClickThrough(win, true);
  }
  hideOverlay();
}

function applySessionEvent(event: 'session_start' | 'session_end' | 'user_stop' | 'action'): 'show' | 'hide' | 'stay' {
  const next = reduceOverlaySession(overlaySession, event);
  overlaySession = next.state;
  if (next.command === 'hide') hideNow();
  syncStopFlagWatch();
  return next.command;
}

let stopFlagOnStop: (() => void) | null = null;
let stopFlagWatcher: FSWatcher | null = null;
function syncStopFlagWatch(): void {
  if (overlaySession.phase === 'driving') {
    if (stopFlagOnStop) armUserStopFlagWatch(stopFlagOnStop);
  } else {
    if (stopFlagWatcher) { try { stopFlagWatcher.close(); } catch { /* ignore */ } stopFlagWatcher = null; }
    if (stopFlagTimer) { clearInterval(stopFlagTimer); stopFlagTimer = null; }
  }
}

function armUserStopFlagWatch(onStop: () => void): void {
  stopFlagOnStop = onStop;
  if (stopFlagTimer || stopFlagWatcher || overlaySession.phase !== 'driving') return;
  try { writeFileSync(USER_STOP_FLAG, '0'); } catch { /* ignore */ }
  try { lastStopFlagMtime = statSync(USER_STOP_FLAG).mtimeMs; } catch { lastStopFlagMtime = Date.now(); }
  const check = () => {
    try {
      const st = statSync(USER_STOP_FLAG);
      if (st.mtimeMs <= lastStopFlagMtime) return;
      lastStopFlagMtime = st.mtimeMs;
      const v = readFileSync(USER_STOP_FLAG, 'utf8').trim();
      if (!v || v === '0') return;
      onStop();
    } catch { /* 旗标还没写 */ }
  };
  try {
    stopFlagWatcher = watch(USER_STOP_FLAG, () => check());
    stopFlagWatcher.on('error', () => { /* 交由低频兜底 */ });
  } catch { /* 平台不支持 watch 时退回兜底轮询 */ }
  stopFlagTimer = setInterval(check, 120);
}

function attachToOsPointerBridge(opts: RegisterComputerOverlayIpcHandlersOpts): void {
  if (optsCached) return;
  optsCached = opts;
  armUserStopFlagWatch(() => {
    try { opts.onUserStop?.(); } catch { /* ignore */ }
    applySessionEvent('user_stop');
  });
  try {
    const off = onComputerPointer((e) => {
      const kind = classifyPointerAction(e.action);
      if (kind === 'ignore') return;

      if (kind === 'user_stop') {
        try { opts.onUserStop?.(); } catch { /* ignore */ }
        applySessionEvent('user_stop');
        return;
      }

      const appName = e.app ?? lastState.app ?? '';
      const command = applySessionEvent(kind);

      if (kind === 'session_end') {
        return;
      }

      if (command === 'hide') return;

      lastState = { visible: true, app: appName };
      setOverlayWanted(true);
      const hold = overlayHoldMs(kind, e.label);
      if (hold != null) armWatchdog(hold);

      const { x: px, y: py } = e;
      const local = typeof px === 'number' && typeof py === 'number' && px >= 0 && py >= 0
        ? toOverlayLocal(px, py)
        : cursorOnOverlay();
      const payload: OverlayPointerPayload = {
        app: appName,
        action: e.action,
        label: e.label ?? '',
        x: local.x,
        y: local.y,
        phase: e.phase === 'move' ? 'move' : e.phase === 'done' ? 'done' : 'act',
        risk: e.risk ?? 'safe',
      };
      lastPointer = payload;

      void showOverlay(opts).then((win) => {
        if (!win || win.isDestroyed() || !isOverlayWanted()) return;
        setOverlayClickThrough(win, true);
        pushOverlayState(win, lastState);
        pushOverlayPointer(win, payload);
      });
    });
    offPointerBridge = off;
    offAnnotationBridge = onSkydiveAnnotation((evt) => {
      dispatchAnnotationEvent(evt, opts);
    });
  } catch (err: any) {
    console.warn('[computerOverlayHandlers] 指针事件订阅失败:', err?.message ?? err);
  }
}

export function detachComputerOverlayFromOsBridge(): void {
  offPointerBridge?.();
  offPointerBridge = null;
  offAnnotationBridge?.();
  offAnnotationBridge = null;
  if (annotationHideTimer) {
    clearTimeout(annotationHideTimer);
    annotationHideTimer = null;
  }
  clearWatchdog();
  if (stopFlagTimer) {
    clearInterval(stopFlagTimer);
    stopFlagTimer = null;
  }
  optsCached = null;
  overlaySession = createOverlaySession();
}

function isFromOverlayWindow(senderId: number): boolean {
  const win = getOverlayWindow();
  return win !== null && win.webContents.id === senderId;
}
