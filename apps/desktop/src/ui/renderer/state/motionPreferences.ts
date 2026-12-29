import { useEffect, useState } from 'react';

export type MotionMode = 'off' | 'standard' | 'silk';

const MOTION_KEY = 'neox.ui.motion';
const MOTION_EVENT = 'neox:motion-change';
const DEFAULT_MOTION: MotionMode = 'silk';
/** 低配机首启默认档。不是 off —— 特效还在, 只是不走 silk 那套高频微交互。 */
const WEAK_MACHINE_MOTION: MotionMode = 'standard';

function normalizeMotion(value: unknown): MotionMode {
  return value === 'off' || value === 'standard' || value === 'silk' ? value : DEFAULT_MOTION;
}

export interface WeakMachineVerdict {
  weak: boolean;
  /** 给人看的一句话原因, 空串 = 没命中 */
  reason: string;
}

let weakVerdictCache: WeakMachineVerdict | null = null;

export function detectWeakMachine(): WeakMachineVerdict {
  if (weakVerdictCache) return weakVerdictCache;
  if (typeof navigator === 'undefined') {
    weakVerdictCache = { weak: false, reason: '' };
    return weakVerdictCache;
  }
  const cores = navigator.hardwareConcurrency || 0;
  const weak = cores > 0 && cores <= 4;
  weakVerdictCache = { weak, reason: weak ? `${cores} 核` : '' };
  return weakVerdictCache;
}

export function getMotionPreference(): MotionMode {
  if (typeof window === 'undefined') return DEFAULT_MOTION;
  try {
    const raw = window.localStorage.getItem(MOTION_KEY);
    /* 没存过 = 新用户, 按机器能力给默认档 (不是 off, 也不是一律 silk) */
    if (raw != null) return normalizeMotion(raw);
    return detectWeakMachine().weak ? WEAK_MACHINE_MOTION : DEFAULT_MOTION;
  } catch {
    return DEFAULT_MOTION;
  }
}

/** 当前生效的档位是不是"机器能力自动定的" (而非用户手选)。设置页用它决定显不显示那行说明。 */
export function isMotionAutoDowngraded(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    /* 用户手选过就不是自动的了 —— 以 MOTION_KEY 存在为准, 比记一个额外标记可靠 */
    if (window.localStorage.getItem(MOTION_KEY) != null) return false;
    return detectWeakMachine().weak;
  } catch {
    return false;
  }
}

/** 把档位写到 <html data-motion>。幂等, 可以随便多调。 */
export function applyMotionPreference(mode: MotionMode = getMotionPreference()): void {
  if (typeof document === 'undefined') return;
  document.documentElement.setAttribute('data-motion', normalizeMotion(mode));
  /* data-low-end: 标记「这台机器被自动判为低配」。styles/motion-lite.css 靠它收敛
   * 重复/装饰动画 —— 只在 standard 档生效, 用户手选 silk 就完全让位。
   * 挂在这里而不是单独一个函数, 是因为它跟档位是同一次启动判定, 分开会漏挂。 */
  try {
    document.documentElement.toggleAttribute('data-low-end', detectWeakMachine().weak);
  } catch { /* ignore */ }
}

export function setMotionPreference(mode: MotionMode): void {
  const next = normalizeMotion(mode);
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(MOTION_KEY, next);
  } catch {
    /* per-device 偏好写不进去就算了, 不该因此报错 */
  }
  applyMotionPreference(next);
  window.dispatchEvent(new CustomEvent(MOTION_EVENT, { detail: { motion: next } }));
}

const VIBRANCY_KEY = 'neox.ui.windowVibrancy';
const VIBRANCY_EVENT = 'neox:window-vibrancy-change';

export function getWindowVibrancy(): boolean {
  void VIBRANCY_KEY;
  return false;
}

