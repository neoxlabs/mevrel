#!/usr/bin/env node
import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
const require = createRequire(new URL('../../packages/core/package.json', import.meta.url));
const { chromium } = require('playwright-core');

const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const port = arg('--port', '41799');
const only = arg('--only', '');
const out = arg('--json', '');

const app = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
let page;
/* dev 是 :5180, 正式包是 file:// / app:// —— 主窗口 = 标题带 Neox、不是浮层 / 宠物 / 子窗口的那个 */
for (const c of app.contexts()) for (const q of c.pages()) {
  const u = q.url();
  if (/overlay|pet|float|about:blank|devtools/.test(u)) continue;
  /* 5180 = dev server, 5190 = start-prodlike.sh 起的正式构建 */
  if (/:51[89]0\//.test(u) || /index\.html|^app:|^file:/.test(u)) page = q;
}
if (!page) { console.error('找不到主窗口'); process.exit(1); }

/* 每个切换: 名字 + 在页面里执行的动作 (函数, 返回 false = 这一步在当前界面做不了, 跳过)。
 * 写成函数而不是字符串: 正式包有 CSP (script-src 'self'), 页面里 eval 字符串会被拦 */
const clickSel = (sel) => { const e = document.querySelector(sel); if (!e) return false; e.click(); return true; };
const STEPS = [
  ['侧栏收起', clickSel, '[aria-label="切换侧栏"]'],
  ['侧栏展开', clickSel, '[aria-label="切换侧栏"]'],
  ['右栏打开', clickSel, '[aria-label="开关Surface 画布"], [title="开关Surface 画布"]'],
  ['右栏关闭', clickSel, '[aria-label="开关Surface 画布"], [title="开关Surface 画布"]'],
  ['模式菜单打开', clickSel, '[aria-label^="模式:"]'],
  ['模式菜单关闭', () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return true; }],
  ['切会话 1', (n) => { const r = [...document.querySelectorAll('.neox-sidebar [data-session-id], .neox-sidebar .sidebar-session-row, .neox-sidebar li[role=button]')].filter((e) => e.offsetParent); if (r.length <= n) return false; r[n].click(); return true; }, 1],
  ['切会话 2', (n) => { const r = [...document.querySelectorAll('.neox-sidebar [data-session-id], .neox-sidebar .sidebar-session-row, .neox-sidebar li[role=button]')].filter((e) => e.offsetParent); if (r.length <= n) return false; r[n].click(); return true; }, 2],
  ['进设置', clickSel, '.neox-sidebar [aria-label="设置"]'],
  ['出设置', () => { const b = [...document.querySelectorAll('button')].find((e) => e.textContent.trim().startsWith('返回') && e.offsetParent); if (!b) return false; b.click(); return true; }],
  ['新建任务', () => { const b = [...document.querySelectorAll('button')].find((e) => /新建任务/.test(e.textContent) && e.offsetParent); if (!b) return false; b.click(); return true; }],
];

const results = [];
for (const [name, action, actionArg] of STEPS) {
  if (only && !name.includes(only)) continue;
  /* 1) 开始录 (帧间隔 / 长任务 / 主进程往返), 2) 触发, 3) 1.2 秒后收 */
  await page.evaluate(async () => {
    const rec = { frames: [], longTasks: [], pings: [], stop: false };
    window.__nxRec = rec;
    let last = performance.now();
    const loop = (t) => { rec.frames.push(t - last); last = t; if (!rec.stop) requestAnimationFrame(loop); };
    requestAnimationFrame((t) => { last = t; requestAnimationFrame(loop); });
    rec.po = new PerformanceObserver((l) => { for (const e of l.getEntries()) rec.longTasks.push(Math.round(e.duration)); });
    try { rec.po.observe({ type: 'longtask' }); } catch { /* 不支持就算了 */ }
    (async () => { while (!rec.stop) { const t = performance.now(); try { await window.neox.getAppInfo(); } catch {} rec.pings.push(performance.now() - t); await new Promise((r) => setTimeout(r, 50)); } })();
    await new Promise((r) => setTimeout(r, 250));
    rec.frames.length = 0; rec.longTasks.length = 0; rec.pings.length = 0;
  });
  const ok = await page.evaluate(action, actionArg);
  await page.waitForTimeout(1200);
  const r = await page.evaluate((ok) => {
    const rec = window.__nxRec; rec.stop = true; rec.po.disconnect();
    const { longTasks, pings } = rec;
    const f = rec.frames.slice(1);
    const sorted = [...f].sort((a, b) => a - b);
    const base = sorted[Math.floor(sorted.length / 2)] || 16.7;   /* 中位帧间隔 = 屏幕刷新周期 (120Hz ≈ 8.3) */
    return {
      base: Math.round(base * 10) / 10,
      ok: ok !== false,
      frames: f.length,
      dropped: f.filter((x) => x > base * 1.5).length,   /* 比刷新周期长一半以上 = 丢了至少一帧 */
      janky: f.filter((x) => x > 50).length,
      worstFrame: Math.round(Math.max(0, ...f)),
      longTasks,
      maxIpc: Math.round(Math.max(0, ...pings)),
    };
  }, ok);
  results.push({ name, ...r });
  console.log(`${r.ok ? '' : '(跳过) '}${name.padEnd(8)}  帧 ${r.base}ms  掉帧 ${String(r.dropped).padStart(2)}  卡顿 ${String(r.janky).padStart(2)}  最长一帧 ${String(r.worstFrame).padStart(4)}ms  长任务 [${r.longTasks.join(',')}]  主进程最长 ${r.maxIpc}ms`);
  await page.waitForTimeout(400);
}
if (out) writeFileSync(out, JSON.stringify(results, null, 2));
await app.close().catch(() => {});
