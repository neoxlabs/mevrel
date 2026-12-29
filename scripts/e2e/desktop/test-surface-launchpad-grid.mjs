// Layout-only: render the launchpad's category, icon and label DOM with its real
// styles in Chromium. Resize only the panel, as when dragging the Surface divider.
// Run: node scripts/e2e/desktop/test-surface-launchpad-grid.mjs
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const dir = new URL('../../../apps/desktop/src/ui/renderer/modules/surface/', import.meta.url);
const sheets = await Promise.all(['surface.css', 'surface-v3.css', 'surface-launchpad.css']
  .map(name => readFile(new URL(name, dir), 'utf8')));
const browser = await chromium.launch({ headless: true, ...(process.env.NEOX_TEST_CHROME
  ? { executablePath: process.env.NEOX_TEST_CHROME } : { channel: 'chrome' }) });
try {
  const ctx = await browser.newContext({ offline: true, viewport: { width: 1400, height: 820 } });
  const page = await ctx.newPage();
  await page.setContent('<style>*{box-sizing:border-box} body{font:13px "Segoe UI",Arial,sans-serif}</style>' +
    '<main id="panel" class="sfc-home"><div class="sfc-landing is-launch is-lp"><div class="sfc-lp">' +
    '<section class="sfc-lp__group"><h3 class="sfc-lp__cat">Agent</h3><div class="sfc-lp__grid" role="list">' +
    ['Agent Hub', 'Image Tools', 'Local Models', '文件', '插件市场', 'A longer third-party plugin title'].map(label =>
      '<button class="sfc-lp__card" role="listitem" ' + (label === 'Agent Hub' ? 'title="Agent Hub · tools" aria-label="Agent Hub"' : '') +
      '><span class="sfc-lp__glyph" aria-hidden="true"><svg width="22" height="22"></svg></span>' +
      '<span class="sfc-lp__name' + (label === 'Agent Hub' ? ' sfc-lp__name--hub' : '') + '">' + label +
      '</span><svg class="sfc-lp__go" width="12" height="12"></svg></button>').join('') +
    '</div></section></div></div></main>');
  for (const content of sheets) await page.addStyleTag({ content });
  for (const [panelWidth, columns, expected] of [[481, 3, 'Agent'], [375, 2, 'Agent Hub'], [292, 2, 'Agent'], [620, 3, 'Agent Hub'], [760, 4, 'Agent Hub']]) {
    const metrics = await page.evaluate(width => {
      const panel = document.getElementById('panel'), grid = panel.querySelector('.sfc-lp__grid');
      panel.style.width = width + 'px';
      const cards = [...grid.querySelectorAll('.sfc-lp__card')];
      return {
        columns: getComputedStyle(grid).gridTemplateColumns.split(' ').length,
        fitsPanel: panel.scrollWidth <= width && grid.scrollWidth <= grid.clientWidth,
        labels: cards.map(card => {
          const name = card.querySelector('.sfc-lp__name'), range = document.createRange();
          range.selectNodeContents(name);
          const box = name.getBoundingClientRect(), rects = [...range.getClientRects()];
          const shown = [...name.textContent.matchAll(/\S+/g)].filter(word => {
            range.setStart(name.firstChild, word.index);
            range.setEnd(name.firstChild, word.index + word[0].length);
            const r = range.getBoundingClientRect();
            return r.left >= box.left - 1 && r.right <= box.right + 1 && r.top >= box.top - 1 && r.bottom <= box.bottom + 1;
          }).map(word => word[0]).join(' ');
          return { shown, lines: rects.length, height: card.offsetHeight, width: card.offsetWidth };
        }),
      };
    }, panelWidth);
    assert.equal(metrics.labels[0].shown, expected, `Hub label at ${panelWidth}px`);
    assert.equal(metrics.labels[0].height, 52, 'original tile height');
    if (panelWidth === 481) {
      assert.ok(Math.abs(metrics.labels[0].width - 120) <= 1, 'original 120px tile width');
      for (const [i, title] of [[1, 'Image Tools'], [2, 'Local Models']]) {
        assert.equal(metrics.labels[i].lines, 2, 'other tiles keep their original wrapping');
        assert.equal(metrics.labels[i].shown, title);
      }
    }
    assert.equal(metrics.columns, columns, `columns at panel width ${panelWidth}`);
    assert.equal(metrics.fitsPanel, true, `grid overflows ${panelWidth}px Surface`);
    if (panelWidth === 375) assert.equal(metrics.labels.at(-1).lines, 2, 'long names may still wrap');
  }
  const hub = page.getByRole('listitem', { name: 'Agent Hub' });
  assert.equal(await hub.count(), 1, 'full accessible name');
  assert.match(await hub.getAttribute('title'), /Agent Hub/, 'full tooltip');
  console.log('PASS: original 120×52 tile / 3-column layout at 481px; Agent fallback only when needed; other labels still wrap.');
} finally { await browser.close(); }
