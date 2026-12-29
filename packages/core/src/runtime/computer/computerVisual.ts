/**
 * Computer Use v2 视觉辅助 — 感知哈希差分 (visual_hash) 与局部放大区域规范化
 *
 * 用于 axBlind 自绘应用 (微信 / 飞书 / WPS / Canvas / 游戏) 和 click_at / hover 步骤:
 * 取代原来"直接跳过断言 + 盲睡 80-400ms", 通过 Swift 桥的 16×16 感知差分哈希 (~15ms)
 * 在 50-300ms 内实证界面像素是否真的发生变化。
 */

import { getOsBridge } from './osBridgeClient.js';

export interface ComputerCropRegion {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 256-bit 感知哈希汉明距离阈值 (≥6 bits ≈ 2.3% 网格变化即视为真实界面变化, 抗亚像素抗锯齿噪声) */
export const VISUAL_CHANGE_MIN_BITS = 6;

const POPCOUNT_4 = [0, 1, 1, 2, 1, 2, 2, 3, 1, 2, 2, 3, 2, 3, 3, 4];

/** 两条等长 hex 哈希之间的汉明距离 (位数差)。长度不同或含非法字符返回 Infinity。 */
export function hexHammingDistance(a: string, b: string): number {
  if (!a || !b || a.length !== b.length) return Number.POSITIVE_INFINITY;
  let dist = 0;
  for (let i = 0; i < a.length; i++) {
    const na = parseInt(a[i]!, 16);
    const nb = parseInt(b[i]!, 16);
    if (Number.isNaN(na) || Number.isNaN(nb)) return Number.POSITIVE_INFINITY;
    dist += POPCOUNT_4[na ^ nb]!;
  }
  return dist;
}

let visualHashUsable = true;

/** 测试用: 重置 visual_hash 可用探测标记 */
export function resetVisualHashSupport(): void {
  visualHashUsable = true;
}

/** 从桥获取目标窗口当前 16×16 视觉哈希 (~15ms)。老桥不支持时自动降级返回 null。 */
export async function visualHashProbe(
  app: string | undefined,
  region?: ComputerCropRegion,
): Promise<string | null> {
  if (!visualHashUsable) return null;
  try {
    const r = await getOsBridge().request({
      op: 'visual_hash',
      ...(app ? { app } : {}),
      ...(region ? { region } : {}),
    }) as { ok?: boolean; hash?: string; code?: string };
    if (r?.ok && typeof r.hash === 'string' && r.hash.length >= 16) return r.hash;
    if (r?.code === 'unknown_op') visualHashUsable = false;
    return null;
  } catch {
    return null;
  }
}

/** 轮询等待窗口视觉像素变化 (用于 axBlind / click_at / watch:"visual") */
export async function awaitVisualChange(
  app: string | undefined,
  baseline: string,
  timeoutMs = 3500,
  signal?: AbortSignal,
  minBits = VISUAL_CHANGE_MIN_BITS,
): Promise<{ changed: boolean; bits: number; reason?: string }> {
  const deadline = Date.now() + Math.max(300, timeoutMs);
  let maxBits = 0;
  while (Date.now() < deadline) {
    if (signal?.aborted) return { changed: false, bits: maxBits, reason: '用户中断' };
    await new Promise((r) => setTimeout(r, 110));
    const now = await visualHashProbe(app);
    if (!now) continue;
    const bits = hexHammingDistance(baseline, now);
    if (bits > maxBits) maxBits = bits;
    if (bits >= minBits) return { changed: true, bits };
  }
  return {
    changed: false,
    bits: maxBits,
    reason: `视觉断言在 ${timeoutMs}ms 内未检测到明显画面变化 (最大差异 ${maxBits} bits < 阈值 ${minBits}) — 可能点偏了、目标不可点、或页面本来就在目标状态。`,
  };
}

/** 规范化用户传入的局部放大区域 ({x,y,w,h} 或 {x,y,width,height}) */
export function normalizeCropRegion(raw: unknown): ComputerCropRegion | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const o = raw as Record<string, unknown>;
  const x = Number(o.x);
  const y = Number(o.y);
  const w = Number(o.w ?? o.width);
  const h = Number(o.h ?? o.height);
  if (![x, y, w, h].every((n) => Number.isFinite(n)) || x < 0 || y < 0 || w <= 0 || h <= 0) return undefined;
  return { x, y, w, h };
}
