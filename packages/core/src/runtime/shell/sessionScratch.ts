
import { createHash } from 'node:crypto';
import { getSessionScope } from '@mevrel/kernel';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/** 所有会话 scratch 的根 (Neox 拥有, 可整批清)。 */
function scratchBase(): string {
  return path.join(os.tmpdir(), 'neox-sessions');
}

/** sessionId → 目录路径 (仅本进程活跃会话记账, 用于清理)。 */
const known = new Map<string, string>();

/** 把 sessionId 规整成安全的目录名。 */
function safeSeg(sessionId: string): string {
  const s = String(sessionId).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
  return s && s === sessionId ? s : (s || 'session') + '-' + createHash('sha256').update(sessionId).digest('hex').slice(0, 16);
}

/** 确保会话 scratch 目录存在, 返回绝对路径 (幂等)。 */
export function ensureSessionScratch(sessionId: string): string {
  const dir = path.join(scratchBase(), safeSeg(sessionId));
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  } catch {
    /* 已存在/竞争, 忽略 */
  }
  known.set(sessionId, dir);
  return dir;
}

/** 当前活跃会话的 scratch (供 sandbox / shell env 读)。未设置回落系统 tmp。 */
export function getActiveSessionScratch(): string {
  const scope = getSessionScope();
  if (scope?.scratchDir) return scope.scratchDir;
  if (scope?.sessionId) return known.get(scope.sessionId) ?? ensureSessionScratch(scope.sessionId);
  const v = process.env.NEOX_SESSION_TMP;
  return v && v.length > 0 ? v : os.tmpdir();
}

/** 把某会话设为活跃 (建目录 + 挂 env), 供 host 在会话启动/切换时调。 */
export function activateSessionScratch(sessionId: string): string {
  const dir = ensureSessionScratch(sessionId);
  process.env.NEOX_SESSION_TMP = dir;
  return dir;
}

/** 会话结束清理 (整块删 + 摘 env)。 */
export function cleanupSessionScratch(sessionId: string): void {
  const dir = known.get(sessionId);
  if (dir) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* 忽略 */
    }
    known.delete(sessionId);
  }
  if (dir && process.env.NEOX_SESSION_TMP === dir) {
    delete process.env.NEOX_SESSION_TMP;
  }
}
