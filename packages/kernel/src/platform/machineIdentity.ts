import { createHash } from 'node:crypto';

/** 把 32 位 hex 摘要排成 UUID 形状 —— 兼容既有的 device_id 格式 (服务端按 text 存, 但客户端/日志都当 UUID 读)。 */
function asUuidShape(hex: string): string {
  return (
    `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-` +
    `${hex.slice(16, 20)}-${hex.slice(20, 32)}`
  );
}

/**
 * 某一类客户端在这台机器上的稳定 device_id。
 *
 * [scope] 是客户端类别 —— 'desktop' / 'cli'。不同 scope 得到不同 id (它们在设备表里
 * 确实是不同的登录实体), 但 machineFingerprint 相同, 所以服务端仍然知道是同一台机器。
 */
export function deviceIdFromMachineId(machineId: string | null | undefined, scope: string): string | null {
  if (!machineId) return null;
  const h = createHash('sha256').update(`neox-${scope}-device-id:${machineId}`).digest('hex');
  return asUuidShape(h);
}

/**
 * 机器指纹 —— 上报给服务端做"这几行其实是同一台机器"的判据。
 *
 * 不是 machine-id 本身 (那是本地加密密钥的派生源, 绝不上云), 而是它的单向摘要, 且盐
 * 跟 device_id 那条不同 —— 拿到 fp 既反推不出 machine-id, 也算不出任何 device_id。
 */
export function machineFingerprintFromMachineId(machineId: string | null | undefined): string | null {
  if (!machineId) return null;
  return createHash('sha256').update(`neox-machine-fp:${machineId}`).digest('hex');
}
