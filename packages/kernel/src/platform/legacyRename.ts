/**
 * 改名 Neox / Mentonte → Mevrel 的本机目录搬家。
 *
 * 三处目录跟着品牌名走, 改名后新版去新名字下找 (优先搬 Mentonte, 再兜底 Neox):
 *   ~/.mentonte / ~/.neox                → ~/.mevrel             (登录态 / 配置 / 会话库 / 日志)
 *   ~/Mentonte / ~/Neox                  → ~/Mevrel              (成品架 / Work / Code 任务目录)
 *   <appData>/Mentonte / <appData>/Neox  → <appData>/Mevrel      (machine-id / 单实例锁 —— 加密密钥由 machine-id 派生,
 *                                                                不跟着搬 auth.enc 就解不开)
 *
 * 做法: 新目录还不存在、旧目录是真目录时整体 rename 过去, 旧位置留一个指向新目录的软链
 * (Windows 用 junction, 不要管理员权限)。会话库里存的旧绝对路径、还没改到的硬写 `~/.neox` / `~/.mentonte` 都经软链照常可用。
 * 新目录已经存在就什么都不做 (不合并、不覆盖), 只打一行日志 —— 宁可让用户看到「数据不见了」去问,
 * 也不能把两份数据揉在一起。
 *
 * 开源版只迁移旧 OpenNeox 目录。指定独立数据目录时不搬迁。
 * 进程内只跑一次; 任何一步失败都吞掉 (目录搬不动时新版照样能起, 只是从空目录开始)。
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { DISTRIBUTION } from './distribution.js';

export interface RenamePair { from: string; to: string }

let done = false;

/** 各平台 Electron 默认 appData 根 (跟 resolveUserDataPath / cli cipher.ts 的取法一致) */
function appDataRoot(): string {
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support');
  if (process.platform === 'win32') return process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  return process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
}

/** 要搬的目录对 (先 Mentonte 后 Neox)。导出给测试用。 */
export function legacyRenamePairs(home = os.homedir(), appData = appDataRoot(), platform = process.platform): RenamePair[] {
  const linuxLower = platform !== 'darwin' && platform !== 'win32';
  const targetApp = linuxLower ? DISTRIBUTION.appName.toLowerCase() : DISTRIBUTION.appName;
  if (DISTRIBUTION.id === 'mevrel-open') {
    return [
      { from: path.join(home, '.neox-open'), to: path.join(home, DISTRIBUTION.homeDirname) },
      { from: path.join(home, 'OpenNeox'), to: path.join(home, DISTRIBUTION.userRootDirname) },
      { from: path.join(appData, linuxLower ? 'openneox' : 'OpenNeox'), to: path.join(appData, targetApp) },
    ];
  }
  return [
    { from: path.join(home, '.mentonte'), to: path.join(home, DISTRIBUTION.homeDirname) },
    { from: path.join(home, 'Mentonte'), to: path.join(home, DISTRIBUTION.userRootDirname) },
    { from: path.join(appData, linuxLower ? 'mentonte' : 'Mentonte'), to: path.join(appData, targetApp) },
    { from: path.join(home, '.neox'), to: path.join(home, DISTRIBUTION.homeDirname) },
    { from: path.join(home, 'Neox'), to: path.join(home, DISTRIBUTION.userRootDirname) },
    { from: path.join(appData, linuxLower ? 'neox' : 'Neox'), to: path.join(appData, targetApp) },
  ].filter((p) => p.from !== p.to);
}

function isTrivialDir(dir: string): boolean {
  try {
    if (fs.lstatSync(dir).isSymbolicLink()) return false;
    const entries = fs.readdirSync(dir);
    return entries.every(name => {
      if (['logs', 'crash-report', '.DS_Store'].includes(name)) return true;
      if (name === 'mobile-images') return fs.readdirSync(path.join(dir, name)).length === 0;
      if (name === 'mevrel-cli.db' || name === 'neox-cli.db') return fs.statSync(path.join(dir, name)).size === 0;
      return false;
    });
  } catch { return false; }
}

/** 搬一对。返回做了什么, 方便测试和日志。 */
export function renameWithLink(pair: RenamePair, platform = process.platform): 'moved' | 'skip-no-source' | 'skip-target-exists' | 'failed' {
  let st: fs.Stats;
  try { st = fs.lstatSync(pair.from); } catch { return 'skip-no-source'; }
  if (st.isSymbolicLink() || !st.isDirectory()) return 'skip-no-source';
  if (fs.existsSync(pair.to)) {
    /* 新目录里只有 logs/ (日志模块抢先 mkdir 写了几行) 不算真数据: 挪到旁边再搬, 不然整份数据就被它挡住了 */
    if (!isTrivialDir(pair.to)) return 'skip-target-exists';
    try { fs.renameSync(pair.to, `${pair.to}.stray-${Date.now()}`); } catch { return 'skip-target-exists'; }
  }
  try {
    fs.renameSync(pair.from, pair.to);
  } catch {
    return 'failed';
  }
  try {
    fs.symlinkSync(pair.to, pair.from, platform === 'win32' ? 'junction' : 'dir');
  } catch { /* 软链建不了不影响新版: 新版只读新目录 */ }
  return 'moved';
}

/** 启动时调一次 (neoxHome.ts 加载时自动调)。 */
export function migrateLegacyBrandDirs(): void {
  if (done) return;
  done = true;
  if (!['neox', 'mevrel-open'].includes(DISTRIBUTION.id) || DISTRIBUTION.homeDirname === '.neox') return;
  if (process.env.MEVREL_HOME_DIRNAME?.trim() || process.env.NEOX_HOME_DIRNAME?.trim()) return;
  if (process.env.VITEST || process.env.NODE_ENV === 'test') return;
  for (const pair of legacyRenamePairs()) {
    const r = renameWithLink(pair);
    if (r === 'moved' || r === 'skip-target-exists' || r === 'failed') {
      try { console.log(`[rename] ${pair.from} → ${pair.to}: ${r}`); } catch { /* ignore */ }
    }
  }
}

/** 兼容旧导出名 */
export const migrateNeoxToMentonte = migrateLegacyBrandDirs;
