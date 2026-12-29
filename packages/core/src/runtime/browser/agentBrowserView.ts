import type { Page } from 'playwright-core';
import { getBrowserManager } from './browserManager.js';

export interface ViewTab { id: string; url: string; title: string; active: boolean; favicon?: string }
export interface ViewFrame {
  tabs: ViewTab[];
  url: string;
  title: string;
  /** jpeg data URL; 页面还没内容时为空 */
  image: string;
  /** 这一帧对应的页面 CSS 尺寸 —— 右栏按它把点击坐标换算回页面 */
  width: number;
  height: number;
  canGoBack: boolean;
  /** 页面缩放, 1 = 100% */
  zoom: number;
  /** 「在页面中查找」的结果: 命中几处 (没在查时不给) */
  found?: number;
  /** 推流帧序号; 0 = 不是推流帧 (兜底截图 / 空白页) */
  seq: number;
}

export type ViewAction =
  | { type: 'click'; x: number; y: number; button?: 'left' | 'right'; clickCount?: number }
  | { type: 'move'; x: number; y: number }
  /* 按下 / 抬起分开发 —— 拖动 (滑块验证、拖拽排序、框选) 要靠这两个夹着 move */
  | { type: 'down'; x: number; y: number; button?: 'left' | 'right'; clickCount?: number }
  | { type: 'up'; x: number; y: number; button?: 'left' | 'right'; clickCount?: number }
  | { type: 'wheel'; dx: number; dy: number; x?: number; y?: number }
  | { type: 'type'; text: string }
  | { type: 'key'; key: string }
  | { type: 'goto'; url: string }
  | { type: 'back' } | { type: 'forward' } | { type: 'reload' }
  | { type: 'newTab'; url?: string }
  | { type: 'selectTab'; id: string }
  | { type: 'closeTab'; id: string }
  | { type: 'find'; text: string; backwards?: boolean }
  | { type: 'zoom'; factor: number }
  | { type: 'clearData' };

const zoomOf = new WeakMap<Page, number>();
let lastFound: number | undefined;

const ids = new WeakMap<Page, string>();
let seq = 0;
let activeId: string | null = null;
let userPinnedTab = false;
let lastKnownPageCount = 0;

function idOf(p: Page): string {
  let id = ids.get(p);
  if (!id) { id = `t${++seq}`; ids.set(p, id); }
  return id;
}

/** 用户选过的那一页; 若 Agent 新开了标签且用户未显式锁定旧标签，则自动跟随新标签 */
function activePage(): Page | null {
  const pages = getBrowserManager().ownedPages();
  const count = pages.length;
  const newest = pages.filter((p) => p.url() !== 'about:blank').at(-1) ?? pages.at(-1) ?? null;
  if (count > lastKnownPageCount && !userPinnedTab && newest) {
    activeId = idOf(newest);
  }
  lastKnownPageCount = count;
  const picked = activeId ? pages.find((p) => idOf(p) === activeId) : undefined;
  if (picked) return picked;
  userPinnedTab = false;
  if (newest) activeId = idOf(newest);
  return newest;
}

/** 0ms 同步读取当前活跃页面的 CSS 视口尺寸，供 AI 实时光标归一化坐标使用 */
export function getActiveViewportSize(page?: Page | null): { width: number; height: number } {
  const target = page ?? activePage();
  if (target) {
    const fitted = winOf.get(target)?.size;
    if (fitted && fitted.width > 0 && fitted.height > 0) return fitted;
    const vp = target.viewportSize();
    if (vp && vp.width > 0 && vp.height > 0) return vp;
  }
  if (cast && cast.width > 0 && cast.height > 0) {
    return { width: cast.width, height: cast.height };
  }
  return { width: 1280, height: 800 };
}

function normalizeUrl(raw: string): string {
  const s = raw.trim();
  if (!s) return 'about:blank';
  if (/^[a-z][a-z0-9+.-]*:/i.test(s)) return s;
  if (/^[^\s]+\.[^\s]{2,}(\/.*)?$/.test(s) || /^localhost(:\d+)?/.test(s)) return `https://${s}`.replace(/^https:\/\/localhost/, 'http://localhost');
  return `https://www.google.com/search?q=${encodeURIComponent(s)}`;
}

type CDP = import('playwright-core').CDPSession;
const cdpOf = new WeakMap<Page, Promise<CDP>>();
function cdpFor(page: Page): Promise<CDP> {
  let s = cdpOf.get(page);
  if (!s) {
    s = page.context().newCDPSession(page);
    cdpOf.set(page, s);
    s.catch(() => cdpOf.delete(page));
    page.once('close', () => cdpOf.delete(page));
  }
  return s;
}

