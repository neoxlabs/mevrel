// Standalone Chromium layout regression; no account, Electron, or API keys.
// Run: node scripts/e2e/desktop/test-timeline-reading-scale.mjs
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

const renderer = fileURLToPath(new URL('../../../apps/desktop/src/ui/renderer/', import.meta.url));
// Include the two sheets NeoxShell imports directly as well as the entry stylesheet.
const { outputFiles } = await build({
  stdin: { resolveDir: renderer, loader: 'css', contents:
    '@import "./modules/shell/clay-studio.css"; @import "./modules/shell/type-system.css"; @import "./App.css";' },
  bundle: true, write: false,
  plugins: [{ name: 'offline-assets', setup(b) {
    b.onResolve({ filter: /.*/ }, args => args.kind === 'url-token' ? { path: args.path, external: true } : undefined);
  } }],
});
const paragraph = (id) => `<div class="atl-msg is-assistant"><div class="atl-msg__body">
  <div class="atl-msg__text atl-text-renderer"><div class="markdown-content atl-msg__md">
  <div id="${id}" class="md-paragraph">正文会随阅读设置调整字号与行距。</div>
  </div></div></div></div>`;
const fixture = `<div class="neox-shell"><div class="atl-shell"><div class="agent-timeline agent-timeline--code">
  <div class="atl-feed">
    <div class="atl-msg__text atl-msg__text--user"><span id="user" class="atl-msg__plain">用户的消息</span></div>
    <div class="atl-turnfold__body">${paragraph('process')}</div>
    <div class="nx-tool"><button class="nx-trow" id="row"><span id="tool" class="nx-trow__v">读取文件</span></button></div>
    ${paragraph('answer')}
    <div class="markdown-content atl-msg__md"><table><tbody><tr><td id="cell">一行表格</td></tr></tbody></table></div>
  </div></div></div></div>`;
const browser = await chromium.launch({ headless: true, ...(process.env.NEOX_TEST_CHROME
  ? { executablePath: process.env.NEOX_TEST_CHROME } : { channel: 'chrome' }) });
try {
  const context = await browser.newContext({ viewport: { width: 540, height: 780 }, offline: true });
  const page = await context.newPage();
  await page.setContent(fixture);
  await page.addStyleTag({ content: outputFiles[0].text });
  const measure = async (font, spacing) => page.evaluate(([font, spacing]) => {
    const timeline = document.querySelector('.agent-timeline');
    timeline.style.setProperty('--nx-fs-scale', font);
    timeline.style.setProperty('--nx-lh-scale', spacing);
    const result = {};
    for (const id of ['user', 'process', 'answer', 'tool', 'cell']) {
      const cs = getComputedStyle(document.getElementById(id));
      result[id] = [parseFloat(cs.fontSize), parseFloat(cs.lineHeight)];
    }
    result.rowHeight = document.getElementById('row').getBoundingClientRect().height;
    return result;
  }, [font, spacing]);
  const near = (a, b, label) => assert.ok(Math.abs(a - b) < 0.05, `${label}: got ${a}; expected ${b}`);
  for (const platform of ['win32', 'darwin']) {
    for (const skin of ['', 'obsidian']) {
      await page.evaluate(([platform, skin]) => Object.assign(document.documentElement.dataset,
        { platform, theme: skin ? 'dark' : 'light', themePack: 'liulibasic', themeSkin: skin }), [platform, skin]);
      const baseline = await measure(1, 1);
      near(baseline.user[0], 13, 'baseline user size');
      near(baseline.answer[0], 13.5, 'baseline answer size');
      near(baseline.rowHeight, 26, 'baseline tool row');
      for (const [font, spacing] of [[1.5, 1], [1, 0.85], [1, 1.35], [1.5, 1.35]]) {
        const actual = await measure(font, spacing);
        for (const id of ['user', 'process', 'answer', 'tool', 'cell']) {
          const label = `${platform}/${skin}/${id} @ ${font},${spacing}`;
          near(actual[id][0], baseline[id][0] * font, label + ' size');
          near(actual[id][1], baseline[id][1] * font * spacing, label + ' leading');
        }
        assert.ok(actual.rowHeight + 0.05 >= baseline.rowHeight * font * spacing, 'enlarged tool text needs row space');
      }
    }
  }
  console.log('PASS: independent font/spacing controls on messages, tools and table cells; 100% baseline and enlarged row heights.');
} finally { await browser.close(); }
