import { describe, expect, it, beforeEach, vi } from 'vitest';

interface FakeEnv {
  cores: number;
  stored: Record<string, string>;
}

function installEnv({ cores, stored }: FakeEnv): void {
  const localStorage = {
    getItem: (k: string) => (k in stored ? stored[k] : null),
    setItem: (k: string, v: string) => { stored[k] = v; },
    removeItem: (k: string) => { delete stored[k]; },
  };
  (globalThis as any).window = { localStorage };
  (globalThis as any).localStorage = localStorage;
  /* node 的 navigator 是只读 getter, 直接赋值会抛 —— 必须 defineProperty 覆盖。 */
  Object.defineProperty(globalThis, 'navigator', {
    value: { hardwareConcurrency: cores },
    configurable: true,
    writable: true,
  });
}

/** 每次重新 import —— 模块里有 weakVerdictCache, 跨用例必须重置。 */
async function load() {
  vi.resetModules();
  return import('../motionPreferences');
}

describe('动效档位默认值', () => {
  beforeEach(() => { vi.resetModules(); });

  it('强机器 + 没存过偏好 → silk (全特效)', async () => {
    installEnv({ cores: 10, stored: {} });
    const m = await load();
    expect(m.getMotionPreference()).toBe('silk');
  });

  it('低配机 + 没存过偏好 → standard (降一档, 但不是 off)', async () => {
    installEnv({ cores: 4, stored: {} });
    const m = await load();
    expect(m.getMotionPreference()).toBe('standard');
  });

  it('低配机但用户手选过 silk → 尊重用户, 仍是 silk', async () => {
    installEnv({ cores: 4, stored: { 'neox.ui.motion': 'silk' } });
    const m = await load();
    expect(m.getMotionPreference()).toBe('silk');
  });

  it('强机器但用户手选过 off → 尊重用户, 仍是 off', async () => {
    installEnv({ cores: 10, stored: { 'neox.ui.motion': 'off' } });
    const m = await load();
    expect(m.getMotionPreference()).toBe('off');
  });

  it('存了非法值 → 回落到默认档, 不是崩', async () => {
    installEnv({ cores: 10, stored: { 'neox.ui.motion': 'turbo' } });
    const m = await load();
    expect(m.getMotionPreference()).toBe('silk');
  });
});

describe('detectWeakMachine', () => {
  beforeEach(() => { vi.resetModules(); });

  it('4 核及以下判为低配', async () => {
    installEnv({ cores: 4, stored: {} });
    const m = await load();
    const v = m.detectWeakMachine();
    expect(v.weak).toBe(true);
    expect(v.reason).toContain('4');
  });

  it('5 核以上不判低配 (宁可漏判, 不误伤强机器)', async () => {
    installEnv({ cores: 5, stored: {} });
    const m = await load();
    expect(m.detectWeakMachine().weak).toBe(false);
  });

  it('拿不到核数 (0) 时不降档', async () => {
    installEnv({ cores: 0, stored: {} });
    const m = await load();
    expect(m.detectWeakMachine().weak).toBe(false);
  });
});

describe('isMotionAutoDowngraded (设置页据此显示说明)', () => {
  beforeEach(() => { vi.resetModules(); });

  it('低配 + 没存过 → true (设置页要说出"已自动降档")', async () => {
    installEnv({ cores: 4, stored: {} });
    const m = await load();
    expect(m.isMotionAutoDowngraded()).toBe(true);
  });

  it('低配但用户手选过 → false (那是用户自己的选择, 不该说成自动)', async () => {
    installEnv({ cores: 4, stored: { 'neox.ui.motion': 'standard' } });
    const m = await load();
    expect(m.isMotionAutoDowngraded()).toBe(false);
  });

  it('强机器 → false', async () => {
    installEnv({ cores: 10, stored: {} });
    const m = await load();
    expect(m.isMotionAutoDowngraded()).toBe(false);
  });
});

describe('细致动效设置 (MotionDetails)', () => {
  let attrs: Map<string, string>;
  let styleProps: Map<string, string>;

  beforeEach(() => {
    vi.resetModules();
    attrs = new Map<string, string>();
    styleProps = new Map<string, string>();
    installEnv({ cores: 10, stored: {} });
    (globalThis as any).window.dispatchEvent = () => true;
    (globalThis as any).document = {
      documentElement: {
        setAttribute: (k: string, v: string) => attrs.set(k, v),
        getAttribute: (k: string) => attrs.get(k) ?? null,
        removeAttribute: (k: string) => attrs.delete(k),
        toggleAttribute: (k: string, force?: boolean) => { if (force) attrs.set(k, ''); else attrs.delete(k); },
        style: {
          setProperty: (k: string, v: string) => styleProps.set(k, v),
          getPropertyValue: (k: string) => styleProps.get(k) ?? '',
        },
      },
    };
    (globalThis as any).CustomEvent = class {
      type: string;
      detail: unknown;
      constructor(type: string, init?: { detail?: unknown }) {
        this.type = type;
        this.detail = init?.detail;
      }
    };
  });

  it('默认均衡节奏且全通道开启', async () => {
    const m = await load();
    expect(m.getMotionDetails()).toEqual(m.DEFAULT_MOTION_DETAILS);
    expect(m.getMotionSpeedScale()).toBe(1);
    expect(m.isMotionChannelEnabled('page')).toBe(true);
    expect(m.isMotionChannelEnabled('composer')).toBe(true);
  });

  it('单项开关与节奏倍率实时写入 <html data-motion-*> 与 --nx-motion-scale', async () => {
    const m = await load();
    m.setMotionDetails({ speed: 'snappy', page: false, composer: false });
    expect(m.getMotionSpeedScale()).toBe(0.72);
    expect(attrs.get('data-motion-speed')).toBe('snappy');
    expect(styleProps.get('--nx-motion-scale')).toBe('0.72');
    expect(attrs.get('data-motion-page')).toBe('off');
    expect(attrs.get('data-motion-composer')).toBe('off');
    expect(attrs.get('data-motion-popover')).toBe('on');
    expect(m.isMotionChannelEnabled('page')).toBe(false);
    expect(m.isMotionChannelEnabled('popover')).toBe(true);
  });

  it('全局档位切到 off 时所有通道返回 false', async () => {
    const m = await load();
    m.setMotionPreference('off');
    expect(m.isMotionChannelEnabled('page')).toBe(false);
    expect(m.isMotionChannelEnabled('composer')).toBe(false);
    expect(m.isMotionChannelEnabled('shell')).toBe(false);
  });

  it('resetMotionDetails 恢复默认并回写 DOM', async () => {
    const m = await load();
    m.setMotionDetails({ speed: 'gentle', micro: false, shell: false });
    expect(m.getMotionSpeedScale()).toBe(1.28);
    m.resetMotionDetails();
    expect(m.getMotionDetails()).toEqual(m.DEFAULT_MOTION_DETAILS);
    expect(attrs.get('data-motion-speed')).toBe('normal');
    expect(styleProps.get('--nx-motion-scale')).toBe('1');
    expect(attrs.get('data-motion-micro')).toBe('on');
    expect(attrs.get('data-motion-shell')).toBe('on');
  });
});
