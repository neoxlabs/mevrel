import { app, BrowserWindow, Menu, Tray, nativeImage } from 'electron';
import { buildWindowsTrayMenu } from './windowsTray.js';

/* Mevrel 菜单栏图标剪影 (scripts/rebrand/gen-icons.py 出; 模板图由系统反色) */
const MARK_18 = 'iVBORw0KGgoAAAANSUhEUgAAABIAAAASCAYAAABWzo5XAAABMElEQVR4nNXTPSvFYRgG8N85jiMvZTIoGRiMwngMygewyeBLKItJ4QMo38CqvJxFySIjFpNsBjrlLUXyeiz3nycckVLuevrfXc91XffL05//Fvka+d9FDnUoRgcl7GAXg4EVUQjut+MA1TiHNQoTzhlQjXwcnVhCBT2BV9CNUZxgMTSv2mycApaTDi4whxWsYQZnyX0Z9aHNiQSmg3CbkG8wgF5cJ3jGmQtt5qE9RI9BOE6qX+A88iscRf4Yhh3p0ibi8hl7aEVXGGZdXKIPjdgMbhWTqdF6VHjGSIJP4QH3mE/wEp7ibGRgE07D/QFtsbw8+pOOhgPLoTnGrMYKWgohLmMIq2GaD9I+ZtGAbW/PfYMFjGELd+l4BT+PD5r8u+978mdFamp+9O/8QvN1vADj3lfb4ifJrQAAAABJRU5ErkJggg==';
const MARK_36 = 'iVBORw0KGgoAAAANSUhEUgAAACQAAAAkCAYAAADhAJiYAAAC9UlEQVR4nO2Xv2tUQRDHP+9eEoKJihosRBEt1CAqWNkJgnVUsFCwE6wE8U9QsVAUOxs7PTGNlhE1FtokgShGgib+wkZIICgENObu3rPYmby5ybsfJrnuBpZ9tzsz3+/Ozs7uQVva0pbWSrQG9jGQyO8CUAHSVfpdMZmVzK3YaSO7FOgBLgHHZXwYuAPMG52WSyRtIzAioLaNA5uMXktJRECHjF0VAgtAWdqCjF0XnQ5nuyZEOtxYp4yPERK4TBadsoy9EZ1OZxs3IlZoMKcgMdAn5EpUb5GX1PQl8dMHdJGdwHq4dYluAK4BH4A5YAq4AawHLojzvwJcku8UuAh0A1eASbH9DNwk5JfFaJrMbuA9y5M2BaaBQ8C9nLn7QD8wUcN2CtjbLKmCtM0CmgKLhFAn0i/K+C/gMDAgJIrAaWA/MNvA9huwlZBPdUnF0j82DvNWqYn8E9hm7LcAM2T5k2erPoccZk0yJ2s4TMhOkSX1lVCT1gEf3ZyewsT5Ut9n65HSYzppwC0Z69CTegIMOrBKDRv9ToAvhORfVqe01pxwQJZMCXhOqMR23APZ/hPwlLC1fmGKccZxALLEGnLRqUibBY4Y/cs5BDyZu7J6gJ3A25zoJsBLx2HpYzvw261EiZ0SnS6y/X6QE00FGTPku6TfB/yReW1ax3ZZLhqqcw5AVzIu86oXi+EewonJ24YBZ6NXSJHqPNP+vOrbGnBUei39+uh6SLVUpJ8m3PYRWZLGwA/gmRlXnxHwSH77+0yxl154AAedsr4Ehx1BtYuAF2QR0m14TdgavQt1ESlhK+fFt73TDugC1KiHsI8+4eYkEhjn+p1KhNRpIt+vcqKgEZoBvpM9V7SC7wB6FaNA2Ot3Bkhb0UTLitaNbsLJVP1RwrWT9/7RfLqVgzNByLOCEoJwIQ6K0xHCsa3l3EYgAo4RnrGdbi5vEb3AbcEYFcx+0fnvZ0kzsqqXoTXWRLV/aTRhG/mwedSsvsVJqT40bWlLW1om/wDGPkzMJDk4pgAAAABJRU5ErkJggg==';

let tray: Tray | null = null;
let trayOpts: { dirname: string; isDev: boolean } | null = null;
/** D-03 快捷键 / 测试用: 不点图标也能弹出额度面板 */
export function toggleMenuBarQuota(): boolean {
  if (!tray || !trayOpts) return false;
  const t = tray, o = trayOpts;
  void import('./quotaPopover.js').then((q) => q.toggleQuotaPopover(t, o.dirname, o.isDev));
  return true;
}

/** 18pt 模板图, 带 @2x 表示 —— 视网膜屏用 36px 那张, 不会糊。 */
export function buildMenuBarTemplateImage(): Electron.NativeImage {
  const image = nativeImage.createFromBuffer(Buffer.from(MARK_18, 'base64'), { scaleFactor: 1 });
  image.addRepresentation({ scaleFactor: 2, buffer: Buffer.from(MARK_36, 'base64') });
  image.setTemplateImage(true);
  return image;
}

function showMainWindow(openWindow?: () => Promise<unknown>): void {
  const win = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed());
  if (!win) {
    /* 窗口都关了 (Mac 上关窗 App 还在) —— 从菜单栏点「显示」要能重新开出来 */
    void openWindow?.().catch((error: any) => {
      console.warn('[MenuBar] Failed to reopen main window:', error?.message || error);
    });
    return;
  }
  try {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    app.focus({ steal: true });
  } catch {
    /* Window may be closing. */
  }
}

/** 装一次菜单栏图标 (主进程生命周期内)。 */
export function setupMacMenuBarTray(openWindow: (() => Promise<unknown>) | undefined, opts: { dirname: string; isDev: boolean }): void {
  if (process.platform !== 'darwin' || tray || !app.isReady()) return;
  try {
    tray = new Tray(buildMenuBarTemplateImage());
    tray.setToolTip('Mevrel');
    const sendAction = (action: string): void => {
      for (const win of BrowserWindow.getAllWindows()) {
        if (win.isDestroyed() || win.webContents.isDestroyed()) continue;
        try { win.webContents.send('menu:action', action); } catch { /* window is closing */ }
      }
    };
    const menu = Menu.buildFromTemplate(buildWindowsTrayMenu({
      showWindow: () => showMainWindow(openWindow),
      sendAction,
      quit: () => app.quit(),
    }));
    const t = tray;
    trayOpts = opts;
    t.on('click', () => { void import('./quotaPopover.js').then((q) => q.toggleQuotaPopover(t, opts.dirname, opts.isDev)); });
    t.on('right-click', () => { void import('./quotaPopover.js').then((q) => q.hideQuotaPopover()); t.popUpContextMenu(menu); });
    void import('./quotaPopover.js').then((q) => q.startTrayTitle(t));
    app.once('will-quit', () => {
      tray?.destroy();
      tray = null;
    });
    console.log('[MenuBar] macOS menu bar icon ready');
  } catch (error) {
    console.warn('[MenuBar] Failed to create macOS menu bar icon:', error);
    tray = null;
  }
}
