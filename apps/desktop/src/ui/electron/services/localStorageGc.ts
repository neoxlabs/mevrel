import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import { neoxHome } from '@mevrel/kernel/platform/neoxHome.js';

export const DEFAULT_RETENTION_DAYS = 30;
const DAY_MS = 86_400_000;
const MIN_RUN_INTERVAL_MS = DAY_MS;

const EXPIRE_SUBDIRS = [
  'scratch',
  'checkpoints',
  'cache',
  'image-cache',
  'browser-artifacts',
  'mobile-images',
  'net-log',
] as const;

const LEGACY_BACKUP_PATTERN = /^(?:(?:mevrel|neox)-cli\.db\.(?:encrypted|broken)\.|(?:mevrel|neox)\.db\.(?:bak-|wrongpath-))/;

export interface LocalStorageGcOptions {
  homeDir?: string;
  userDataDir?: string;
  retentionDays?: number;
  nowMs?: number;
  force?: boolean;
}

export interface LocalStorageGcResult {
  skipped?: string;
  removedCount: number;
  freedBytes: number;
  retentionDays: number;
}

function resolveRetentionDays(explicit?: number): number {
  if (typeof explicit === 'number' && Number.isFinite(explicit)) return Math.max(0, Math.floor(explicit));
  const raw = process.env.NEOX_CLEANUP_RETENTION_DAYS;
  if (raw !== undefined && raw.trim() !== '') {
    const parsed = Number(raw);
    if (Number.isFinite(parsed)) return Math.max(0, Math.floor(parsed));
  }
  return DEFAULT_RETENTION_DAYS;
}

/** 递归估算目录体积及最新 mtime (用于避免误删目录顶层旧但内部近期修改过的 scratch 目录) */
async function inspectEntry(targetPath: string, depth = 0): Promise<{ bytes: number; newestMtimeMs: number }> {
  const st = await fsp.lstat(targetPath);
  if (!st.isDirectory() || st.isSymbolicLink()) {
    return { bytes: st.size, newestMtimeMs: st.mtimeMs };
  }
  let bytes = 0;
  let newestMtimeMs = st.mtimeMs;
  if (depth >= 4) return { bytes, newestMtimeMs };
  let entries: string[];
  try {
    entries = await fsp.readdir(targetPath);
  } catch {
    return { bytes, newestMtimeMs };
  }
  for (let i = 0; i < entries.length; i++) {
    if (i > 0 && i % 32 === 0) await new Promise<void>((r) => setImmediate(r));
    try {
      const child = await inspectEntry(path.join(targetPath, entries[i]!), depth + 1);
      bytes += child.bytes;
      if (child.newestMtimeMs > newestMtimeMs) newestMtimeMs = child.newestMtimeMs;
    } catch { /* 并发删掉/权限问题跳过 */ }
  }
  return { bytes, newestMtimeMs };
}

export async function runLocalStorageGc(opts: LocalStorageGcOptions = {}): Promise<LocalStorageGcResult> {
  const retentionDays = resolveRetentionDays(opts.retentionDays);
  if (retentionDays <= 0) {
    return { skipped: 'disabled', removedCount: 0, freedBytes: 0, retentionDays };
  }

  const homeDir = opts.homeDir ?? neoxHome();
  const nowMs = opts.nowMs ?? Date.now();
  const stampFile = path.join(homeDir, 'state', 'storage-gc-last.json');

  if (!opts.force) {
    try {
      const prev = JSON.parse(await fsp.readFile(stampFile, 'utf8')) as { at?: number };
      if (typeof prev.at === 'number' && nowMs - prev.at < MIN_RUN_INTERVAL_MS && prev.at <= nowMs) {
        return { skipped: 'recent', removedCount: 0, freedBytes: 0, retentionDays };
      }
    } catch { /* 首次运行 */ }
  }

  const cutoffMs = nowMs - retentionDays * DAY_MS;
  let removedCount = 0;
  let freedBytes = 0;

  for (const sub of EXPIRE_SUBDIRS) {
    const dir = path.join(homeDir, sub);
    let names: string[];
    try {
      names = await fsp.readdir(dir);
    } catch {
      continue;
    }
    for (let i = 0; i < names.length; i++) {
      if (i > 0 && i % 8 === 0) await new Promise<void>((r) => setImmediate(r));
      const full = path.join(dir, names[i]!);
      try {
        const info = await inspectEntry(full);
        if (info.newestMtimeMs >= cutoffMs) continue;
        await fsp.rm(full, { recursive: true, force: true });
        removedCount++;
        freedBytes += info.bytes;
      } catch { /* 正在占用或无权限：跳过 */ }
    }
  }

  if (opts.userDataDir) {
    try {
      const names = await fsp.readdir(opts.userDataDir);
      for (const name of names) {
        if (!LEGACY_BACKUP_PATTERN.test(name)) continue;
        const full = path.join(opts.userDataDir, name);
        try {
          const st = await fsp.lstat(full);
          if (st.mtimeMs >= cutoffMs) continue;
          await fsp.rm(full, { recursive: true, force: true });
          removedCount++;
          freedBytes += st.size;
        } catch { /* ignore */ }
      }
    } catch { /* userData 不存在跳过 */ }
  }

  try {
    await fsp.mkdir(path.dirname(stampFile), { recursive: true });
    await fsp.writeFile(stampFile, JSON.stringify({ at: nowMs, removedCount, freedBytes, retentionDays }), 'utf8');
  } catch { /* 写不进印章不影响主结果 */ }

  return { removedCount, freedBytes, retentionDays };
}
