#!/usr/bin/env node
import { createRequire } from 'node:module';
const require = createRequire(new URL('../../packages/core/package.json', import.meta.url));
const { chromium } = require('playwright-core');

const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const which = process.argv[2] || '切会话';
const port = arg('--port', '41799');
const top = Number(arg('--top', '30'));
const nth = Number(arg('--n', '2'));

const app = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
let page;
for (const c of app.contexts()) for (const q of c.pages()) {
  const u = q.url();
  if (/overlay|pet|float|about:blank|devtools/.test(u)) continue;
  if (/:51[89]0\//.test(u) || /^app:|^file:/.test(u)) page = q;
}
const cdp = await page.context().newCDPSession(page);
await cdp.send('Profiler.enable');
await cdp.send('Profiler.setSamplingInterval', { interval: 200 });

const actions = {
  切会话: (n) => { const r = [...document.querySelectorAll('.neox-sidebar [data-session-id], .neox-sidebar .sidebar-session-row, .neox-sidebar li[role=button]')].filter((e) => e.offsetParent); r[n]?.click(); },
  进设置: () => document.querySelector('.neox-sidebar [aria-label="设置"]')?.click(),
  出设置: () => [...document.querySelectorAll('button')].find((e) => e.textContent.trim().startsWith('返回') && e.offsetParent)?.click(),
  侧栏: () => document.querySelector('[aria-label="切换侧栏"]')?.click(),
  右栏: () => document.querySelector('[aria-label="开关Surface 画布"], [title="开关Surface 画布"]')?.click(),
};
await cdp.send('Profiler.start');
await page.evaluate(actions[which], nth);
await page.waitForTimeout(1200);
const { profile } = await cdp.send('Profiler.stop');

/* 自耗时 = 样本数 × 间隔; 按 函数名 + 文件:行 聚合 */
const byId = new Map(profile.nodes.map((n) => [n.id, n]));
const counts = new Map();
for (const id of profile.samples) counts.set(id, (counts.get(id) || 0) + 1);
const dt = (profile.endTime - profile.startTime) / 1000 / profile.samples.length;
const agg = new Map();
for (const [id, c] of counts) {
  const n = byId.get(id); const f = n.callFrame;
  if (['(idle)', '(program)', '(garbage collector)'].includes(f.functionName) && false) continue;
  const file = f.url.replace(/^.*\/(src|node_modules)\//, '$1/').replace(/\?.*$/, '');
  const key = `${f.functionName || '(anon)'}  ${file}:${f.lineNumber + 1}`;
  agg.set(key, (agg.get(key) || 0) + c * dt);
}
/* 再按文件聚合一份 (看哪个模块最重) */
const byFile = new Map();
for (const [k, ms] of agg) { const file = k.split('  ')[1].replace(/:\d+$/, ''); byFile.set(file, (byFile.get(file) || 0) + ms); }
const fmt = (m) => [...m].filter(([k]) => !/\(idle\)|\(program\)/.test(k)).sort((a, b) => b[1] - a[1]).slice(0, top).map(([k, ms]) => `${ms.toFixed(1).padStart(7)}ms  ${k}`).join('\n');
console.log(`== ${which}: 函数自耗时 ==\n${fmt(agg)}\n\n== 按文件 ==\n${fmt(byFile)}`);
await app.close().catch(() => {});
