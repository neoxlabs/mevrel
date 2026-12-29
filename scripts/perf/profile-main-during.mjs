#!/usr/bin/env node
import { createRequire } from 'node:module';
const require = createRequire(new URL('../../packages/core/package.json', import.meta.url));
const { chromium } = require('playwright-core');
const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const which = process.argv[2] || '切会话';
const inspectPort = arg('--inspect', '9339');
const port = arg('--port', '41799');
const nth = Number(arg('--n', '3'));
const top = Number(arg('--top', '30'));
const repeat = Number(arg('--repeat', '4'));

/* 主进程 inspector: 用 Node 自带的 WebSocket 发 CDP */
const list = await (await fetch(`http://127.0.0.1:${inspectPort}/json/list`)).json();
const ws = new WebSocket(list[0].webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
let seq = 0; const pending = new Map();
ws.addEventListener('message', (m) => { const d = JSON.parse(m.data); if (d.id && pending.has(d.id)) { pending.get(d.id)(d.result ?? d.error); pending.delete(d.id); } });
const send = (method, params = {}) => new Promise((r) => { const id = ++seq; pending.set(id, r); ws.send(JSON.stringify({ id, method, params })); });

const app = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
let page;
for (const c of app.contexts()) for (const q of c.pages()) { const u = q.url(); if (/overlay|pet|float|about:blank|devtools/.test(u)) continue; if (/:51[89]0\//.test(u) || /^file:/.test(u)) page = q; }

const actions = {
  切会话: (n) => { const r = [...document.querySelectorAll('.neox-sidebar [data-session-id], .neox-sidebar .sidebar-session-row, .neox-sidebar li[role=button]')].filter((e) => e.offsetParent); r[n % Math.max(1, r.length)]?.click(); },
  进设置: () => document.querySelector('.neox-sidebar [aria-label="设置"]')?.click(),
  出设置: () => [...document.querySelectorAll('button')].find((e) => e.textContent.trim().startsWith('返回') && e.offsetParent)?.click(),
  侧栏: () => document.querySelector('[aria-label="切换侧栏"]')?.click(),
  右栏: () => document.querySelector('[aria-label="开关Surface 画布"], [title="开关Surface 画布"]')?.click(),
};

await send('Profiler.enable');
await send('Profiler.setSamplingInterval', { interval: 250 });
await send('Profiler.start');
for (let i = 0; i < repeat; i++) {
  await page.evaluate(actions[which], nth + i);
  await page.waitForTimeout(1000);
}
const { profile } = await send('Profiler.stop');

const byId = new Map(profile.nodes.map((n) => [n.id, n]));
const parent = new Map(); for (const n of profile.nodes) for (const c of n.children || []) parent.set(c, n.id);
const counts = new Map(); for (const id of profile.samples) counts.set(id, (counts.get(id) || 0) + 1);
const dt = (profile.endTime - profile.startTime) / 1000 / profile.samples.length;
const self = new Map(); const incl = new Map();
const label = (n) => { const f = n.callFrame; return `${f.functionName || '(anon)'}  ${f.url.replace(/^.*\/(dist|src|node_modules)\//, '$1/')}:${f.lineNumber + 1}`; };
for (const [id, c] of counts) {
  const n = byId.get(id); const k = label(n);
  if (/\(idle\)|\(program\)/.test(k)) continue;
  self.set(k, (self.get(k) || 0) + c * dt);
  /* 含子调用耗时: 沿父链每个函数记一次 (同一条栈上同名只记一次) */
  const seen = new Set();
  for (let p = id; p != null; p = parent.get(p)) { const kk = label(byId.get(p)); if (seen.has(kk) || /\(root\)/.test(kk)) continue; seen.add(kk); incl.set(kk, (incl.get(kk) || 0) + c * dt); }
}
const fmt = (m) => [...m].sort((a, b) => b[1] - a[1]).slice(0, top).map(([k, ms]) => `${ms.toFixed(1).padStart(8)}ms  ${k}`).join('\n');
console.log(`== 主进程 · ${which} ×${repeat} · 自耗时 ==\n${fmt(self)}\n\n== 含子调用 ==\n${fmt(incl)}`);
ws.close(); await app.close().catch(() => {});
