
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { neoxHome } from '@mevrel/kernel/platform/neoxHome.js';

export interface TrustedProjectEntry {
  path: string;
  trustedAt: string;
  note?: string;
}

interface TrustStoreFile {
  version: 1;
  projects: TrustedProjectEntry[];
}

export function trustStorePath(): string {
  return neoxHome('trusted-projects.json');
}

function canonicalDir(dir: string): string {
  const abs = path.resolve(dir);
  try {
    return fs.realpathSync(abs);
  } catch {
    return abs;
  }
}

function readStore(storeFile = trustStorePath()): TrustStoreFile {
  try {
    if (!fs.existsSync(storeFile)) return { version: 1, projects: [] };
    const parsed = JSON.parse(fs.readFileSync(storeFile, 'utf8')) as Partial<TrustStoreFile>;
    const projects = Array.isArray(parsed?.projects)
      ? parsed.projects.filter((e): e is TrustedProjectEntry => typeof e?.path === 'string' && e.path.length > 0)
      : [];
    return { version: 1, projects };
  } catch {
    return { version: 1, projects: [] };
  }
}

function writeStore(store: TrustStoreFile, storeFile = trustStorePath()): void {
  fs.mkdirSync(path.dirname(storeFile), { recursive: true });
  const tmp = `${storeFile}.tmp.${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(store, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, storeFile);
}

function managedBuiltinWorkspaces(): string[] {
  const home = os.homedir();
  return [
    canonicalDir(path.join(home, 'Mevrel', 'Work')),
    canonicalDir(path.join(home, 'Mevrel', 'Pilot')),
  ];
}

/**
 * 检查目标目录 (或其任一父目录) 是否在已信任列表中。
 */
export function isProjectTrusted(dir: string, storeFile = trustStorePath()): boolean {
  const target = canonicalDir(dir);
  /* Mevrel 自管目录 (~/Mevrel/Work、~/Mevrel/Pilot) 属于应用内置工作区，默认受信任，
   * 不对用户弹「未信任」横幅。仅在默认 storeFile 下启用，以免影响使用临时目录的单元测试。 */
  if (storeFile === trustStorePath()) {
    for (const managed of managedBuiltinWorkspaces()) {
      if (target === managed || target.startsWith(managed + path.sep)) return true;
    }
  }
  const store = readStore(storeFile);
  return store.projects.some((entry) => {
    const trusted = canonicalDir(entry.path);
    return target === trusted || target.startsWith(trusted + path.sep);
  });
}

export function trustProject(dir: string, note?: string, storeFile = trustStorePath()): TrustedProjectEntry {
  const canon = canonicalDir(dir);
  const store = readStore(storeFile);
  const existing = store.projects.find((p) => canonicalDir(p.path) === canon);
  if (existing) {
    if (note !== undefined) existing.note = note;
    writeStore(store, storeFile);
    return existing;
  }
  const entry: TrustedProjectEntry = {
    path: canon,
    trustedAt: new Date().toISOString(),
    ...(note ? { note } : {}),
  };
  store.projects.push(entry);
  writeStore(store, storeFile);
  return entry;
}

export function untrustProject(dir: string, storeFile = trustStorePath()): boolean {
  const canon = canonicalDir(dir);
  const store = readStore(storeFile);
  const before = store.projects.length;
  store.projects = store.projects.filter((p) => canonicalDir(p.path) !== canon);
  if (store.projects.length === before) return false;
  writeStore(store, storeFile);
  return true;
}

export function listTrustedProjects(storeFile = trustStorePath()): TrustedProjectEntry[] {
  return readStore(storeFile).projects;
}

/**
 * 根据信任状态决定默认沙箱档位: 陌生仓库自动降级为 read-only (除非显式覆盖)。
 */
export function resolveDefaultSandboxForProject(
  dir: string,
  explicitMode?: 'read-only' | 'workspace-write' | 'danger-full-access',
  storeFile = trustStorePath(),
): { mode: 'read-only' | 'workspace-write' | 'danger-full-access'; trusted: boolean } {
  const trusted = isProjectTrusted(dir, storeFile);
  if (explicitMode) return { mode: explicitMode, trusted };
  return { mode: trusted ? 'workspace-write' : 'read-only', trusted };
}
