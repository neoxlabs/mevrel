import * as os from 'node:os';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import {
  neoxSecretDataDir,
  getStableMachineId,
  encryptLocalSecret,
  decryptLocalSecret,
  isLocalSecretBlob,
} from './localSecretCipher.js';

let cachedFpHash: string | null = null;
let cachedInstallUuid: string | null = null;

/**
 * installUuid — 与 CLI/桌面读写同一个 <dataDir>/install.id。
 * 谁先跑谁建; 三端读同一文件, 所以值一致。
 */
function readOrCreateInstallUuid(): string {
  if (cachedInstallUuid) return cachedInstallUuid;
  const path = join(neoxSecretDataDir(), 'install.id');
  try {
    if (existsSync(path)) {
      const raw = readFileSync(path);
      if (isLocalSecretBlob(raw)) {
        try {
          cachedInstallUuid = decryptLocalSecret(raw);
          return cachedInstallUuid;
        } catch { /* 解不开 → 往下重建 */ }
      } else {
        const utf = raw.toString('utf-8').trim();
        if (utf && utf.length < 256 && /^[\w-]+$/.test(utf)) {
          cachedInstallUuid = utf;
          return cachedInstallUuid;
        }
      }
    }
  } catch { /* ignore */ }

  const uuid = randomUUID();
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, encryptLocalSecret(uuid), { mode: 0o600 });
  } catch { /* 写不进去 = 下次启动换 uuid; CLI 侧那份会打醒目告警, 这里不重复刷屏 */ }
  cachedInstallUuid = uuid;
  return uuid;
}

/** 设备指纹 hash — 32 字符 base64url。算不出来返 null (调用方按空 fp 处理)。 */
export function computeDeviceFpHash(): string | null {
  if (cachedFpHash) return cachedFpHash;
  try {
    const cpu = os.cpus()[0];
    const blob: Record<string, string> = {
      machineId: getStableMachineId() || 'unknown',
      installUuid: readOrCreateInstallUuid(),
      cpuModel: cpu?.model?.trim().replace(/\s+/g, ' ') ?? 'unknown',
      cpuCount: String(os.cpus().length),
      ramGb: String(Math.round(os.totalmem() / 1e9)),
      platform: process.platform,
      osRelease: os.release(),
      arch: process.arch,
    };
    const stable = Object.keys(blob).sort().map((k) => `${k}=${blob[k]}\n`).join('');
    cachedFpHash = createHash('sha256').update(stable).digest('base64url').slice(0, 32);
    return cachedFpHash;
  } catch {
    return null;
  }
}
