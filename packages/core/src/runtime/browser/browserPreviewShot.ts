/**
 * browserPreviewShot — Persist a zero-token final viewport preview for browser_run cards.
 *
 * The LLM never receives this file path or bytes (it only goes into ToolResult.metadata.browser.screenshot).
 * Files live in `~/.neox/run/shots/` via shotStore so `neox-asset://` serves them safely with bounded retention.
 */
import { writeFileSync } from 'node:fs';
import { nextShotPath } from '../computer/shotStore.js';
import { getBrowserManager } from './browserManager.js';
import { getHostedChrome } from './hostedChrome.js';
import { getLatestCastFrameBuffer } from './agentBrowserView.js';

export type BrowserBrandName = 'chrome' | 'chromium' | 'brave' | 'edge';

const PREVIEW_TIMEOUT_MS = 550;
const PREVIEW_QUALITY = 72;

export function hasImageMagic(buf: Buffer): 'jpg' | 'png' | 'webp' | 'gif' | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (
    buf.length >= 8
    && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47
    && buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a
  ) return 'png';
  if (
    buf.length >= 12
    && buf.subarray(0, 4).toString('ascii') === 'RIFF'
    && buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) return 'webp';
  if (buf.length >= 6) {
    const hdr = buf.subarray(0, 6).toString('ascii');
    if (hdr === 'GIF87a' || hdr === 'GIF89a') return 'gif';
  }
  return null;
}

function writeShotBuffer(buf: Buffer, ext: 'jpg' | 'png' | 'webp' | 'gif'): string {
  const base = nextShotPath();
  const target = ext === 'jpg' ? base : base.replace(/\.jpg$/i, `.${ext}`);
  writeFileSync(target, buf);
  return target;
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(undefined);
    }, ms);
    timer.unref?.();
    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(undefined);
      },
    );
  });
}

async function captureActivePageJpeg(): Promise<Buffer | undefined> {
  /* BU-006: 有活跃 Screencast 帧直接零开销复用，0ms 成本跳过新建 CDP Session */
  const cached = getLatestCastFrameBuffer();
  if (cached && hasImageMagic(cached)) return cached;

  const pages = getBrowserManager().ownedPages();
  const openPages = pages.filter((p) => {
    try { return !p.isClosed(); } catch { return false; }
  });
  const page = openPages.filter((p) => p.url() !== 'about:blank').at(-1);
  if (!page) return undefined;

  let cdp: import('playwright-core').CDPSession | undefined;
  try {
    cdp = await page.context().newCDPSession(page);
    const res = await cdp.send('Page.captureScreenshot', {
      format: 'jpeg',
      quality: PREVIEW_QUALITY,
      optimizeForSpeed: true,
    }) as { data?: string };
    if (res?.data) {
      const buf = Buffer.from(res.data, 'base64');
      if (hasImageMagic(buf)) return buf;
    }
  } catch {
    /* fall back to Playwright screenshot below */
  } finally {
    if (cdp) await cdp.detach().catch(() => {});
  }

  try {
    const raw = await page.screenshot({ type: 'jpeg', quality: PREVIEW_QUALITY, timeout: 1400 });
    const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
    return hasImageMagic(buf) ? buf : undefined;
  } catch {
    return undefined;
  }
}

export async function persistBrowserPreviewShot(
  existingImages?: Array<{ base64: string; mediaType?: string }>,
): Promise<string | undefined> {
  try {
    if (existingImages && existingImages.length > 0) {
      const last = existingImages[existingImages.length - 1];
      if (!last?.base64) return undefined;
      const buf = Buffer.from(last.base64, 'base64');
      const ext = hasImageMagic(buf);
      if (!ext) return undefined;
      return writeShotBuffer(buf, ext);
    }

    const buf = await withTimeout(captureActivePageJpeg(), PREVIEW_TIMEOUT_MS);
    if (!buf) return undefined;
    const ext = hasImageMagic(buf);
    if (!ext) return undefined;
    return writeShotBuffer(buf, ext);
  } catch {
    return undefined;
  }
}

export function currentBrowserBrand(): BrowserBrandName {
  try {
    const raw = String(getHostedChrome().status().browser ?? '').toLowerCase();
    if (raw === 'chromium' || raw === 'brave' || raw === 'edge' || raw === 'chrome') return raw;
  } catch {
    /* default below */
  }
  return 'chrome';
}
