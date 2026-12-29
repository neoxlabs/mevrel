
import * as os from 'node:os';
import * as path from 'node:path';
import * as fs from 'node:fs';
import * as crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { DISTRIBUTION } from '@mevrel/kernel/platform/distribution.js';

const _require = createRequire(import.meta.url);

function getAuditLogPath(): string {
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', DISTRIBUTION.appName, 'audit.log');
  }
  if (process.platform === 'win32') {
    return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), DISTRIBUTION.appName, 'audit.log');
  }
  return path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), DISTRIBUTION.appName.toLowerCase(), 'audit.log');
}

let _auditKey: Buffer | null = null;
let _lastHmac = '';
let _seq = 0;
let _initialized = false;

function deriveAuditKey(): Buffer | null {
  if (_auditKey) return _auditKey;
  try {
    const { deriveDbMasterKey } = _require('./dbCipher.js');
    const dbKey = deriveDbMasterKey() as Buffer | null;
    if (!dbKey) return null;
    _auditKey = Buffer.from(
      crypto.hkdfSync('sha256', dbKey, Buffer.alloc(0), 'neox-audit-v1', 32),
    );
    return _auditKey;
  } catch { return null; }
}

function computeEntryHmac(key: Buffer, prevHmac: string, seq: number, ts: number, type: string, details: unknown): string {
  const mac = crypto.createHmac('sha256', key);
  mac.update(prevHmac, 'utf8');
  mac.update('\n', 'utf8');
  mac.update(String(seq), 'utf8');
  mac.update('\n', 'utf8');
  mac.update(String(ts), 'utf8');
  mac.update('\n', 'utf8');
  mac.update(type, 'utf8');
  mac.update('\n', 'utf8');
  mac.update(JSON.stringify(details), 'utf8');
  return mac.digest('hex');
}

/** 启动早期调一次: 读现有 audit.log, 校验链 + 推进 seq/lastHmac.
 *  不会 throw — 链断只写诊断, 继续从断点接着写 (保留旧记录 + 一条 chain.broken 标记). */
export async function initAuditLog(): Promise<void> {
  if (_initialized) return;
  _initialized = true;
  const key = deriveAuditKey();
  if (!key) return; /* master key 没派出 → audit log 静默关停, 等 bootstrap 完再开 */
  const p = getAuditLogPath();
  if (!fs.existsSync(p)) {
    /* 首次, 写一条 audit.start */
    _seq = 0;
    _lastHmac = '';
    await appendEntry('audit.start', { version: 1 });
    return;
  }
  /* 读, 验链 */
  let lines: string[] = [];
  try { lines = fs.readFileSync(p, 'utf-8').split(/\n+/).filter(Boolean); } catch { lines = []; }
  let prev = '';
  let broken = false;
  let lastSeq = 0;
  for (const line of lines) {
    let entry: any;
    try { entry = JSON.parse(line); } catch { broken = true; break; }
    const expected = computeEntryHmac(key, prev, entry.i, entry.ts, entry.t, entry.d);
    if (entry.p !== prev || entry.h !== expected) { broken = true; break; }
    prev = entry.h;
    lastSeq = entry.i;
  }
  _lastHmac = prev;
  _seq = lastSeq;
  if (broken) {
    /* 断链 — 写一条 chain.broken (用当前 lastHmac, 即最后一个合法记录), 之后接着写新事件 */
    await appendEntry('chain.broken', { at_seq: lastSeq + 1, total_lines: lines.length });
  }
}

/** 写一条审计记录. type 短串 (e.g. "db.opened", "key.rotated", "cert.pin.mismatch"). */
export async function appendEntry(type: string, details: unknown): Promise<void> {
  const key = deriveAuditKey();
  if (!key) return; /* audit key 还没派出, 静默丢 (启动早期 keychain 未 bootstrap 时常见) */
  _seq += 1;
  const ts = Date.now();
  const h = computeEntryHmac(key, _lastHmac, _seq, ts, type, details);
  const entry = { i: _seq, ts, t: type, d: details, p: _lastHmac, h };
  _lastHmac = h;
  const p = getAuditLogPath();
  try {
    const dir = path.dirname(p);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.appendFileSync(p, JSON.stringify(entry) + '\n', { encoding: 'utf-8', mode: 0o600 });
  } catch { /* best-effort, audit 失败不阻塞主流程 */ }
}

/** 测试用 — 重置内存状态. */
export function _resetAuditState(): void {
  _auditKey = null;
  _lastHmac = '';
  _seq = 0;
  _initialized = false;
}
