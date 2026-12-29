import { existsSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { DISTRIBUTION } from './distribution.js';
import { migrateLegacyBrandDirs } from './legacyRename.js';

/* 顺带转出 —— 引家目录的地方多半也要应用名 (Application Support/<appName>), 少一行 import */
export { DISTRIBUTION };

/* 改名 Mevrel: 本模块是所有人取家目录的入口, 加载时先把 ~/.mentonte / ~/.neox 等老目录搬到新名字下
 * (留软链), 保证任何人 mkdir 新目录之前搬家已经做完。见 legacyRename.ts。 */
migrateLegacyBrandDirs();

export const NEOX_HOME_DIRNAME = homeDirnameFromEnv() ?? DISTRIBUTION.homeDirname;

/** Keep related files together, including indexes and their sidecars. */
export function mevrelWorkspacePath(root: string, entry: string, ...parts: string[]): string {
  const current = path.join(root, '.mevrel', entry);
  const legacy = path.join(root, '.neox', entry);
  return path.join(!existsSync(current) && existsSync(legacy) ? legacy : current, ...parts);
}

/** Never move an open SQLite family or mix its WAL with another file.
 * Existing installations keep their data in place. Fresh stores use Mevrel. */
export function mevrelDataPath(dir: string, suffix: '.db' | '-cli.db' | '-artifacts'): string {
  const current = path.join(dir, 'mevrel' + suffix);
  const legacy = path.join(dir, 'neox' + suffix);
  return !existsSync(current) && existsSync(legacy) ? legacy : current;
}

/** 宿主可以用环境变量 `NEOX_HOME_DIRNAME` 给引擎换一个独立的家 —— VS Code 插件自带的引擎
 *  跑在 `~/.neox-vscode`: 桌面端的库是 sqlcipher 加密的, bun 引擎打不开 ("file is not a
 *  database"); 就算打得开, 两边同时登录/登出、同时写一个库也会互相踩。
 *  只收 `.neox-<名字>` 形式, 不让一个写错的变量把数据写到任意目录。 */
function homeDirnameFromEnv(): string | undefined {
  const v = (process.env.MEVREL_HOME_DIRNAME ?? process.env.NEOX_HOME_DIRNAME)?.trim();
  return v && /^\.(?:neox|mentonte|mevrel)-[a-z0-9-]+$/.test(v) ? v : undefined;
}

/** 极简版 (lite 分支) 的目录名 —— 标准版只在"把误写进去的数据合并回来"时用它。 */
export const LITE_HOME_DIRNAME = '.neox-lite';

/** `~/.neox/<...parts>` 的绝对路径。 */
export function neoxHome(...parts: string[]): string {
  return path.join(os.homedir(), NEOX_HOME_DIRNAME, ...parts);
}
