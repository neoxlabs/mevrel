#!/usr/bin/env node
/**
 * Agent Hub 各页在几种窗口宽度下的截图 (11-27 晚自适应走查用)。
 *   env -u HTTP_PROXY -u HTTPS_PROXY node scripts/hub-shots.mjs [输出目录] [--port 41799] [--only agents,usage,acc:codex,acc:workbuddy]
 * 截的是右侧面板 (.nx-hub-wrap), 不碰数据。
 */
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
const { chromium } = createRequire(new URL('../packages/core/package.json', import.meta.url))('playwright-core');
const args = process.argv.slice(2);
const flag = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const out = args[0] && !args[0].startsWith('--') ? args[0] : '/tmp/hub-shots';
const port = Number(flag('--port', 41799));
const only = flag('--only', 'agents,usage,acc:codex,acc:workbuddy').split(',');
const widths = flag('--widths', '1100,1500,860').split(',').map(Number);
fs.mkdirSync(out, { recursive: true });

const app = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
let p;
for (const c of app.contexts()) for (const q of c.pages()) if (q.url().includes(':5180') && !/overlay|pet|float/.test(q.url())) p = q;
if (!p) { console.error('没找到主窗口'); process.exit(1); }
/* Electron 没有 Browser.setWindowBounds; window.resizeTo 会改真窗口 (同 app-ui.mjs) */
const size = async (w) => { await p.evaluate((x) => window.resizeTo(x, 900), w); await p.waitForTimeout(600); };
await p.evaluate(() => window.dispatchEvent(new CustomEvent('neox:open-surface', { detail: { kind: 'hub', title: 'Agent Hub', source: { type: 'inline', content: '', mime: 'text/plain' }, byUser: true } })));
/* 先撑到够宽: 上一次停在窄窗口时右侧面板是收起的, 页签点不到 */
await size(Math.max(1100, ...widths));
await p.waitForSelector('.nx-hub-wrap', { timeout: 8000 });
const back = async () => { for (let i = 0; i < 3; i++) { const b = p.locator('.nx-hub-wrap [aria-label="返回"], .nx-hub-wrap .nx-hp-back').first(); if (await b.count()) await b.click().catch(() => {}); else break; await p.waitForTimeout(250); } };
const tab = async (i) => { await back(); await p.locator('.nx-hub-views button').nth(i).click(); await p.waitForTimeout(900); };
const shot = async (name) => {
  for (const w of widths) {
    await size(w);
    await p.locator('.nx-hub-wrap').first().screenshot({ path: path.join(out, `${name}-${w}.png`) });
  }
};
for (const what of only) {
  if (what === 'agents') { await tab(0); await shot('agents'); }
  else if (what === 'usage') { await tab(1); await p.waitForTimeout(1500); await shot('usage'); }
  else if (what.startsWith('acc:') || what.startsWith('detail:')) {
    /* acc:<id> = 账号页; detail:<id>:<第几个页签> */
    const [kind, id, n] = what.split(':');
    await tab(0);
    await p.locator(`.nx-hub-row:has(img[data-hub-logo="${id}"])`).first().click();
    await p.waitForTimeout(900);
    const t = p.locator('.nx-hp-tabs [role=tab]').nth(kind === 'acc' ? 3 : Number(n ?? 0));
    if (await t.count()) { await t.click(); await p.waitForTimeout(1800); }
    await shot(kind === 'acc' ? `acc-${id}` : `detail-${id}-${n ?? 0}`);
    await back();
  }
}
await size(1100);
console.log(`截图在 ${out}`);
process.exit(0);
