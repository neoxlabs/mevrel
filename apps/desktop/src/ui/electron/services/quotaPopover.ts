import { app, BrowserWindow, Notification, screen, type Tray } from 'electron';
import { dirname as pathDirname, join } from 'node:path';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { neoxHome } from '@mevrel/kernel/platform/neoxHome.js';
import { resolveElectronPreloadPath } from './devPreload.js';

let popover: BrowserWindow | null = null;
let titleTimer: NodeJS.Timeout | null = null;
let warnedFor = '';

/** 面板窗口: 第一次点开才建, 之后复用 (藏 / 显) */
function ensurePopover(dirname: string, isDev: boolean): BrowserWindow {
  if (popover && !popover.isDestroyed()) return popover;
  popover = new BrowserWindow({
    width: 404, height: 560, show: false, frame: false, resizable: false, movable: false, minimizable: false, maximizable: false,
    fullscreenable: false, skipTaskbar: true, alwaysOnTop: true, transparent: true, hasShadow: true,
    vibrancy: 'popover', visualEffectState: 'active', roundedCorners: true,
    webPreferences: { preload: resolveElectronPreloadPath({ isDev, dirname, fileName: 'preload.cjs' }), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  popover.on('blur', () => { if (popover && !popover.webContents.isDevToolsOpened()) popover.hide(); });
  const dev = process.env.VITE_DEV_SERVER_URL;
  if (isDev || dev) void popover.loadURL(`${(dev || 'http://127.0.0.1:5180').replace(/\/+$/, '')}/?quotaPopover=1`).catch(() => {});
  else void popover.loadFile(join(dirname, '../renderer/index.html'), { query: { quotaPopover: '1' } }).catch(() => {});
  return popover;
}

/** 贴在菜单栏图标正下方, 不出屏幕 */
export function toggleQuotaPopover(tray: Tray, dirname: string, isDev: boolean): void {
  const win = ensurePopover(dirname, isDev);
  if (win.isVisible()) { win.hide(); return; }
  const b = tray.getBounds();
  const [w] = win.getSize();
  const area = screen.getDisplayNearestPoint({ x: b.x, y: b.y }).workArea;
  const x = Math.round(Math.min(Math.max(b.x + b.width / 2 - w / 2, area.x + 8), area.x + area.width - w - 8));
  const y = Math.round(b.y + b.height + 6);
  win.setPosition(x, y, false);
  win.show();
  win.focus();
  /* 面板一打开就让它现查一次 (不强刷, 主进程有缓存) */
  try { win.webContents.send('quotaPopover:shown'); } catch { /* 还在加载 */ }
}

export function hideQuotaPopover(): void { if (popover && !popover.isDestroyed()) popover.hide(); }

/** 面板按内容高 (列表 7 行 ≈ 340, 明细更高; 夹在 200 ~ 640) */
export function resizeQuotaPopover(h: number): void {
  if (!popover || popover.isDestroyed() || !Number.isFinite(h)) return;
  const [w] = popover.getSize();
  popover.setSize(w, Math.round(Math.max(200, Math.min(640, h))), false);
}

/* D-05 顶栏偏好: 显不显示 % / 盯哪一家 (auto = 最紧那家) / 显示已用还是剩余; 存 ~/.neox/agent-hub/menubar.json */
export type MenubarPref = { show: boolean; agent: string; metric?: 'used' | 'left' };
const DEFAULT_PREF: MenubarPref = { show: true, agent: 'auto', metric: 'used' };
const prefFile = () => neoxHome('agent-hub', 'menubar.json');
export function readMenubarPref(): MenubarPref {
  try {
    const j = JSON.parse(readFileSync(prefFile(), 'utf8'));
    return { show: j?.show !== false, agent: typeof j?.agent === 'string' && j.agent ? j.agent : 'auto', metric: j?.metric === 'left' ? 'left' : 'used' };
  } catch { return { ...DEFAULT_PREF }; }
}
let lastTray: Tray | null = null;
export function writeMenubarPref(p: Partial<MenubarPref>): MenubarPref {
  const next = { ...readMenubarPref(), ...p };
  try { mkdirSync(pathDirname(prefFile()), { recursive: true }); writeFileSync(prefFile(), JSON.stringify(next), { mode: 0o600 }); } catch {  }
  if (lastTray) void refreshTrayTitle(lastTray);
  return next;
}

const NAME: Record<string, string> = { codex: 'Codex', claude_code: 'Claude Code', antigravity: 'Antigravity', zcode: 'ZCode', workbuddy: 'WorkBuddy', kimi_code: 'Kimi Code', deepseek_harness: 'DeepSeek', pi: 'Pi', opencode: 'OpenCode' };
type Row = { agentId: string; usedPercent: number | null; resetsAt: number | null };
/** 纯函数: 顶栏该显示哪一行 (钉了某家就它, 它没数也不换别家; auto = 最紧那家) */
export function pickTrayRow<R extends Row>(rows: R[], pref: MenubarPref): R | null {
  if (!pref.show) return null;
  if (pref.agent !== 'auto') { const r = rows.find((x) => x.agentId === pref.agent); return r && r.usedPercent !== null ? r : null; }
  return rows.filter((r) => r.usedPercent !== null).sort((a, b) => (b.usedPercent ?? 0) - (a.usedPercent ?? 0))[0] ?? null;
}

/** 菜单栏标题: 最紧那家 (或钉住那家) 的已用 %; 快用完 (≥ 90%) 发一次通知 (同一家同一个数只发一次; 通知看所有家, 跟显示哪家无关) */
export async function refreshTrayTitle(tray: Tray): Promise<void> {
  lastTray = tray;
  try {
    const { quotaRoster } = await import('../../../agentHub/quotaRoster.js');
    const rows = await quotaRoster(false);
    const pref = readMenubarPref();
    const pick = pickTrayRow(rows, pref);
    const shown = pick && pick.usedPercent !== null ? (pref.metric === 'left' ? 100 - pick.usedPercent : pick.usedPercent) : null;
    tray.setTitle(shown !== null && pick ? (pick.usedPercent !== null && pick.usedPercent >= 80 ? ` ${shown}%!` : ` ${shown}%`) : '', { fontType: 'monospacedDigit' });
    tray.setToolTip(pick ? `Mevrel · ${NAME[pick.agentId] ?? pick.agentId} ${pref.metric === 'left' ? '额度剩余' : '额度已用'} ${shown}%` : 'Mevrel');
    const top = pickTrayRow(rows, DEFAULT_PREF);
    const p = top?.usedPercent ?? 0;
    const key = `${top?.agentId}:${top?.usedPercent}`;
    if (top && p >= 80 && warnedFor !== key && Notification.isSupported()) {
      warnedFor = key;
      new Notification({ title: 'Mevrel', body: `${NAME[top.agentId] ?? top.agentId} 额度已用 ${p}%${top.resetsAt ? ` · ${new Date(top.resetsAt).toLocaleTimeString().slice(0, 5)} 重置` : ''}`, silent: true }).show();
    }
  } catch { /* 拿不到就不显示 */ }
}

export function startTrayTitle(tray: Tray): void {
  /* 已全面关闭顶栏 10 分钟额度轮询，避免后台自动触发任何账号/CLI 额度请求 */
  lastTray = tray;
  tray.setTitle('');
  tray.setToolTip('Mevrel');
  app.once('will-quit', () => { if (titleTimer) clearInterval(titleTimer); titleTimer = null; popover?.destroy(); popover = null; });
}
