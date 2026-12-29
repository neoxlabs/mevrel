/**
 * browserFastHelpers — Browser Use v5 极速定位、跨 iframe 查找、零等待导航回执与富文本输入辅助模块
 *
 * 从 browserTools.ts 拆出，保持大文件体积在基线内且结构清晰。
 */

import type { Locator, Page } from 'playwright-core';
import { getCapture, type DialogAnswer, type DialogLog } from './browserCapture.js';

export interface FastLocatorOpts {
  selector?: string;
  role?: string;
  name?: string | RegExp;
  text?: string;
  ref?: number | string;
  dialog?: DialogAnswer;
}

export interface FastActionReceipt {
  url?: string;
  title?: string;
  navigated?: boolean;
  dialog?: DialogLog;
  download?: { filename: string; url: string; path?: string };
  openedTab?: { url: string; title?: string };
}

export interface FastActionStart {
  url: string;
  ts: number;
  surfaceId: string;
  navTriggered: boolean;
  detachNav: () => void;
}

/** BU-038 / BU-039: 跨主文档及所有同源/跨源 OOPIF iframe 解析定位器 (ref / selector / text / role) */
export async function resolveLocatorAcrossFrames(
  page: Page,
  opts: FastLocatorOpts,
  refAttr: string,
  baseResolve: (p: Page, o: FastLocatorOpts) => Locator | null,
): Promise<Locator | null> {
  const mainLoc = baseResolve(page, opts);
  if (!mainLoc) return null;
  const mainCount = await mainLoc.count().catch(() => 0);
  if (mainCount > 0) return mainLoc;

  const mainFrame = page.mainFrame();
  const hasRef = opts.ref !== undefined && String(opts.ref).trim() !== '';
  const refSelector = hasRef ? `[${refAttr}="${String(opts.ref).replace(/"/g, '')}"]` : '';

  for (const frame of page.frames()) {
    if (frame === mainFrame || frame.isDetached()) continue;
    let floc: Locator | null = null;
    if (hasRef) {
      floc = frame.locator(refSelector);
    } else if (opts.selector) {
      floc = frame.locator(opts.selector);
    } else if (opts.role) {
      floc = frame.getByRole(opts.role as any, opts.name ? { name: opts.name } : undefined);
    } else if (opts.text) {
      floc = frame.getByText(opts.text);
    }
    if (!floc) continue;
    const n = await floc.count().catch(() => 0);
    if (n > 0) return floc;
  }
  return mainLoc;
}

/** BU-002: 动作前记录起点与轻量 framenavigated 标志，替代 150ms 固定睡眠 */
export function startFastAction(page: Page, args: { surfaceId: string; dialog?: DialogAnswer }): FastActionStart {
  const cap = getCapture(args.surfaceId);
  if (cap) cap.pendingDialogAnswer = args.dialog && typeof args.dialog.accept === 'boolean' ? args.dialog : null;
  const start: FastActionStart = {
    url: page.url(),
    ts: Date.now(),
    surfaceId: args.surfaceId,
    navTriggered: false,
    detachNav: () => {},
  };
  const onNav = (frame: unknown) => {
    if (frame === page.mainFrame()) start.navTriggered = true;
  };
  try {
    page.on('framenavigated', onNav);
    start.detachNav = () => { try { page.off('framenavigated', onNav); } catch { /* noop */ } };
  } catch { /* noop */ }
  return start;
}

/** BU-002 + BU-044 + BU-046: 极速回执 (20ms 微窗导航探测 + 被动下载 + 弹出新页) */
export async function finishFastActionReceipt(
  page: Page,
  before: FastActionStart,
  settle: boolean,
): Promise<FastActionReceipt> {
  try {
    const beforeUrl = before.url;
    if (settle && !before.navTriggered && page.url() === beforeUrl) {
      await page.waitForURL((u: URL) => u.toString() !== beforeUrl, { timeout: 20 }).catch(() => {});
    }
    const navigated = before.navTriggered || page.url() !== beforeUrl;
    if (navigated) {
      await page.waitForLoadState('domcontentloaded', { timeout: 3000 }).catch(() => {});
    }
    const cap = getCapture(before.surfaceId);
    const dialogs = cap ? cap.dialogsSince(before.ts) : [];
    const downloads = cap ? cap.downloadsSince(before.ts) : [];
    const popups = cap ? cap.popupsSince(before.ts) : [];
    if (cap) cap.pendingDialogAnswer = null;
    const dialog = dialogs[dialogs.length - 1];
    const dl = downloads[downloads.length - 1];
    const pop = popups[popups.length - 1];
    return {
      url: page.url(),
      title: await page.title().catch(() => ''),
      ...(navigated ? { navigated: true } : {}),
      ...(dialog ? { dialog } : {}),
      ...(dl ? { download: { filename: dl.filename, url: dl.url, ...(dl.path ? { path: dl.path } : {}) } } : {}),
      ...(pop ? { openedTab: { url: pop.url, ...(pop.title ? { title: pop.title } : {}) } } : {}),
    };
  } catch {
    return {};
  } finally {
    before.detachNav();
  }
}

/** BU-060: 富文本/ContentEditable 编辑器可靠输入（兼容 ProseMirror / TipTap / Slate / Quill / Monaco） */
export async function typeIntoTargetSmart(
  page: Page,
  target: Locator,
  text: string,
  opts: { clear?: boolean; delay?: number; timeout?: number },
): Promise<void> {
  const timeout = opts.timeout ?? 5000;
  const isRich = await target.evaluate((el: any) => Boolean(
    el?.isContentEditable || (el?.getAttribute?.('role') === 'textbox' && el?.tagName !== 'INPUT' && el?.tagName !== 'TEXTAREA'),
  )).catch(() => false);
  if (isRich) {
    await target.click({ timeout }).catch(() => target.focus({ timeout: 2000 }));
    if (opts.clear !== false) {
      const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
      await page.keyboard.press(`${mod}+A`).catch(() => {});
      await page.keyboard.press('Backspace').catch(() => {});
    }
    await page.keyboard.insertText(text);
    return;
  }
  if (opts.clear !== false) {
    await target.fill(text, { timeout }).catch(async () => {
      await target.click({ timeout: 3000 });
      await page.keyboard.insertText(text);
    });
  } else {
    await target.type(text, { delay: opts.delay, timeout });
  }
}
