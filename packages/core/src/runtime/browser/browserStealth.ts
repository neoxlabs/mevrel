/**
 * browserStealth — Zero-Fingerprint Anti-Detection Init Script (Wave 8 · BU-107 ~ BU-112)
 *
 * Runs cleanly on owned BrowserContexts without leaking any `__neox*` enumerable globals
 * or monkey-patching `window.fetch` / `XMLHttpRequest.prototype`.
 */

export const BROWSER_STEALTH_INIT_SCRIPT = `(() => {
  try {
    // 1. Hide navigator.webdriver without breaking descriptor inspection
    const navProto = Object.getPrototypeOf(navigator);
    if (navProto && 'webdriver' in navProto) {
      Object.defineProperty(navProto, 'webdriver', {
        get: () => undefined,
        configurable: true,
      });
    }
  } catch {}
  try {
    // 2. Ensure window.chrome.runtime exists on headless Chromium
    if (typeof window.chrome === 'undefined') {
      Object.defineProperty(window, 'chrome', {
        value: { runtime: {} },
        writable: true,
        enumerable: true,
        configurable: true,
      });
    } else if (!window.chrome.runtime) {
      window.chrome.runtime = {};
    }
  } catch {}
  try {
    // 3. Provide realistic navigator.languages if empty
    if (!navigator.languages || navigator.languages.length === 0) {
      Object.defineProperty(Object.getPrototypeOf(navigator), 'languages', {
        get: () => ['zh-CN', 'zh', 'en-US', 'en'],
        configurable: true,
      });
    }
  } catch {}
  try {
    // 4. Mask HeadlessChrome token in navigator.userAgent
    const ua = navigator.userAgent || '';
    if (ua.includes('HeadlessChrome/')) {
      const cleanUa = ua.replace(/HeadlessChrome\\//g, 'Chrome/');
      Object.defineProperty(Object.getPrototypeOf(navigator), 'userAgent', {
        get: () => cleanUa,
        configurable: true,
      });
    }
  } catch {}
})();`;
