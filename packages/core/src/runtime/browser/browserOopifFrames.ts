/**
 * browserOopifFrames — Cross-Origin (OOPIF) iframe Snapshot & Ref Collector (Wave 8 · BU-039)
 *
 * Same-origin iframes are pierced inside the main document's fused snapshot script.
 * Cross-origin OOPIF iframes throw SecurityError on `iframe.contentDocument`, so we use
 * Playwright's CDP-backed `page.frames()` directly to evaluate inside each live cross-origin
 * frame with zero CORS restrictions and assign monotonic `data-neox-ref` attributes.
 */

import type { Page } from 'playwright-core';

export interface OopifCollectionResult {
  items: string[];
  nextRefSeq: number;
  oopifCount: number;
}

function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return '';
  }
}

function hostLabelOf(url: string): string {
  try {
    const u = new URL(url);
    return u.port ? `${u.hostname}:${u.port}` : u.hostname;
  } catch {
    return 'iframe';
  }
}

function buildOopifCollectExpr(startSeq: number, cap: number, tag: string): string {
  return `(() => {
    const SYM = Symbol.for('mevrel.internal.refseq');
    if (!window[SYM]) {
      Object.defineProperty(window, SYM, { value: { n: ${startSeq} }, enumerable: false, configurable: false });
    }
    const st = window[SYM];
    if (st.n < ${startSeq}) st.n = ${startSeq};

    const SEL = [
      'button', 'a[href]', 'input:not([type=hidden])', 'select', 'textarea',
      '[role=button]', '[role=link]', '[role=menuitem]', '[role=tab]',
      '[role=checkbox]', '[role=radio]', '[contenteditable="true"]',
    ].join(',');

    const clean = (s, n) => String(s || '').replace(/\\s+/g, ' ').trim().slice(0, n);
    const out = [];
    const nodes = Array.from(document.querySelectorAll(SEL));
    for (let i = 0; i < nodes.length && out.length < ${cap}; i++) {
      const el = nodes[i];
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) continue;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') continue;

      let ref = el.getAttribute('data-neox-ref');
      if (!ref || !/^\\d+$/.test(ref)) {
        ref = String(++st.n);
        try { el.setAttribute('data-neox-ref', ref); } catch {}
      }
      const tagName = (el.tagName || 'el').toLowerCase();
      const lbl = clean(
        el.getAttribute('aria-label') || el.innerText || el.value || el.placeholder || '',
        36,
      );
      out.push(ref + ': ' + tagName + (lbl ? ' "' + lbl.replace(/"/g, "'") + '"' : '') + ' {oopif:' + ${JSON.stringify(tag)} + '}');
    }
    return { items: out, nextSeq: st.n };
  })()`;
}

export async function collectCrossOriginFrameSnapshot(
  page: Page,
  startRefSeq: number,
  maxPerFrame = 30,
): Promise<OopifCollectionResult> {
  const mainFrame = page.mainFrame();
  const mainOrigin = originOf(page.url());
  const allFrames = page.frames();

  let seq = startRefSeq;
  let oopifCount = 0;
  const items: string[] = [];

  for (const frame of allFrames) {
    if (frame === mainFrame || frame.isDetached()) continue;
    const fUrl = frame.url();
    if (!fUrl || fUrl === 'about:blank' || fUrl.startsWith('javascript:')) continue;
    const fOrigin = originOf(fUrl);
    if (fOrigin && mainOrigin && fOrigin === mainOrigin) continue;

    oopifCount += 1;
    const hostTag = hostLabelOf(fUrl);
    try {
      const res = await frame.evaluate(buildOopifCollectExpr(seq, maxPerFrame, hostTag)) as {
        items?: string[];
        nextSeq?: number;
      } | null;
      if (res && Array.isArray(res.items)) {
        items.push(...res.items);
        if (typeof res.nextSeq === 'number' && res.nextSeq > seq) {
          seq = res.nextSeq;
        }
      }
    } catch {
      // Frame navigated or detached mid-capture — skip safely
    }
  }

  return { items, nextRefSeq: seq, oopifCount };
}