interface Cast {
  page: Page;
  cdp: CDP;
  seq: number;
  data: string;
  /** 这一帧的页面 CSS 尺寸 (点击坐标换算用) */
  width: number;
  height: number;
  max: { w: number; h: number };
  waiters: Set<() => void>;
  onFrame: (p: any) => void;
}
let cast: Cast | null = null;
let castStarting: Promise<Cast | null> | null = null;

async function stopCast(): Promise<void> {
  const c = cast;
  cast = null;
  if (!c) return;
  c.cdp.off('Page.screencastFrame', c.onFrame);
  for (const w of c.waiters) w();
  await c.cdp.send('Page.stopScreencast').catch(() => {});
}

async function ensureCast(page: Page, size: { width: number; height: number }): Promise<Cast | null> {
  /* 帧的像素上限 = 视口 × 2 (Retina 清楚, 又不至于编码过大) */
  const max = { w: Math.round(size.width * 2), h: Math.round(size.height * 2) };
  if (cast && cast.page === page && !page.isClosed() && cast.max.w === max.w && cast.max.h === max.h) return cast;
  if (castStarting) return castStarting;
  castStarting = (async () => {
    try {
      const reuse = cast && cast.page === page && !page.isClosed() ? cast : null;
      if (!reuse) await stopCast();
      const cdp = reuse?.cdp ?? await cdpFor(page);
      const c: Cast = reuse ?? {
        page, cdp, seq: 0, data: '', width: size.width, height: size.height, max,
        waiters: new Set(),
        onFrame: (p: any) => {
          void cdp.send('Page.screencastFrameAck', { sessionId: p.sessionId }).catch(() => {});
          if (cast !== c) return;
          c.seq++;
          c.data = p.data;
          c.width = Math.round(p.metadata?.deviceWidth || c.width);
          c.height = Math.round(p.metadata?.deviceHeight || c.height);
          const ws = [...c.waiters];
          c.waiters.clear();
          for (const w of ws) w();
        },
      };
      if (!reuse) {
        cdp.on('Page.screencastFrame', c.onFrame);
        page.once('close', () => { if (cast === c) void stopCast(); });
      } else {
        await cdp.send('Page.stopScreencast').catch(() => {});
      }
      c.max = max;
      await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 70, maxWidth: max.w, maxHeight: max.h, everyNthFrame: 1 });
      cast = c;
      return c;
    } catch {
      await stopCast();
      return null;
    } finally {
      castStarting = null;
    }
  })();
  return castStarting;
}

/** 等下一帧 (或超时) */
function nextFrame(c: Cast, timeoutMs: number): Promise<void> {
  return new Promise((resolve) => {
    const t = setTimeout(() => { c.waiters.delete(done); resolve(); }, timeoutMs);
    const done = () => { clearTimeout(t); resolve(); };
    c.waiters.add(done);
  });
}

/* 标签 / 标题 / 能否后退: 每帧都取太浪费 (每个 tab 一次 CDP 往返), 300ms 取一次 */
let metaCache: { at: number; page: Page; url: string; tabs: ViewTab[]; title: string; canGoBack: boolean } | null = null;
async function pageMeta(page: Page) {
  const mgr = getBrowserManager();
  const pages = mgr.ownedPages();
  if (metaCache && metaCache.page === page && metaCache.url === page.url() && performance.now() - metaCache.at < 300
    && metaCache.tabs.length === pages.length) {
    return metaCache;
  }
  const [tabs, canGoBack, title] = await Promise.all([
    Promise.all(pages.map(async (p) => ({ id: idOf(p), url: p.url(), title: await p.title().catch(() => ''), active: p === page, favicon: faviconOf(p.url()) } as ViewTab))),
    page.evaluate(() => ((globalThis as any).history?.length ?? 0) > 1).catch(() => false),
    page.title().catch(() => ''),
  ]);
  metaCache = { at: performance.now(), page, url: page.url(), tabs, title, canGoBack };
  return metaCache;
}

async function fastShot(page: Page, size: { width: number; height: number }): Promise<string | null> {
  try {
    const cdp = await cdpFor(page);
    /* 不给 clip 时 CDP 出 1 倍图, Retina 上发糊: 按视口给 clip, scale 2。
     * clip 是整页坐标 —— 要从当前滚动位置截, 不然滚下去后上半截是空的 */
    const m = await cdp.send('Page.getLayoutMetrics') as { cssVisualViewport?: { pageX: number; pageY: number } };
    const vx = m.cssVisualViewport?.pageX ?? 0, vy = m.cssVisualViewport?.pageY ?? 0;
    const r = await cdp.send('Page.captureScreenshot', {
      format: 'jpeg', quality: 62, optimizeForSpeed: true,
      clip: { x: vx, y: vy, width: size.width, height: size.height, scale: 2 },
    } as any) as { data: string };
    return r.data;
  } catch {
    cdpOf.delete(page);
    const buf = await page.screenshot({ type: 'jpeg', quality: 62, timeout: 4000, scale: 'device' }).catch(() => null);
    return buf ? buf.toString('base64') : null;
  }
}

