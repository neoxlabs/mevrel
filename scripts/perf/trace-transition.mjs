#!/usr/bin/env node
import { createRequire } from 'node:module';
const require = createRequire(new URL('../../packages/core/package.json', import.meta.url));
const { chromium } = require('playwright-core');

const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const which = process.argv[2] || '侧栏';
const port = arg('--port', '41811');
const nth = Number(arg('--n', '2'));

const app = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
let page;
for (const c of app.contexts()) for (const q of c.pages()) {
  const u = q.url();
  if (/overlay|pet|float|about:blank|devtools/.test(u)) continue;
  if (/:51[89]0\//.test(u) || /^app:|^file:/.test(u)) page = q;
}
const cdp = await page.context().newCDPSession(page);
const events = [];
cdp.on('Tracing.dataCollected', (e) => events.push(...e.value));
const done = new Promise((r) => cdp.once('Tracing.tracingComplete', r));
await cdp.send('Tracing.start', {
  categories: 'devtools.timeline,disabled-by-default-devtools.timeline,v8.execute,blink,cc,gpu',
  transferMode: 'ReportEvents',
});
const actions = {
  侧栏: () => document.querySelector('[aria-label="切换侧栏"]')?.click(),
  右栏: () => document.querySelector('[aria-label="开关Surface 画布"], [title="开关Surface 画布"]')?.click(),
  进设置: () => document.querySelector('.neox-sidebar [aria-label="设置"]')?.click(),
  出设置: () => [...document.querySelectorAll('button')].find((e) => e.textContent.trim().startsWith('返回') && e.offsetParent)?.click(),
  切会话: (n) => { const r = [...document.querySelectorAll('.neox-sidebar [data-session-id], .neox-sidebar .sidebar-session-row, .neox-sidebar li[role=button]')].filter((e) => e.offsetParent); r[n]?.click(); },
};
await page.waitForTimeout(300);
await page.evaluate(actions[which], nth);
await page.waitForTimeout(1200);
await cdp.send('Tracing.end');
await done;

/* 只看渲染进程主线程 (CrRendererMain) 和合成线程; 按事件名累加完整事件 (ph X) 的自耗时 */
const threadName = new Map();
for (const e of events) if (e.ph === 'M' && e.name === 'thread_name') threadName.set(`${e.pid}:${e.tid}`, e.args.name);
const sums = new Map(); const worst = new Map();
for (const e of events) {
  if (e.ph !== 'X' || !e.dur) continue;
  const th = threadName.get(`${e.pid}:${e.tid}`) || '';
  if (!/CrRendererMain|Compositor|VizCompositor|CrGpuMain/.test(th)) continue;
  const key = `${th.replace(/Thread$/, '')} · ${e.name}`;
  sums.set(key, (sums.get(key) || 0) + e.dur / 1000);
  worst.set(key, Math.max(worst.get(key) || 0, e.dur / 1000));
}
const rows = [...sums].sort((a, b) => b[1] - a[1]).slice(0, 28);
console.log(`== ${which} ==   (合计ms / 单次最长ms)`);
for (const [k, ms] of rows) console.log(`${ms.toFixed(1).padStart(8)}  ${worst.get(k).toFixed(1).padStart(7)}  ${k}`);
await app.close().catch(() => {});
