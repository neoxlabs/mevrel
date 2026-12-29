// Offline rendering of the real search portal. Requires installed Chrome (or CHROME_PATH).
// node scripts/ui-session-search-regression.mjs  — no app startup, account, or requests.
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { fileURLToPath } from 'node:url';

const cwd = fileURLToPath(new URL('..', import.meta.url));
const src = `
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import Palette from './apps/desktop/src/ui/renderer/modules/session-search/SessionSearchPalette';
window.opened = [];
window.requests = {};
window.neox = {searchSessions: ({query}) => new Promise(resolve => { window.requests[query] = resolve; })};
window.answer = (query, id) => window.requests[query]({ok: true, hits: [{sessionId:id, sessionName:id, sessionUpdatedAt:1, messageId:'m', messageRole:'user', messageTimestamp:1, snippet:query, matchStart:0, matchEnd:query.length}]});
const commands = [{ id:'act:new', title:'New chat', group:'action', run: () => window.opened.push('new') }];
function App() {
  const [open,set] = useState(false);
  return <><button id="opener" onClick={()=>set(true)}>Open</button>
    {open && <Palette open sessions={[]} commands={commands} onClose={()=>set(false)} onSelect={id=>window.opened.push(id)} />}</>;
}
createRoot(document.getElementById('app')).render(<App />);
`;
const bundle = await build({
  absWorkingDir: cwd, stdin: { contents: src, resolveDir: cwd, loader: 'tsx' },
  bundle: true, write: false, minify: true, loader: { '.css': 'empty' },
  define: { 'process.env.NODE_ENV': '"production"' },
});
const browser = await chromium.launch({
  ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' }),
  headless: true, args: ['--disable-background-networking'],
});
try {
  const context = await browser.newContext({ offline: true });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  await page.setContent('<div id="app"></div>');
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const open = page.locator('#opener'), input = page.getByRole('textbox');
  await open.click();
  await page.waitForFunction(() => document.activeElement?.tagName === 'INPUT');
  await input.fill('alpha');
  await page.waitForFunction(() => window.requests.alpha);
  await page.evaluate(() => window.answer('alpha','old'));
  await page.locator('.neox-sessionsearch__row').waitFor();
  await input.fill('beta');
  await input.press('ArrowDown');
  await input.press('Enter');
  assert.equal(await page.getByRole('dialog').count(), 1);
  assert.equal(await page.locator('.neox-sessionsearch__row').count(), 0);
  assert.deepEqual(await page.evaluate(() => window.opened), []);
  await page.waitForFunction(() => window.requests.beta);
  await page.evaluate(() => window.answer('beta','current'));
  await page.locator('.neox-sessionsearch__row').waitFor();
  await input.press('Enter');
  await page.getByRole('dialog').waitFor({ state: 'detached' });
  assert.deepEqual(await page.evaluate(() => window.opened), ['current']);
  assert.equal(await open.evaluate(el => el === document.activeElement), true);
  await open.click();
  await input.press('Shift+Tab');
  const lastTab = page.getByRole('tab').last();
  assert.equal(await lastTab.evaluate(el => el === document.activeElement), true);
  await page.keyboard.press('Enter');
  assert.equal(await lastTab.getAttribute('aria-selected'), 'true');
  assert.deepEqual(await page.evaluate(() => window.opened), ['current']);
  await input.press('Escape');
  await page.getByRole('dialog').waitFor({ state: 'detached' });
  assert.equal(await open.evaluate(el => el === document.activeElement), true);
  assert.deepEqual(errors, []);
  console.log('PASS: stale Enter/click suppression, empty Down then Enter, new result, category Enter, focus trap and Esc restore.');
} finally { await browser.close(); }
