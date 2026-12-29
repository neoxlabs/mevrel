/**
 * Refresh Windows desktop / Start-menu shortcuts after update so they pick up
 * the current exe icon + AppUserModelId (otherwise Explorer keeps a cached
 * Electron/old icon on the .lnk).
 *
 * Cover both per-user and per-machine install locations: NSIS may land in
 * Program Files with Public Desktop + ProgramData Start Menu shortcuts that
 * the previous refresh path never touched.
 */
import { app, shell } from 'electron';
import { copyFileSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { DISTRIBUTION } from '@mevrel/kernel/platform/distribution.js';

/* 跟 main.ts 里 setAppUserModelId 同一个来源 (com.mevrel.desktop), 不再写字面量 */
const APP_USER_MODEL_ID = DISTRIBUTION.appUserModelId;

/**
 * unpackaged `electron.exe` 会在「开始菜单」写 Electron.lnk, 并把 AUMID 设成
 * 当时进程的值. 开发曾经跟安装版共用 com.mk.neox → Get-StartApps 把生产身份
 * 登记成 Name=Electron, 任务栏永远跟原子标绑在一起. 每次启动先拆掉这个贼.
 */
function removeStolenElectronShortcut(): void {
  const appData = app.getPath('appData');
  const desktop = app.getPath('desktop');
  const stolen = [
    join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Electron.lnk'),
    join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'electron.lnk'),
    join(desktop, 'Electron.lnk'),
    join(desktop, 'electron.lnk'),
  ];
  for (const p of stolen) {
    if (!existsSync(p)) continue;
    try {
      unlinkSync(p);
    } catch (err) {
      console.warn('[WinShortcut] cannot remove stolen Electron.lnk:', p, err);
    }
  }
}

function resolveShortcutIcon(exePath: string): { icon: string; iconIndex: number } {
  /* Prefer resources\icon.ico over exe,0 — Win10 Explorer/taskbar grouping is
   * more reliable when the .lnk points at an explicit multi-size ICO. */
  const ico = join(process.resourcesPath, 'icon.ico');
  if (existsSync(ico)) {
    return { icon: versionedIconCopy(ico) ?? ico, iconIndex: 0 };
  }
  return { icon: exePath, iconIndex: 0 };
}

function versionedIconCopy(srcIco: string): string | null {
  try {
    const dir = join(app.getPath('userData'), 'shortcut-icons');
    const dest = join(dir, `neox-${app.getVersion()}.ico`);
    if (!existsSync(dest)) {
      mkdirSync(dir, { recursive: true });
      copyFileSync(srcIco, dest);
    }
    return dest;
  } catch (err) {
    console.warn('[WinShortcut] versioned icon copy failed:', err);
    return null;
  }
}

function writeShortcut(linkPath: string, exePath: string, operation: 'create' | 'update'): void {
  try {
    const { icon, iconIndex } = resolveShortcutIcon(exePath);
    const ok = shell.writeShortcutLink(linkPath, operation, {
      target: exePath,
      cwd: dirname(exePath),
      appUserModelId: APP_USER_MODEL_ID,
      icon,
      iconIndex,
      description: 'NeoX — local-first Agent Workstation',
    });
    if (!ok) {
      console.warn('[WinShortcut] write failed:', operation, linkPath);
    }
  } catch (err) {
    console.warn('[WinShortcut] write error:', operation, linkPath, err);
  }
}

function updateShortcut(linkPath: string, exePath: string): void {
  if (!existsSync(linkPath)) return;
  writeShortcut(linkPath, exePath, 'update');
}

/** 记录已完成快捷方式刷新的版本号与 exe 路径: 仅在升级 / 换安装目录后刷新一次, 避免每次启动改写 .lnk 或骚扰安全软件。 */
function readShortcutStamp(dir: string): string {
  try {
    return readFileSync(join(dir, '.shortcut-stamp'), 'utf8').trim();
  } catch {
    return '';
  }
}

function writeShortcutStamp(dir: string, stamp: string): void {
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, '.shortcut-stamp'), stamp, 'utf8');
  } catch { /* 写不进去不影响使用 */ }
}

export function refreshWindowsShortcuts(): void {
  if (process.platform !== 'win32' || !app.isPackaged) return;

  const exePath = app.getPath('exe');
  const iconDir = join(app.getPath('userData'), 'shortcut-icons');
  const stamp = `${app.getVersion()}|${exePath.toLowerCase()}`;
  if (readShortcutStamp(iconDir) === stamp) return;

  removeStolenElectronShortcut();

  const desktop = app.getPath('desktop');
  const appData = app.getPath('appData'); /* %APPDATA% — per-user Start Menu */
  const publicDesktop = join(process.env.PUBLIC || 'C:\\Users\\Public', 'Desktop');
  const programData = process.env.ProgramData || 'C:\\ProgramData';

  /* 改名 Mevrel: 包名改过之后安装器建的是 Mevrel.lnk, 老用户手里还有 Mentonte.lnk / Neox.lnk —— 都刷新 */
  const startMenu = (root: string) => join(root, 'Microsoft', 'Windows', 'Start Menu', 'Programs');
  const candidates = ['Mevrel', 'Mentonte', 'Neox'].flatMap((n) => [
    join(desktop, `${n}.lnk`),
    join(desktop, `${n.toLowerCase()}.lnk`),
    join(publicDesktop, `${n}.lnk`),
    join(publicDesktop, `${n.toLowerCase()}.lnk`),
    join(startMenu(appData), `${n}.lnk`),
    join(startMenu(appData), n, `${n}.lnk`),
    join(startMenu(programData), `${n}.lnk`),
    join(startMenu(programData), n, `${n}.lnk`),
  ]);

  for (const p of candidates) {
    updateShortcut(p, exePath);
  }

  /* Get-StartApps 按「开始菜单里带该 AUMID 的 .lnk」认应用名. 拆掉 Electron.lnk
   * 之后如果用户侧没有快捷方式, 身份会空一截, 任务栏还是对不上.
   * 两种名字都没有才补一个, 名字跟当前包名 (productName) 走, 不然改名后会多出一个 Neox.lnk */
  const hasUserStartMenu = ['Mevrel', 'Mentonte', 'Neox'].some((n) => existsSync(join(startMenu(appData), `${n}.lnk`)));
  if (!hasUserStartMenu) {
    writeShortcut(join(startMenu(appData), `${app.getName() || 'Neox'}.lnk`), exePath, 'create');
  }

  writeShortcutStamp(iconDir, stamp);
}
