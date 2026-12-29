let visibilityMode: 'auto' | 'visible' | 'headless' = 'auto';

export function requestVisibleBrowser(): void { visibilityMode = 'visible'; }

/** 显式收回右侧内嵌 (无头模式)，即使 NEOX_BROWSER_HEADLESS=0 也生效 */
export function requestHeadlessBrowser(): void { visibilityMode = 'headless'; }

/** Chrome 关掉之后回到默认 (下次起无头) */
export function resetBrowserVisibility(): void { visibilityMode = 'auto'; }

export function wantsVisibleBrowser(): boolean {
  if (visibilityMode === 'visible') return true;
  if (visibilityMode === 'headless') return false;
  return process.env.NEOX_BROWSER_HEADLESS === '0';
}