/** 把偏好推给 main 进程。幂等; 非 macOS 上 main 侧直接返回 false。 */
export function applyWindowVibrancy(enabled: boolean = getWindowVibrancy()): void {
  const api = (window as any)?.neox;
  if (!api?.setWindowVibrancy) return;
  /* 关掉时给一个实色兜底 —— 只摘 vibrancy 会留下一个透明窗, 比开着还糟:
     既没有模糊, 又还走非不透明合成路径。取当前画布色最保险。 */
  const opaqueColor = (() => {
    try {
      const bg = getComputedStyle(document.body).backgroundColor;
      return bg && bg !== 'rgba(0, 0, 0, 0)' ? bg : undefined;
    } catch { return undefined; }
  })();
  void api.setWindowVibrancy({ enabled, opaqueColor }).catch(() => { /* 老版本 preload 没这个方法 */ });
  try {
    if (typeof document !== 'undefined') {
      document.documentElement.setAttribute('data-window-glass', enabled ? 'on' : 'off');
    }
  } catch { /* ignore */ }
}

let skinGlassOn: boolean | null = null;
export function syncSkinWindowGlass(): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const isMac = root.getAttribute('data-platform') === 'darwin'
    || (typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform || ''));
  const want = isMac && root.getAttribute('data-theme-skin') === 'obsidian';
  if (want === skinGlassOn) return;
  const api = (window as any)?.neox;
  if (want) {
    root.setAttribute('data-skin-glass', 'on');
    void api?.setWindowVibrancy?.({ enabled: true, material: 'sidebar', appearance: 'dark' })?.catch?.(() => {});
  } else {
    root.removeAttribute('data-skin-glass');
    /* 第一次进来且本来就不是黑玻璃: 什么都不发, 别动起窗时的实色 */
    if (skinGlassOn) {
      const opaqueColor = (() => {
        try { return getComputedStyle(root).getPropertyValue('--neox-bg-canvas').trim() || undefined; } catch { return undefined; }
      })();
      void api?.setWindowVibrancy?.({ enabled: false, opaqueColor, appearance: 'system' })?.catch?.(() => {});
    }
  }
  skinGlassOn = want;
}

export function setWindowVibrancy(enabled: boolean): void {
  if (typeof window === 'undefined') return;
  try { window.localStorage.setItem(VIBRANCY_KEY, enabled ? 'on' : 'off'); } catch { /* ignore */ }
  applyWindowVibrancy(enabled);
  window.dispatchEvent(new CustomEvent(VIBRANCY_EVENT, { detail: { enabled } }));
}