interface WinState { id: number; padW: number; padH: number; key: string; size: { width: number; height: number } }
const winOf = new WeakMap<Page, WinState>();
async function fitWindow(page: Page, vw: number, vh: number): Promise<{ width: number; height: number }> {
  /* 比 500 窄: 页面按 500 宽排, 高度按同样比例放大 —— 缩进右栏时正好铺满, 不留边 */
  const w = Math.max(500, vw);
  const h = vw < 500 ? Math.round((vh * 500) / vw) : vh;
  const key = `${w}x${h}`;
  const known = winOf.get(page);
  if (known?.key === key) return known.size;
  const cdp = await cdpFor(page);
  let st = known;
  if (!st) {
    const { windowId } = await cdp.send('Browser.getWindowForTarget') as { windowId: number };
    const { bounds } = await cdp.send('Browser.getWindowBounds', { windowId }) as { bounds: { width: number; height: number } };
    const inner = await Promise.race([
      page.evaluate(() => [(globalThis as any).innerWidth as number, (globalThis as any).innerHeight as number]),
      new Promise<null>((r) => setTimeout(() => r(null), 1500)),
    ]).catch(() => null);
    const padW = inner ? Math.max(0, bounds.width - inner[0]) : 0;
    const padH = inner ? Math.max(0, bounds.height - inner[1]) : 87;
    st = { id: windowId, padW, padH, key: '', size: { width: w, height: h } };
    winOf.set(page, st);
  }
  await cdp.send('Browser.setWindowBounds', { windowId: st.id, bounds: { width: w + st.padW, height: h + st.padH, windowState: 'normal' } });
  st.key = key;
  st.size = { width: w, height: h };
  return st.size;
}

/**
 * 取一帧。`since` = 右栏手上那帧的序号: 给了就挂着等新帧 (最多 waitMs), 有了立刻返回 ——
 * 等于把 Chrome 推过来的帧原样转给右栏。没给就立刻返回当前帧。
 */
export async function captureViewFrame(
  viewport?: { width: number; height: number },
  since?: number,
  waitMs = 800,
): Promise<ViewFrame | null> {
  const mgr = getBrowserManager();
  const page = activePage();
  if (!page) { await stopCast(); return null; }
  const headless = mgr.isOwnedHeadless();
  const fitted = headless && viewport && viewport.width >= 200 && viewport.height >= 150
    ? await fitWindow(page, Math.round(viewport.width), Math.round(viewport.height)).catch(() => null)
    : headless && !viewport && !winOf.has(page)
      ? await fitWindow(page, 1280, 800).catch(() => null)
      : null;
  const size = fitted ?? page.viewportSize()
    ?? await page.evaluate(() => ({ width: (globalThis as any).innerWidth as number, height: (globalThis as any).innerHeight as number }))
      .catch(() => ({ width: 1280, height: 800 }));
  const blank = page.url() === 'about:blank';
  const reusePassive = !viewport && cast && cast.page === page && !page.isClosed();
  const c = blank ? null : (reusePassive ? cast : await ensureCast(page, size));
  if (c) {
    if (since !== undefined && c.seq <= since && c.seq > 0) await nextFrame(c, waitMs);
    /* 刚开始推流, 第一帧还没到: 稍等; 还没有 (窗口被挡住时有窗 Chrome 不出帧) 就截一张兜底 */
    else if (c.seq === 0) await nextFrame(c, 300);
  }
  if (activePage() !== page) return captureViewFrame(viewport);
  const meta = await pageMeta(page);
  let image = '';
  let width = size.width, height = size.height, seq = 0;
  if (c && c.seq > 0 && cast === c) {
    image = `data:image/jpeg;base64,${c.data}`;
    width = c.width; height = c.height; seq = c.seq;
  } else if (!blank) {
    const b64 = await fastShot(page, size);
    if (b64) image = `data:image/jpeg;base64,${b64}`;
  }
  return {
    tabs: meta.tabs, url: page.url(), title: meta.title,
    image, width, height, canGoBack: meta.canGoBack,
    zoom: zoomOf.get(page) ?? 1,
    seq,
    ...(lastFound !== undefined ? { found: lastFound } : {}),
  };
}

/** BU-006: 零开销复用当前活跃 Screencast 最新帧，避免 persistBrowserPreviewShot 另起 CDP 阻塞 */
export function getLatestCastFrameBuffer(): Buffer | undefined {
  if (!cast || !cast.data || cast.seq <= 0 || cast.page.isClosed()) return undefined;
  try { return Buffer.from(cast.data, 'base64'); } catch { return undefined; }
}

