// Run: node scripts/e2e/desktop/test-workspace-layout-preference.mjs
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

const repo = fileURLToPath(new URL('../../../', import.meta.url));
const { outputFiles } = await build({
  stdin: { resolveDir: repo, loader: 'jsx', contents: `
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { useWorkspaceLayoutPreference } from './apps/desktop/src/ui/renderer/state/workspaceLayoutPreference';
    function Shell() {
      const [layout] = useWorkspaceLayoutPreference();
      return <output id="layout">{layout}</output>;
    }
    function Appearance() {
      const [layout, select] = useWorkspaceLayoutPreference();
      return ['edge', 'cards'].map(option => <button key={option} aria-pressed={option === layout}
        onClick={() => select(option)}>{option}</button>);
    }
    createRoot(document.getElementById('app')).render(<><Shell /><Appearance /></>);
  ` },
  bundle: true, write: false, define: { 'process.env.NODE_ENV': '"production"' },
});
const browser = await chromium.launch(process.env.NEOX_TEST_CHROME
  ? { executablePath: process.env.NEOX_TEST_CHROME } : { channel: 'chrome' });
try {
  const context = await browser.newContext();
  await context.route('https://neox-layout.test/**', route => route.fulfill({
    contentType: 'text/html',
    body: '<!doctype html><div id="app"></div><script src="/app.js"></script>',
    ...(route.request().url().endsWith('/app.js')
      ? { contentType: 'application/javascript', body: outputFiles[0].text }
      : {}),
  }));
  const [first, second] = await Promise.all([context.newPage(), context.newPage()]);
  await Promise.all([first.goto('https://neox-layout.test/'), second.goto('https://neox-layout.test/')]);
  const check = async (page, value) => {
    await page.waitForFunction(value => document.getElementById('layout')?.textContent === value, value);
    assert.equal(await page.getByRole('button', { name: value, exact: true }).getAttribute('aria-pressed'), 'true');
  };
  await check(first, 'edge');
  await check(second, 'edge');
  await first.getByRole('button', { name: 'cards' }).click();
  await check(first, 'cards');
  await check(second, 'cards');
  await first.reload();
  await check(first, 'cards');
  await second.evaluate(() => localStorage.setItem('neox.workspaceLayout', 'unknown-value'));
  await check(first, 'edge');

  const deniedContext = await browser.newContext();
  await deniedContext.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', { get() { throw new Error('Storage denied'); } });
  });
  const denied = await deniedContext.newPage();
  await denied.goto('about:blank');
  await denied.setContent('<div id="app"></div>');
  await denied.addScriptTag({ content: outputFiles[0].text });
  await check(denied, 'edge');
  await denied.getByRole('button', { name: 'cards' }).click();
  await check(denied, 'cards');
  console.log('Workspace layout: default, same-window update, cross-window update, reload, corrupt value and denied storage passed');
} finally {
  await browser.close();
}
