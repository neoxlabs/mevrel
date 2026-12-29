import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { isWatchIgnoredDirSegment } from '@mevrel/kernel/platform/watchIgnoreSpec.js';
import { SHELL_FILES_WRITTEN_MARKER, SHELL_FILES_DELETED_MARKER } from '@mevrel/kernel/core/types/toolResult.js';

const execFileP = promisify(execFile);
const MAX_FILES = 20;
/* 标记的真源在 kernel —— harness 也靠这两行判断 shell 改没改文件 (改了就让旧验证失效) */
export const FILES_WRITTEN_MARKER = SHELL_FILES_WRITTEN_MARKER;
export const FILES_DELETED_MARKER = SHELL_FILES_DELETED_MARKER;

/* 只滤依赖 / 环境 / 缓存目录; dist / build / out 这种可能就是用户要的产物, 不滤 */
const DEPENDENCY_DIRS = new Set([
  'node_modules', 'site-packages', 'dist-packages', '__pycache__', '.venv', 'venv', '.conda',
  '.git', '.cache', '.pnpm-store', '.yarn', '.npm', '.gradle', '.cargo', '.tox', '.mypy_cache', '.pytest_cache',
]);
function isDependencySegment(seg: string): boolean {
  return DEPENDENCY_DIRS.has(seg) || (isWatchIgnoredDirSegment(seg) && /venv/i.test(seg));
}

/* scan = 不是 git 仓库, dirty 是扫目录得到的「全部文件 → 修改时间」 */
type Snapshot = { root: string; t0: number; dirty: Map<string, number>; deleted: Set<string>; scan?: boolean };

async function dirtyFiles(root: string): Promise<{ files: Map<string, number>; deleted: Set<string> } | null> {
  try {
    const { stdout } = await execFileP('git', ['status', '--porcelain', '-z', '-uall'], { cwd: root, timeout: 1500, maxBuffer: 8 << 20 });
    const out = new Map<string, number>();
    const deleted = new Set<string>();
    const entries = stdout.split('\0').filter(Boolean);
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      const code = e.slice(0, 2);
      const rel = e.slice(3);
      if (code.startsWith('R') || code.startsWith('C')) i++;   /* 改名带旧路径一项 */
      if (rel.split('/').some(isDependencySegment)) continue;
      if (code.includes('D')) { deleted.add(rel); continue; }
      const st = await fs.stat(path.join(root, rel)).catch(() => null);
      if (st?.isFile()) out.set(rel, st.mtimeMs);
    }
    return { files: out, deleted };
  } catch {
    return null;
  }
}

const SCAN_MAX_DEPTH = 4;
const SCAN_MAX_FILES = 3000;
const SCAN_BUDGET_MS = 600;

async function scanFiles(root: string): Promise<{ files: Map<string, number>; deleted: Set<string> } | null> {
  const files = new Map<string, number>();
  const deadline = Date.now() + SCAN_BUDGET_MS;
  const walk = async (dir: string, rel: string, depth: number): Promise<boolean> => {
    let entries: import('node:fs').Dirent[];
    try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return true; }
    for (const e of entries) {
      if (Date.now() > deadline || files.size >= SCAN_MAX_FILES) return false;
      if (e.name.startsWith('.') || isDependencySegment(e.name)) continue;
      const childRel = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (depth < SCAN_MAX_DEPTH && !(await walk(path.join(dir, e.name), childRel, depth + 1))) return false;
      } else if (e.isFile()) {
        const st = await fs.stat(path.join(dir, e.name)).catch(() => null);
        if (st) files.set(childRel, st.mtimeMs);
      }
    }
    return true;
  };
  /* 扫不完 (太大 / 超时) 就当没看见: 报一半比不报更误导 */
  return (await walk(root, '', 1)) ? { files, deleted: new Set() } : null;
}

/** 写类命令执行前调用; git 仓库看 git status, 否则扫目录; 都不行 (超时 / 太大) → null (之后什么都不报) */
export async function snapshotBeforeShell(root: string): Promise<Snapshot | null> {
  const git = await dirtyFiles(root);
  if (git) return { root, t0: Date.now(), dirty: git.files, deleted: git.deleted };
  const scan = await scanFiles(root);
  return scan ? { root, t0: Date.now(), dirty: scan.files, deleted: scan.deleted, scan: true } : null;
}

/** 执行后的同一种快照 (git / 扫目录跟执行前保持一致) */
function afterSnapshot(snap: Snapshot) {
  return snap.scan ? scanFiles(snap.root) : dirtyFiles(snap.root);
}

/**
 * 执行后: 这条命令删掉的文件 ——
 *   · 已跟踪的: git status 新出现的 D;
 *   · 还没提交过的 (agent 刚写的): 删掉后从 git status 里整个消失, 只能看「之前在、现在没了」。
 */
export async function filesDeletedSince(snap: Snapshot, onlyUnder?: string): Promise<string[]> {
  const after = await afterSnapshot(snap);
  if (!after) return [];
  const scope = onlyUnder ? path.relative(snap.root, onlyUnder) : '';
  if (scope.startsWith('..') || path.isAbsolute(scope)) return [];
  const inScope = (rel: string) => !scope || rel === scope || rel.startsWith(scope + '/');
  const out: string[] = [];
  for (const rel of after.deleted) {
    if (!snap.deleted.has(rel) && inScope(rel)) out.push(rel);
  }
  for (const rel of snap.dirty.keys()) {
    if (out.length >= MAX_FILES) break;
    if (!inScope(rel) || after.files.has(rel) || after.deleted.has(rel)) continue;
    const st = await fs.stat(path.join(snap.root, rel)).catch(() => null);
    if (!st) out.push(rel);
  }
  return out.slice(0, MAX_FILES);
}

export function filesDeletedLine(files: string[]): string {
  return files.length ? `\n${FILES_DELETED_MARKER} ${JSON.stringify(files)}` : '';
}

export async function filesWrittenSince(snap: Snapshot, onlyUnder?: string): Promise<string[]> {
  const afterR = await afterSnapshot(snap);
  if (!afterR) return [];
  const after = afterR.files;
  const changed: string[] = [];
  const scope = onlyUnder ? path.relative(snap.root, onlyUnder) : '';
  /* scope 在仓库外 (../) 就整个不报; 空串 = 仓库根, 不限 */
  if (scope.startsWith('..') || path.isAbsolute(scope)) return [];
  for (const [rel, mtime] of after) {
    if (scope && rel !== scope && !rel.startsWith(scope + '/')) continue;
    const before = snap.dirty.get(rel);
    if (snap.scan ? before === undefined || mtime > before : before === undefined || mtime > before || mtime >= snap.t0) changed.push(rel);
    if (changed.length >= MAX_FILES) break;
  }
  return changed;
}

export function filesWrittenLine(files: string[]): string {
  return files.length ? `\n${FILES_WRITTEN_MARKER} ${JSON.stringify(files)}` : '';
}

/** 宿主侧: 从 shell 结果里取回文件列表 (没有就是空) */
export function parseFilesWritten(output: string): string[] {
  const i = output.lastIndexOf(FILES_WRITTEN_MARKER);
  if (i < 0) return [];
  const line = output.slice(i + FILES_WRITTEN_MARKER.length).split('\n')[0].trim();
  try {
    const list = JSON.parse(line);
    return Array.isArray(list) ? list.filter((f) => typeof f === 'string') : [];
  } catch {
    return [];
  }
}
