import { BrowserWindow, ipcMain, screen } from 'electron';

export type WindowTileMode =
  | 'left'
  | 'right'
  | 'top'
  | 'bottom'
  | 'fill'
  | 'left-right'
  | 'left-two-thirds'
  | 'quarters'
  | 'center'
  | 'restore';

const preTileBoundsMap = new WeakMap<BrowserWindow, Electron.Rectangle>();
const lastTiledBoundsMap = new WeakMap<BrowserWindow, Electron.Rectangle>();
const quarterCycleMap = new WeakMap<BrowserWindow, number>();

function rectClose(a: Electron.Rectangle, b: Electron.Rectangle, tol = 10): boolean {
  return (
    Math.abs(a.x - b.x) <= tol
    && Math.abs(a.y - b.y) <= tol
    && Math.abs(a.width - b.width) <= tol
    && Math.abs(a.height - b.height) <= tol
  );
}

/**
 * macOS 自绘红绿灯 + 绿灯悬停分屏浮层 (Move & Resize / Fill & Arrange / Full Screen) IPC。
 * 保留 preTileBounds 以便二次点击 Fill 或 Restore 精准还原用户手动拖出来的自由尺寸。
 */
export function registerWindowTilingHandlers(): void {
  ipcMain.handle('window:is-fullscreen', (e) => {
    return BrowserWindow.fromWebContents(e.sender)?.isFullScreen() ?? false;
  });

  ipcMain.handle('window:is-focused', (e) => {
    return BrowserWindow.fromWebContents(e.sender)?.isFocused() ?? true;
  });

  ipcMain.handle('window:fullscreen-toggle', (e) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    if (!win || win.isDestroyed()) return false;
    const next = !win.isFullScreen();
    win.setFullScreen(next);
    return next;
  });

  ipcMain.handle('window:tile', (e, mode: WindowTileMode) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    if (!win || win.isDestroyed()) return { ok: false };
    if (win.isFullScreen()) {
      win.setFullScreen(false);
      return { ok: true, mode: 'exit-fullscreen' };
    }

    const cur = win.getBounds();
    const area = screen.getDisplayMatching(cur).workArea;
    const lastTiled = lastTiledBoundsMap.get(win);
    if (!lastTiled || !rectClose(cur, lastTiled, 14)) {
      preTileBoundsMap.set(win, { ...cur });
    }

    const halfW = Math.floor(area.width / 2);
    const halfH = Math.floor(area.height / 2);
    const leftRect: Electron.Rectangle = { x: area.x, y: area.y, width: halfW, height: area.height };
    const rightRect: Electron.Rectangle = { x: area.x + halfW, y: area.y, width: area.width - halfW, height: area.height };
    const topRect: Electron.Rectangle = { x: area.x, y: area.y, width: area.width, height: halfH };
    const bottomRect: Electron.Rectangle = { x: area.x, y: area.y + halfH, width: area.width, height: area.height - halfH };
    const fillRect: Electron.Rectangle = { x: area.x, y: area.y, width: area.width, height: area.height };

    let target: Electron.Rectangle;
    switch (mode) {
      case 'left':
        target = leftRect;
        break;
      case 'right':
        target = rightRect;
        break;
      case 'top':
        target = topRect;
        break;
      case 'bottom':
        target = bottomRect;
        break;
      case 'fill': {
        const saved = preTileBoundsMap.get(win);
        if (saved && rectClose(cur, fillRect, 12) && !rectClose(saved, fillRect, 20)) {
          target = saved;
          lastTiledBoundsMap.delete(win);
          win.setBounds(target, true);
          return { ok: true, mode: 'restore', bounds: target };
        }
        target = fillRect;
        break;
      }
      case 'left-right':
        target = rectClose(cur, leftRect, 12) ? rightRect : leftRect;
        break;
      case 'left-two-thirds': {
        const mainW = Math.round(area.width * 0.62);
        const wideLeft: Electron.Rectangle = { x: area.x, y: area.y, width: mainW, height: area.height };
        const sideRight: Electron.Rectangle = { x: area.x + mainW, y: area.y, width: area.width - mainW, height: area.height };
        target = rectClose(cur, wideLeft, 12) ? sideRight : wideLeft;
        break;
      }
      case 'quarters': {
        const quads: Electron.Rectangle[] = [
          { x: area.x, y: area.y, width: halfW, height: halfH },
          { x: area.x + halfW, y: area.y, width: area.width - halfW, height: halfH },
          { x: area.x + halfW, y: area.y + halfH, width: area.width - halfW, height: area.height - halfH },
          { x: area.x, y: area.y + halfH, width: halfW, height: area.height - halfH },
        ];
        const idx = (quarterCycleMap.get(win) ?? 0) % quads.length;
        target = quads[idx];
        quarterCycleMap.set(win, (idx + 1) % quads.length);
        break;
      }
      case 'center': {
        const w = Math.max(960, Math.min(area.width - 48, Math.round(area.width * 0.82)));
        const h = Math.max(640, Math.min(area.height - 48, Math.round(area.height * 0.86)));
        target = {
          x: area.x + Math.round((area.width - w) / 2),
          y: area.y + Math.round((area.height - h) / 2),
          width: w,
          height: h,
        };
        break;
      }
      case 'restore': {
        const saved = preTileBoundsMap.get(win);
        if (!saved) return { ok: false };
        target = saved;
        lastTiledBoundsMap.delete(win);
        win.setBounds(target, true);
        return { ok: true, mode: 'restore', bounds: target };
      }
      default:
        return { ok: false };
    }

    lastTiledBoundsMap.set(win, { ...target });
    win.setBounds(target, true);
    return { ok: true, mode, bounds: target };
  });
}