export function useWindowVibrancy(): [boolean, (v: boolean) => void] {
  const [on, setOn] = useState<boolean>(() => getWindowVibrancy());
  useEffect(() => {
    const sync = () => setOn(getWindowVibrancy());
    window.addEventListener(VIBRANCY_EVENT, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(VIBRANCY_EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);
  return [on, setWindowVibrancy];
}

export function useMotionPreference(): [MotionMode, (mode: MotionMode) => void] {
  const [motion, setMotion] = useState<MotionMode>(() => getMotionPreference());
  useEffect(() => {
    const sync = () => setMotion(getMotionPreference());
    window.addEventListener(MOTION_EVENT, sync);
    /* 多窗口: 另一个窗口改了偏好这边跟着变 */
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(MOTION_EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);
  return [motion, setMotionPreference];
}

const COMPOSER_RING_KEY = 'neox.ui.composerRing';
const COMPOSER_RING_EVENT = 'neox:composer-ring-change';

export function getComposerRing(): boolean {
  if (typeof window === 'undefined') return true;
  try { return window.localStorage.getItem(COMPOSER_RING_KEY) !== 'off'; } catch { return true; }
}

export function applyComposerRing(on: boolean = getComposerRing()): void {
  if (typeof document === 'undefined') return;
  document.documentElement.setAttribute('data-composer-ring', on ? 'on' : 'off');
}

export function setComposerRing(on: boolean): void {
  try { window.localStorage.setItem(COMPOSER_RING_KEY, on ? 'on' : 'off'); } catch { /* ignore */ }
  applyComposerRing(on);
  window.dispatchEvent(new CustomEvent(COMPOSER_RING_EVENT));
}

export function useComposerRing(): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState<boolean>(() => getComposerRing());
  useEffect(() => {
    const sync = () => setOn(getComposerRing());
    window.addEventListener(COMPOSER_RING_EVENT, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(COMPOSER_RING_EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);
  return [on, setComposerRing];
}

export type MotionSpeed = 'snappy' | 'normal' | 'gentle';
export type MotionChannel = 'page' | 'composer' | 'popover' | 'micro' | 'shell';

export interface MotionDetails {
  speed: MotionSpeed;
  page: boolean;
  composer: boolean;
  popover: boolean;
  micro: boolean;
  shell: boolean;
}

export const DEFAULT_MOTION_DETAILS: MotionDetails = {
  speed: 'normal',
  page: true,
  composer: true,
  popover: true,
  micro: true,
  shell: true,
};

const MOTION_DETAILS_KEY = 'neox.ui.motionDetails';
const MOTION_DETAILS_EVENT = 'neox:motion-details-change';

const SPEED_SCALE: Record<MotionSpeed, number> = {
  snappy: 0.72,
  normal: 1,
  gentle: 1.28,
};

function normalizeMotionDetails(raw: unknown): MotionDetails {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_MOTION_DETAILS };
  const obj = raw as Partial<Record<keyof MotionDetails, unknown>>;
  const speed: MotionSpeed = obj.speed === 'snappy' || obj.speed === 'gentle' ? obj.speed : 'normal';
  return {
    speed,
    page: obj.page !== false,
    composer: obj.composer !== false,
    popover: obj.popover !== false,
    micro: obj.micro !== false,
    shell: obj.shell !== false,
  };
}

export function getMotionDetails(): MotionDetails {
  if (typeof window === 'undefined') return { ...DEFAULT_MOTION_DETAILS };
  try {
    const raw = window.localStorage.getItem(MOTION_DETAILS_KEY);
    if (!raw) return { ...DEFAULT_MOTION_DETAILS };
    return normalizeMotionDetails(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_MOTION_DETAILS };
  }
}

export function getMotionSpeedScale(speed: MotionSpeed = getMotionDetails().speed): number {
  return SPEED_SCALE[speed] ?? 1;
}

export function applyMotionDetails(details: MotionDetails = getMotionDetails()): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const d = normalizeMotionDetails(details);
  root.setAttribute('data-motion-speed', d.speed);
  root.style.setProperty('--nx-motion-scale', String(SPEED_SCALE[d.speed]));
  root.setAttribute('data-motion-page', d.page ? 'on' : 'off');
  root.setAttribute('data-motion-composer', d.composer ? 'on' : 'off');
  root.setAttribute('data-motion-popover', d.popover ? 'on' : 'off');
  root.setAttribute('data-motion-micro', d.micro ? 'on' : 'off');
  root.setAttribute('data-motion-shell', d.shell ? 'on' : 'off');
}

export function setMotionDetails(patch: Partial<MotionDetails>): MotionDetails {
  const next = normalizeMotionDetails({ ...getMotionDetails(), ...patch });
  if (typeof window !== 'undefined') {
    try { window.localStorage.setItem(MOTION_DETAILS_KEY, JSON.stringify(next)); } catch { /* ignore */ }
    applyMotionDetails(next);
    window.dispatchEvent(new CustomEvent(MOTION_DETAILS_EVENT, { detail: next }));
  }
  return next;
}

export function resetMotionDetails(): MotionDetails {
  const next = { ...DEFAULT_MOTION_DETAILS };
  if (typeof window !== 'undefined') {
    try { window.localStorage.removeItem(MOTION_DETAILS_KEY); } catch { /* ignore */ }
    applyMotionDetails(next);
    window.dispatchEvent(new CustomEvent(MOTION_DETAILS_EVENT, { detail: next }));
  }
  return next;
}

export function isMotionChannelEnabled(channel: MotionChannel): boolean {
  if (getMotionPreference() === 'off') return false;
  return getMotionDetails()[channel];
}

export function useMotionDetails(): [MotionDetails, (patch: Partial<MotionDetails>) => void, () => void] {
  const [details, setDetails] = useState<MotionDetails>(() => getMotionDetails());
  useEffect(() => {
    const sync = () => setDetails(getMotionDetails());
    window.addEventListener(MOTION_DETAILS_EVENT, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(MOTION_DETAILS_EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);
  return [details, (patch) => { setMotionDetails(patch); }, () => { resetMotionDetails(); }];
}
