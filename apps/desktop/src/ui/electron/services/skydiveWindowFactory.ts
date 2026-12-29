
import { BrowserWindow, screen } from 'electron';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { attachDevPreloadReloader, resolveElectronPreloadPath } from './devPreload.js';
import { resolveAppIconPath } from './appIcon.js';

export interface SkydiveWindowOpts {
  isDev: boolean;
  dirname: string;
}

export type SkydivePillLayout = 'compact' | 'listening' | 'acting' | 'speaking' | 'confirming';

/**
 * Ultra-tight transparent margin — ONLY enough for the floating top-left × glass orb (-5px)
 * and the crisp 2.5px macOS 26 Liquid Blue focus ring. Zero giant blurred drop shadow fog!
 */
export const SKYDIVE_PILL_PAD = { top: 9, x: 12, bottom: 10 } as const;
export const SKYDIVE_WINDOW_SIZE: Record<SkydivePillLayout, { w: number; h: number }> = {
  compact: { w: 256 + SKYDIVE_PILL_PAD.x * 2, h: 42 + SKYDIVE_PILL_PAD.top + SKYDIVE_PILL_PAD.bottom },
  listening: { w: 268 + SKYDIVE_PILL_PAD.x * 2, h: 42 + SKYDIVE_PILL_PAD.top + SKYDIVE_PILL_PAD.bottom },
  acting: { w: 308 + SKYDIVE_PILL_PAD.x * 2, h: 42 + SKYDIVE_PILL_PAD.top + SKYDIVE_PILL_PAD.bottom },
  speaking: { w: 336 + SKYDIVE_PILL_PAD.x * 2, h: 60 + SKYDIVE_PILL_PAD.top + SKYDIVE_PILL_PAD.bottom },
  confirming: { w: 344 + SKYDIVE_PILL_PAD.x * 2, h: 44 + SKYDIVE_PILL_PAD.top + SKYDIVE_PILL_PAD.bottom },
};

const EDGE_RIGHT = 18 - SKYDIVE_PILL_PAD.x;
const EDGE_TOP = Math.max(0, 12 - SKYDIVE_PILL_PAD.top);

let pillWindow: BrowserWindow | null = null;
let userDragged = false;
let currentLayout: SkydivePillLayout = 'compact';

export function getSkydiveWindow(): BrowserWindow | null {
  return pillWindow && !pillWindow.isDestroyed() ? pillWindow : null;
}

function topRightPosition(w: number): { x: number; y: number } {
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  return {
    x: Math.round(display.workArea.x + display.workArea.width - w - EDGE_RIGHT),
    y: Math.round(display.workArea.y + EDGE_TOP),
  };
}

export async function openSkydiveWindow(opts: SkydiveWindowOpts): Promise<BrowserWindow> {
  const existing = getSkydiveWindow();
  if (existing) {
    if (!existing.isVisible()) existing.showInactive();
    return existing;
  }

  const preloadPath = resolveElectronPreloadPath({
    isDev: opts.isDev,
    dirname: opts.dirname,
    fileName: 'preload-skydive.cjs',
  });
  if (!existsSync(preloadPath)) {
    throw new Error(`preload-skydive.cjs not found at ${preloadPath}. Run 'npm run ui:build-electron' to refresh.`);
  }

  const { w, h } = SKYDIVE_WINDOW_SIZE.compact;
  const pos = topRightPosition(w);
  userDragged = false;
  currentLayout = 'compact';

  const win = new BrowserWindow({
    x: pos.x,
    y: pos.y,
    width: w,
    height: h,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    alwaysOnTop: true,
    resizable: false,
    movable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    focusable: false,
    show: false,
    icon: resolveAppIconPath(opts.dirname),
    title: 'mevrel-skydive-pill',
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
      devTools: opts.isDev,
    },
  });
  pillWindow = win;

  try {
    win.setAlwaysOnTop(true, process.platform === 'win32' ? 'screen-saver' : 'pop-up-menu');
  } catch { /* ignore */ }
  if (process.platform === 'darwin') {
    try {
      win.setVisibleOnAllWorkspaces(true, {
        visibleOnFullScreen: true,
        skipTransformProcessType: true,
      });
    } catch { /* ignore */ }
  }
  // Keep floating pill invisible to macOS/Windows screenshot capture so AI vision sees clean app UI
  try { win.setContentProtection(true); } catch { /* ignore */ }

  attachDevPreloadReloader(win, { isDev: opts.isDev, preloadPath, windowLabel: 'skydiveWindow' });
  win.once('closed', () => {
    if (pillWindow === win) pillWindow = null;
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.on('render-process-gone', () => {
    if (!win.isDestroyed()) win.destroy();
  });

  const devServerUrl = process.env.VITE_DEV_SERVER_URL;
  if (opts.isDev && devServerUrl) {
    await win.loadURL(`${devServerUrl.replace(/\/+$/, '')}/skydive.html`);
  } else {
    const file = join(resolve(join(opts.dirname, '../renderer')), 'skydive.html');
    if (!existsSync(file)) {
      win.destroy();
      throw new Error(`skydive.html not found at ${file}`);
    }
    await win.loadFile(file);
  }

  win.showInactive();
  return win;
}

export function setSkydiveWindowLayout(layout: SkydivePillLayout): void {
  const win = getSkydiveWindow();
  if (!win) return;
  if (currentLayout === layout && win.isVisible()) return;
  currentLayout = layout;
  const { w, h } = SKYDIVE_WINDOW_SIZE[layout];
  const cur = win.getBounds();
  const anchorRight = cur.x + cur.width;
  const nextBounds = userDragged
    ? { x: Math.round(anchorRight - w), y: cur.y, width: w, height: h }
    : { ...topRightPosition(w), width: w, height: h };
  win.setBounds(nextBounds);
  if (!win.isVisible()) win.showInactive();
}

export function moveSkydiveWindowBy(dx: number, dy: number): void {
  const win = getSkydiveWindow();
  if (!win || !Number.isFinite(dx) || !Number.isFinite(dy)) return;
  const b = win.getBounds();
  userDragged = true;
  win.setBounds({
    x: Math.round(b.x + dx),
    y: Math.round(b.y + dy),
    width: b.width,
    height: b.height,
  });
}

export function setSkydiveWindowFocusable(focusable: boolean): void {
  const win = getSkydiveWindow();
  if (!win) return;
  try {
    win.setFocusable(focusable);
    if (focusable) {
      win.show();
      win.focus();
    }
  } catch { /* ignore */ }
}

export function hideSkydiveWindow(): void {
  const win = getSkydiveWindow();
  if (!win) return;
  try { win.setFocusable(false); } catch { /* ignore */ }
  try { win.hide(); } catch { /* ignore */ }
}

export function closeSkydiveWindow(): void {
  const win = getSkydiveWindow();
  if (win) {
    try { win.destroy(); } catch { /* ignore */ }
  }
  pillWindow = null;
}