export async function applyViewAction(a: ViewAction): Promise<void> {
  const mgr = getBrowserManager();
  if (a.type === 'newTab') {
    const p = await mgr.newOwnedPage(a.url ? normalizeUrl(a.url) : undefined);
    if (p) { activeId = idOf(p); userPinnedTab = false; }
    return;
  }
  if (a.type === 'selectTab') { activeId = a.id; userPinnedTab = true; await activePage()?.bringToFront().catch(() => {}); return; }
  if (a.type === 'closeTab') {
    const p = mgr.ownedPages().find((x) => idOf(x) === a.id);
    if (p && mgr.ownedPages().length > 1) await p.close().catch(() => {});
    if (activeId === a.id) { activeId = null; userPinnedTab = false; }
    return;
  }
  const page = activePage();
  if (!page) {
    if (a.type === 'goto') { const p = await mgr.newOwnedPage(normalizeUrl(a.url)); if (p) activeId = idOf(p); }
    return;
  }
  /* BU-126: 右栏人工接管操作前放行 takeover guard，杜绝人类点右栏被自己人拦截 */
  if (a.type === 'click' || a.type === 'down' || a.type === 'up' || a.type === 'type' || a.type === 'key' || a.type === 'wheel') {
    await page.evaluate('try{window.__neoxTakeoverGuard&&window.__neoxTakeoverGuard.pause(2000)}catch(e){}').catch(() => {});
  }
  switch (a.type) {
    case 'click': await page.mouse.click(a.x, a.y, { button: a.button ?? 'left', clickCount: a.clickCount ?? 1 }); break;
    case 'move': await page.mouse.move(a.x, a.y); break;
    case 'down':
      await page.mouse.move(a.x, a.y);
      await page.mouse.down({ button: a.button ?? 'left', clickCount: a.clickCount ?? 1 });
      break;
    case 'up':
      await page.mouse.move(a.x, a.y);
      await page.mouse.up({ button: a.button ?? 'left', clickCount: a.clickCount ?? 1 });
      break;
    case 'wheel':
      if (a.x != null && a.y != null) await page.mouse.move(a.x, a.y);
      await page.mouse.wheel(a.dx, a.dy);
      break;
    /* BU-128: 中文/CJK 走 insertText，解决 keyboard.type 丢中文 IME 问题 */
    case 'type':
      if (/[^\x00-\x7F]/.test(a.text)) await page.keyboard.insertText(a.text);
      else await page.keyboard.type(a.text);
      break;
    case 'key': await page.keyboard.press(a.key); break;
    case 'goto': await page.goto(normalizeUrl(a.url), { waitUntil: 'domcontentloaded', timeout: 20_000 }).catch(() => {}); break;
    case 'back': await page.goBack({ timeout: 10_000 }).catch(() => {}); break;
    case 'forward': await page.goForward({ timeout: 10_000 }).catch(() => {}); break;
    case 'reload': await page.reload({ timeout: 20_000 }).catch(() => {}); break;
    case 'find': {
      /* 浏览器自带的查找: 选中下一处并滚过去; 顺便数一下一共几处 */
      const text = a.text.trim();
      if (!text) { lastFound = undefined; break; }
      lastFound = await page.evaluate(({ t, back }) => {
        const g = globalThis as any;
        g.find?.(t, false, back, true);
        const body = String(g.document?.body?.innerText ?? '').toLowerCase();
        const needle = t.toLowerCase();
        let n = 0, i = 0;
        while ((i = body.indexOf(needle, i)) >= 0) { n++; i += needle.length; }
        return n;
      }, { t: text, back: !!a.backwards }).catch(() => 0);
      break;
    }
    case 'zoom': {
      const f = Math.min(3, Math.max(0.25, Math.round(a.factor * 100) / 100));
      zoomOf.set(page, f);
      await page.evaluate((z) => { (globalThis as any).document.documentElement.style.zoom = String(z); }, f).catch(() => {});
      break;
    }
    case 'clearData':
      /* 清的是 Agent 这个浏览器的 Cookie 和本站存储 (登录会掉) —— 界面上要点两次才会到这里 */
      await page.context().clearCookies().catch(() => {});
      await page.evaluate(() => { const g = globalThis as any; try { g.localStorage?.clear(); g.sessionStorage?.clear(); } catch { /* 跨源页没权限 */ } }).catch(() => {});
      await page.reload({ timeout: 20_000 }).catch(() => {});
      break;
  }
  if (a.type !== 'find') lastFound = undefined;
}

function faviconOf(url: string): string | undefined {
  try {
    const u = new URL(url);
    if (!/^https?:$/.test(u.protocol)) return undefined;
    return `${u.origin}/favicon.ico`;
  } catch { return undefined; }
}
