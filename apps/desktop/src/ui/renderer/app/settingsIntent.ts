export const SETTINGS_INITIAL_TAB_KEY = 'neox-settings-initial-tab';
const FRESH_MS = 5_000;
let pending: { tab: string | null; at: number } | null = null;

function takeKey(): string | null {
  try {
    const v = localStorage.getItem(SETTINGS_INITIAL_TAB_KEY);
    if (v) localStorage.removeItem(SETTINGS_INITIAL_TAB_KEY);
    return v || null;
  } catch {
    return null;
  }
}

/** 有人要打开设置了。tab = 明确的目标页; 不给就看调用方刚写进 localStorage 的钥匙。 */
export function markSettingsIntent(tab?: string | null): void {
  /* 钥匙总要收走 —— 带了 tab 也一样, 否则它就是下一次的「过期钥匙」 */
  const key = takeKey();
  const t = tab || key;
  /* 同一次打开会进来两遍 (模块监听 + useSettingsPageNav): 第二遍没带 tab、钥匙也已收走, 别把第一遍的覆盖掉 */
  if (!t && pending?.tab && Date.now() - pending.at <= FRESH_MS) return;
  pending = { tab: t, at: Date.now() };
}

if (typeof window !== 'undefined') {
  takeKey();
  /* 模块一加载就挂: AppShell 首屏就 import 本文件, 早于任何人派这个事件 */
  window.addEventListener('neox:open-settings', (e: Event) => {
    markSettingsIntent((e as CustomEvent<{ tab?: string }>).detail?.tab);
  });
}

export function readFreshSettingsIntent(): string | null {
  if (pending && Date.now() - pending.at <= FRESH_MS) return pending.tab;
  try { return localStorage.getItem(SETTINGS_INITIAL_TAB_KEY); } catch { return null; }
}

export function clearSettingsIntent(): void {
  pending = null;
  takeKey();
}
