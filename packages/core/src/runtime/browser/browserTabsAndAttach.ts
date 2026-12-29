/**
 * Browser Multi-Tab Manager & Local Chrome Auto-Discovery (Browser Use v4)
 *
 * 1. browserManageTabs: 在 browser_run 内提供多标签页编排 (list / new / switch / close),
 *    无需新增顶层工具, 不打穿 Prompt Cache。
 * 2. probeLocalDebuggableChrome: 自动探测本机已开启远程调试端口的日常 Chrome/Edge/Arc
 *    (排除 Electron/Mevrel 自身调试口), 供一键热接管用户已登录浏览器、零冷启动。
 */

import { getBrowserManager } from './browserManager.js';
import { checkBrowserUsePolicy } from './browserPolicy.js';
import type { Page } from 'playwright-core';

export interface BrowserTabInfo {
  index: number;
  url: string;
  title: string;
  active: boolean;
}

export interface BrowserTabsStepArgs {
  op?: 'list' | 'new' | 'switch' | 'close';
  url?: string;
  index?: number;
  match?: string;
  surfaceId?: string;
}

export interface BrowserTabsResult {
  ok: boolean;
  op: string;
  tabs?: BrowserTabInfo[];
  activeIndex?: number;
  message?: string;
  error?: string;
}

async function listTabInfos(pages: Page[], activePage?: Page): Promise<BrowserTabInfo[]> {
  return Promise.all(
    pages.map(async (p, index) => ({
      index,
      url: p.url(),
      title: await p.title().catch(() => ''),
      active: activePage ? p === activePage : index === pages.length - 1,
    })),
  );
}

/**
 * 在当前 BrowserManager 拥有的浏览器里管理多标签页。
 */
export async function browserManageTabs(args: BrowserTabsStepArgs = {}): Promise<BrowserTabsResult> {
  const op = args.op ?? 'list';
  const surfaceId = args.surfaceId || 'default';
  const mgr = getBrowserManager();
  try {
    await mgr.connect();
    const pages = mgr.ownedPages();

    if (op === 'list') {
      const tabs = await listTabInfos(pages);
      return { ok: true, op, tabs, activeIndex: tabs.length > 0 ? tabs.length - 1 : undefined };
    }

    if (op === 'new') {
      const targetUrl = typeof args.url === 'string' && args.url.trim()
        ? (/^[a-z][a-z0-9+.-]*:/i.test(args.url.trim()) ? args.url.trim() : `https://${args.url.trim()}`)
        : undefined;
      if (targetUrl) {
        const denial = checkBrowserUsePolicy(targetUrl);
        if (denial) return { ok: false, op, error: `${denial.code}: ${denial.message}` };
      }
      const created = await mgr.newOwnedPage(targetUrl, surfaceId);
      if (!created) return { ok: false, op, error: '当前浏览器后端不支持新建标签页' };
      mgr.bindSurfacePage(surfaceId, created);
      await created.bringToFront().catch(() => {});
      const updated = mgr.ownedPages();
      const tabs = await listTabInfos(updated, created);
      const activeIndex = updated.indexOf(created);
      return {
        ok: true,
        op,
        tabs,
        activeIndex: activeIndex >= 0 ? activeIndex : undefined,
        message: `Opened tab #${activeIndex >= 0 ? activeIndex : tabs.length - 1}${targetUrl ? ` → ${targetUrl}` : ''}`,
      };
    }

    if (op === 'switch' || op === 'close') {
      if (pages.length === 0) return { ok: false, op, error: '没有打开的标签页' };
      let targetIdx = -1;
      if (typeof args.index === 'number' && Number.isInteger(args.index) && args.index >= 0 && args.index < pages.length) {
        targetIdx = args.index;
      } else if (typeof args.match === 'string' && args.match.trim()) {
        const needle = args.match.trim().toLowerCase();
        for (let i = 0; i < pages.length; i++) {
          const p = pages[i]!;
          const title = (await p.title().catch(() => '')).toLowerCase();
          if (p.url().toLowerCase().includes(needle) || title.includes(needle)) {
            targetIdx = i;
            break;
          }
        }
      }
      if (targetIdx < 0) {
        return { ok: false, op, error: `未找到目标标签页 (共 ${pages.length} 个; 可传 index 或 match)` };
      }
      const target = pages[targetIdx]!;
      if (op === 'switch') {
        /* BU-036: 切换标签后立即重绑 BrowserManager.pages[surfaceId]，后续 click/type/eval 才能打到新标签 */
        mgr.bindSurfacePage(surfaceId, target);
        await target.bringToFront().catch(() => {});
        const tabs = await listTabInfos(pages, target);
        return { ok: true, op, tabs, activeIndex: targetIdx, message: `Switched to tab #${targetIdx} (${target.url()})` };
      }
      if (pages.length <= 1) {
        return { ok: false, op, error: '只剩最后一个标签页, 不允许关闭' };
      }
      await target.close().catch(() => {});
      const remaining = mgr.ownedPages();
      const fallback = remaining[remaining.length - 1];
      if (fallback) mgr.bindSurfacePage(surfaceId, fallback);
      const tabs = await listTabInfos(remaining, fallback);
      return { ok: true, op, tabs, activeIndex: tabs.length > 0 ? tabs.length - 1 : undefined, message: `Closed tab #${targetIdx}` };
    }

    return { ok: false, op, error: `未知 tabs 操作 "${op}" (支持 list / new / switch / close)` };
  } catch (err: any) {
    return { ok: false, op, error: err?.message || String(err) };
  }
}

export interface LocalDebuggableBrowser {
  port: number;
  endpointUrl: string;
  browser: string;
  userAgent: string;
  webSocketDebuggerUrl?: string;
}

/**
 * 探测本机已开启 CDP 调试端口的真实浏览器 (Chrome / Edge / Brave / Arc)。
 * 严格跳过 Electron (Mevrel 自身) 调试口, 防止误连自己。
 */
export async function probeLocalDebuggableChrome(
  ports: number[] = [9222, 9229, 9333],
  timeoutMs = 500,
): Promise<LocalDebuggableBrowser[]> {
  const results = await Promise.all(
    ports.map(async (port): Promise<LocalDebuggableBrowser | null> => {
      const endpointUrl = `http://127.0.0.1:${port}`;
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeoutMs);
      try {
        const res = await fetch(`${endpointUrl}/json/version`, { signal: ctrl.signal });
        if (!res.ok) return null;
        const data = (await res.json()) as {
          Browser?: string;
          'User-Agent'?: string;
          webSocketDebuggerUrl?: string;
        };
        const ua = String(data?.['User-Agent'] ?? '');
        const browser = String(data?.Browser ?? '');
        if (/Electron/i.test(ua) || /Electron/i.test(browser)) return null;
        if (!browser && !ua) return null;
        return {
          port,
          endpointUrl,
          browser: browser || 'Chromium',
          userAgent: ua,
          webSocketDebuggerUrl: data.webSocketDebuggerUrl,
        };
      } catch {
        return null;
      } finally {
        clearTimeout(timer);
      }
    }),
  );
  return results.filter((r): r is LocalDebuggableBrowser => r !== null);
}
