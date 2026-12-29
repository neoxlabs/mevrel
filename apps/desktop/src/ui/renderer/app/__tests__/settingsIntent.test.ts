import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';

const KEY = 'neox-settings-initial-tab';
const store = new Map<string, string>([[KEY, 'providers']]);
const target = new EventTarget();
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, String(v)); },
  removeItem: (k: string) => { store.delete(k); },
});
vi.stubGlobal('window', {
  addEventListener: target.addEventListener.bind(target),
  dispatchEvent: target.dispatchEvent.bind(target),
});
const open = (tab?: string) => target.dispatchEvent(Object.assign(new Event('neox:open-settings'), { detail: tab ? { tab } : undefined }));

let m: typeof import('../settingsIntent');
beforeAll(async () => { m = await import('../settingsIntent'); });

describe('settingsIntent', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(1_000_000); m.clearSettingsIntent(); });
  afterEach(() => { vi.useRealTimers(); });

  it('App 启动时残留的钥匙当过期清掉', () => {
    expect(store.has(KEY)).toBe(false);
  });

  it('事件带 tab: 认这个 tab, localStorage 立刻收走 (不会留到下一次)', () => {
    store.set(KEY, 'providers');
    open('providers');
    expect(store.has(KEY)).toBe(false);
    expect(m.readFreshSettingsIntent()).toBe('providers');
  });

  it('设置页已挂着接住了跳转 (clear) → 下一次从侧栏无 tab 打开: 不去 BYOK', () => {
    open('providers');
    m.clearSettingsIntent();
    vi.setSystemTime(1_000_000 + 60_000);
    open();
    expect(m.readFreshSettingsIntent()).toBeNull();
  });

  it('调用方先 setItem 再无 tab 打开: 收进内存, 第二遍无 tab 的标记不覆盖', () => {
    store.set(KEY, 'mobile');
    open();               // 模块监听收走钥匙
    m.markSettingsIntent(); // useSettingsPageNav 又进来一遍
    expect(m.readFreshSettingsIntent()).toBe('mobile');
  });

  it('超过几秒没挂上设置页: 意图作废', () => {
    open('providers');
    vi.setSystemTime(1_000_000 + 6_000);
    expect(m.readFreshSettingsIntent()).toBeNull();
  });
});
