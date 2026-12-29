
export type CoordConvention = 'pixels' | 'norm1000';

/** 0~1000 网格的家族; 其余 (Claude / GPT / Kimi / DeepSeek / 未知) 按截图像素 —— 说明里写明了图多大, 最不容易误解 */
const NORM1000_FAMILIES = /qwen|qwq|glm|gemini|ui-?tars|doubao|seed/i;

export function coordConventionFor(modelName?: string): CoordConvention {
  const name = String(modelName ?? '');
  // Qwen2.5-VL 训练时用的是绝对像素, 只有 Qwen3 起才改成 0~1000
  if (/qwen2\.5-vl/i.test(name)) return 'pixels';
  return NORM1000_FAMILIES.test(name) ? 'norm1000' : 'pixels';
}

/** 局部 1:1 放大截图在整窗内的归一化裁切框 (0~1 窗口比例)，用于把放大图坐标精确映射回整窗 (CU-082) */
export interface CropWindowRect {
  rx: number;
  ry: number;
  rw: number;
  rh: number;
}

export interface ShotSize {
  width: number;
  height: number;
  /** 若该截图来自 computer_snapshot({ region })，记录它在原窗口中的归一化位置与宽高 */
  crop?: CropWindowRect;
}

/** 将 region ({x,y,w,h}，0~1 比例或基于上一张完整截图的像素) 规范化为整窗 0~1 CropWindowRect */
export function normalizeRegionToCropRect(
  region: { x: number; y: number; w: number; h: number } | undefined,
  fullShot?: ShotSize,
): CropWindowRect | undefined {
  if (!region) return undefined;
  const { x, y, w, h } = region;
  if (![x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0) return undefined;
  const looksRatio = x >= 0 && y >= 0 && x <= 1 && y <= 1 && w <= 1 && h <= 1;
  if (looksRatio) {
    return {
      rx: Math.min(1, Math.max(0, x)),
      ry: Math.min(1, Math.max(0, y)),
      rw: Math.min(1, Math.max(0.01, w)),
      rh: Math.min(1, Math.max(0.01, h)),
    };
  }
  const baseW = fullShot?.width ?? 0;
  const baseH = fullShot?.height ?? 0;
  if (baseW <= 0 || baseH <= 0) return undefined;
  return {
    rx: Math.min(1, Math.max(0, x / baseW)),
    ry: Math.min(1, Math.max(0, y / baseH)),
    rw: Math.min(1, Math.max(0.01, w / baseW)),
    rh: Math.min(1, Math.max(0.01, h / baseH)),
  };
}

/** 模型报的点 → 桥要的窗口内比例 (夹到 0~1)。支持局部放大裁切自动映射回整窗 (CU-082)。 */
export function toWindowRatio(
  x: number, y: number, conv: CoordConvention, shot?: ShotSize,
): { dx: number; dy: number } | null {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  const clamp = (v: number) => Math.min(1, Math.max(0, v));
  let localDx: number;
  let localDy: number;
  if (conv === 'norm1000') {
    localDx = clamp(x / 1000);
    localDy = clamp(y / 1000);
  } else {
    if (!shot || !(shot.width > 0) || !(shot.height > 0)) return null;
    /* CU-081 容错兜底: 如果像素模型受旧记忆影响传了 (0..1, 0..1) 纯小数且不是原点，保留像素语义仅当 >=1；
     * 若明确 < 1 且 > 0 且图宽 > 100，仍视为像素（避免误伤左上 0.5px），但在 coordHint 中清晰标明像素上限。 */
    localDx = clamp(x / shot.width);
    localDy = clamp(y / shot.height);
  }
  if (shot?.crop) {
    return {
      dx: clamp(shot.crop.rx + localDx * shot.crop.rw),
      dy: clamp(shot.crop.ry + localDy * shot.crop.rh),
    };
  }
  return { dx: localDx, dy: localDy };
}

/** 截图说明里告诉模型怎么报坐标 —— 跟 toWindowRatio 用同一个约定 */
export function coordHint(conv: CoordConvention, shot?: ShotSize): string {
  const size = shot ? `${shot.width}×${shot.height}` : '';
  const cropNote = shot?.crop
    ? ' (This is a zoomed region; report x/y directly on THIS cropped image — coordinates are auto-mapped back to the full window.)'
    : '';
  return conv === 'norm1000'
    ? `To click something you see, pass x/y on a 0-1000 grid over this image (0,0 top-left, 1000,1000 bottom-right).${cropNote}`
    : `To click something you see, pass integer x/y in pixels of this ${size} image (0,0 top-left, max ${size}). Do NOT pass 0-1 decimals.${cropNote}`;
}

/* 同一个应用最近一张交给模型的截图多大 —— computer_run 换算像素坐标用。
 * 按应用记而不是全局一张: 模型可能先看 A 再操作 B。 */
const lastShotSize = new Map<string, ShotSize>();

export function rememberShotSize(app: string | undefined, size: ShotSize): void {
  lastShotSize.set(String(app ?? '').toLowerCase(), size);
}

export function lastShotSizeFor(app: string | undefined): ShotSize | undefined {
  return lastShotSize.get(String(app ?? '').toLowerCase());
}

/**
 * computer_run 的步骤: 模型按自己的坐标系报的 x/y (x2/y2) → 桥要的窗口内比例 dx/dy。
 * 老写法 (直接给 dx/dy 比例) 原样放行。像素约定但还没见过这个应用的截图 → 换不了, 报错让它先看一眼。
 */
export function convertStepPoints(args: any, modelName: string | undefined): { args: any } | { error: string } {
  if (!Array.isArray(args?.steps)) return { args };
  const conv = coordConventionFor(modelName);
  const shot = lastShotSizeFor(args.app);
  const steps = [];
  for (const [i, raw] of (args.steps as any[]).entries()) {
    const step = { ...raw };
    for (const [xk, yk, dxk, dyk] of [['x', 'y', 'dx', 'dy'], ['x2', 'y2', 'dx2', 'dy2']] as const) {
      if (typeof step[xk] !== 'number' || typeof step[yk] !== 'number') continue;
      const r = toWindowRatio(step[xk], step[yk], conv, shot);
      if (!r) return { error: `Step ${i + 1}: x/y are pixels of the last screenshot, but there is no screenshot of ${args.app ?? 'this app'} yet — call computer_snapshot first.` };
      step[dxk] = r.dx;
      step[dyk] = r.dy;
      delete step[xk];
      delete step[yk];
    }
    steps.push(step);
  }
  return { args: { ...args, steps } };
}
