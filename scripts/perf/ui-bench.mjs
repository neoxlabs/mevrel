// 正式构建实例上的界面性能 / 稳定性测量 (12-01). 先 scripts/perf/start-prodlike.sh 起实例 (CDP 41812), 再:
//   node scripts/perf/ui-bench.mjs settings | panel | timeline "<提示词>" | profile-stream "<提示词>" | trace-stream "<提示词>" | trace-act "<点击表达式>"
// 隔离实例 (CDP 41812) 上的性能 / 稳定性测量。用法: node bench.mjs settings|panel|timeline [prompt]
import fs from 'node:fs';
const PORT = process.env.CDP_PORT || '41812';
const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const page = list.find((t) => t.type === 'page' && /\/$/.test(t.url) && !/overlay/.test(t.url));
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
let id = 0; const pend = new Map(); const errors = [];
ws.addEventListener('message', (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); return; }
  if (m.method === 'Runtime.exceptionThrown') errors.push('EXC ' + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text).slice(0, 200));
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push('ERR ' + m.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 200));
});
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expression) => (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result?.result?.value;
await send('Runtime.enable');
const sleep = (t) => new Promise((r) => setTimeout(r, t));

/* 长任务 + 帧间隔采集器 */
await ev(`(() => {
  if (window.__bench) return 1;
  const b = window.__bench = { lt: [], frames: [], on: false };
  new PerformanceObserver((l) => { for (const e of l.getEntries()) b.lt.push({ t: e.startTime, d: Math.round(e.duration) }); }).observe({ type: 'longtask', buffered: false });
  let last = performance.now();
  const loop = (now) => { if (b.on) b.frames.push(now - last); last = now; requestAnimationFrame(loop); };
  requestAnimationFrame(loop);
  b.start = () => { b.lt.length = 0; b.frames.length = 0; b.on = true; b.t0 = performance.now(); };
  b.stop = () => { b.on = false; const f = b.frames; const drops = f.filter((x) => x > 34).length; return { ms: Math.round(performance.now() - b.t0), longTasks: b.lt.map((x) => x.d), maxLT: Math.max(0, ...b.lt.map((x) => x.d)), frames: f.length, drops, maxFrame: Math.round(Math.max(0, ...f)) }; };
  return 1;
})()`);

/* 一次动作: 点 → 等两帧 (首帧) → 再等 settle ms, 记首帧耗时和期间长任务 */
async function act(label, clickExpr, settle = 500) {
  await ev('window.__bench.start()');
  const first = await ev(`new Promise((res) => { const t0 = performance.now(); (${clickExpr}); requestAnimationFrame(() => requestAnimationFrame(() => res(Math.round(performance.now() - t0)))); })`);
  await sleep(settle);
  const s = await ev('window.__bench.stop()');
  return { label, first, ...s };
}

const mode = process.argv[2];
const out = [];
if (mode === 'settings') {
  await ev(`window.dispatchEvent(new CustomEvent('neox:open-settings', { detail: { tab: 'general' } })), 1`);
  await sleep(1500);
  const names = await ev(`[...document.querySelectorAll('.nav-item')].filter(n => n.getBoundingClientRect().width > 0).map(n => n.textContent.trim())`);
  for (const n of names) {
    out.push(await act(n, `[...document.querySelectorAll('.nav-item')].find(x => x.textContent.trim() === ${JSON.stringify(n)}).click()`, 600));
  }
} else if (mode === 'panel') {
  /* 右栏开着的话直接用; 没开先开 */
  await ev(`(() => { const rs = document.querySelector('.neox-shell__right-stack'); if (!rs || rs.getBoundingClientRect().width < 100) document.querySelector('.neox-topbar__layoutbtn')?.click(); return 1; })()`);
  await sleep(1200);
  const home = `document.querySelector('.sfc-chrome__home')`;
  const tiles = await ev(`[...document.querySelectorAll('.sfc-lp__card:not(.is-market):not(.is-more)')].filter(b => b.getBoundingClientRect().width > 0).map(b => b.textContent.trim())`);
  for (const n of tiles ?? []) {
    out.push(await act(n, `[...document.querySelectorAll('.sfc-lp__card')].find(b => b.textContent.trim() === ${JSON.stringify(n)})?.click()`, 900));
    await ev(`(${home})?.click(), 1`);
    await sleep(500);
  }
} else if (mode === 'timeline') {
  const prompt = process.argv[3];
  await ev(`(() => { const ta = document.querySelector('.atl-composer__input'); ta.focus(); return 1; })()`);
  await send('Input.insertText', { text: prompt });
  await sleep(300);
  await ev('window.__bench.start()');
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  const t0 = Date.now();
  await sleep(3000);
  while (Date.now() - t0 < 240000) {
    const busy = await ev(`!!document.querySelector('.atl-composer.is-streaming')`);
    if (!busy) break;
    await sleep(1000);
  }
  const s = await ev('window.__bench.stop()');
  out.push({ label: 'stream', ...s, longTasks: s.longTasks.length, ltTop: s.longTasks.sort((a, b) => b - a).slice(0, 8) });
  /* 结束后滚到顶再滚回底 */
  out.push(await act('scroll-top', `(() => { const sc = document.querySelector('.atl-feed, .agent-timeline [data-scroll-root], .atl-scroll'); (sc || document.scrollingElement).scrollTo({ top: 0 }); })()`, 800));
  out.push(await act('scroll-bottom', `(() => { const sc = document.querySelector('.atl-feed, .agent-timeline [data-scroll-root], .atl-scroll'); (sc || document.scrollingElement).scrollTo({ top: 1e9 }); })()`, 800));
}
if (mode === 'profile-stream') {
  await ev(`(() => { document.querySelector('.atl-composer__input').focus(); return 1; })()`);
  await send('Input.insertText', { text: process.argv[3] });
  await sleep(300);
  await send('Profiler.enable');
  await send('Profiler.setSamplingInterval', { interval: 200 });
  await send('Profiler.start');
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  const t0 = Date.now(); await sleep(3000);
  while (Date.now() - t0 < 240000) { if (!(await ev(`!!document.querySelector('.atl-composer.is-streaming')`))) break; await sleep(1000); }
  const { result } = await send('Profiler.stop');
  const prof = result.profile; const byId = new Map(prof.nodes.map((n) => [n.id, n]));
  const self = new Map(); const dt = prof.timeDeltas;
  prof.samples.forEach((s, i) => { const cf = byId.get(s).callFrame; const k = `${cf.functionName || '(anon)'}|${(cf.url || '').split('/').pop()}|${cf.lineNumber}|${cf.columnNumber}`; self.set(k, (self.get(k) || 0) + (dt[i] || 0)); });
  const srcCache = new Map();
  const snippet = (file, line, col) => {
    if (!file || !file.endsWith('.js')) return '';
    if (!srcCache.has(file)) { try { srcCache.set(file, fs.readFileSync(`/Users/exampleuser/AI/Mevrel/apps/cli/dist/ui/renderer/assets/${file}`, 'utf8').split('\n')); } catch { srcCache.set(file, []); } }
    const l = srcCache.get(file)[line] || ''; return l.slice(Math.max(0, col - 20), col + 160).replace(/\s+/g, ' ');
  };
  [...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, 14).forEach(([k, us]) => {
    const [fn, file, line, col] = k.split('|');
    console.log((us / 1000).toFixed(1).padStart(8), 'ms ', fn, `${file}:${line}:${col}`, '\n          ', snippet(file, +line, +col));
  });
}
if (mode === 'trace-stream') {
  /* 录性能追踪, 找出 >40ms 的主线程任务, 列出每个任务里耗时最多的子事件 */
  const events = [];
  ws.addEventListener('message', (e) => { const m = JSON.parse(e.data); if (m.method === 'Tracing.dataCollected') events.push(...m.params.value); });
  const done = new Promise((r) => ws.addEventListener('message', (e) => { if (JSON.parse(e.data).method === 'Tracing.tracingComplete') r(); }));
  await ev(`(() => { document.querySelector('.atl-composer__input').focus(); return 1; })()`);
  await send('Input.insertText', { text: process.argv[3] });
  await sleep(300);
  await send('Tracing.start', { categories: 'devtools.timeline,disabled-by-default-devtools.timeline,v8.execute', transferMode: 'ReportEvents' });
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  const t0 = Date.now(); await sleep(3000);
  while (Date.now() - t0 < 240000) { if (!(await ev(`!!document.querySelector('.atl-composer.is-streaming')`))) break; await sleep(1000); }
  await sleep(800);
  await send('Tracing.end');
  await done;
  const names = new Map(); for (const e of events) if (/RunTask/.test(e.name)) names.set(e.name, (names.get(e.name) || 0) + 1);
  console.log('task event names', JSON.stringify([...names]));
  const main = events.filter((e) => /RunTask/.test(e.name) && e.dur > 40000);
  console.log('long tasks', main.length);
  for (const t of main.slice(0, 10)) {
    const kids = events.filter((e) => e.tid === t.tid && e.ts >= t.ts && e.ts + (e.dur || 0) <= t.ts + t.dur && e.dur > 3000 && e.name !== 'RunTask');
    const agg = new Map();
    for (const k of kids) { const key = k.name + (k.args?.data?.functionName ? ':' + k.args.data.functionName : '') + (k.args?.data?.url ? ' ' + String(k.args.data.url).split('/').pop() + ':' + k.args.data.lineNumber : ''); agg.set(key, Math.max(agg.get(key) || 0, k.dur)); }
    console.log(`-- ${(t.dur / 1000).toFixed(0)}ms`, [...agg.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k, d]) => `${k}=${(d / 1000).toFixed(0)}`).join(' | '));
  }
}
if (mode === 'trace-act') {
  /* node bench.mjs trace-act "<点击表达式>": 录这一下的追踪, 列出 >30ms 任务里耗时最多的子事件 */
  const events = [];
  ws.addEventListener('message', (e) => { const m = JSON.parse(e.data); if (m.method === 'Tracing.dataCollected') events.push(...m.params.value); });
  const done = new Promise((r) => ws.addEventListener('message', (e) => { if (JSON.parse(e.data).method === 'Tracing.tracingComplete') r(); }));
  await send('Tracing.start', { categories: 'devtools.timeline,disabled-by-default-devtools.timeline,v8.execute', transferMode: 'ReportEvents' });
  await sleep(200);
  await ev(`(${process.argv[3]}), 1`);
  await sleep(1200);
  await send('Tracing.end'); await done;
  const main = events.filter((e) => e.name === 'RunTask' && e.dur > 30000);
  for (const t of main) {
    const kids = events.filter((e) => e.tid === t.tid && e.ts >= t.ts && e.ts + (e.dur || 0) <= t.ts + t.dur && e.dur > 2000 && e.name !== 'RunTask');
    const agg = new Map();
    for (const k of kids) { const key = k.name + (k.args?.data?.functionName ? ':' + k.args.data.functionName : '') + (k.args?.beginData?.stackTrace?.[0] ? ' @' + k.args.beginData.stackTrace[0].functionName + ' ' + String(k.args.beginData.stackTrace[0].url).split('/').pop() + ':' + k.args.beginData.stackTrace[0].lineNumber + ':' + k.args.beginData.stackTrace[0].columnNumber : '') + (k.args?.elementCount ? ` n=${k.args.elementCount}` : ''); agg.set(key, Math.max(agg.get(key) || 0, k.dur)); }
    console.log(`-- ${(t.dur / 1000).toFixed(0)}ms`, [...agg.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, d]) => `${k}=${(d / 1000).toFixed(0)}`).join(' | '));
  }
}
if (mode === 'profile') {
  /* node bench.mjs profile "<要执行的点击表达式>" : 录这一下的 CPU, 按函数自耗时排前 25 */
  await send('Profiler.enable');
  await send('Profiler.setSamplingInterval', { interval: 100 });
  await send('Profiler.start');
  await ev(`(${process.argv[3]}), 1`);
  await sleep(900);
  const { result } = await send('Profiler.stop');
  const prof = result.profile;
  const self = new Map();
  const byId = new Map(prof.nodes.map((n) => [n.id, n]));
  const dt = prof.timeDeltas; const counts = new Map();
  prof.samples.forEach((s, i) => counts.set(s, (counts.get(s) || 0) + (dt[i] || 0)));
  for (const [nid, us] of counts) {
    const n = byId.get(nid); const cf = n.callFrame;
    const key = `${cf.functionName || '(anon)'} ${(cf.url || '').split('/').pop()}:${cf.lineNumber}`;
    self.set(key, (self.get(key) || 0) + us);
  }
  [...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, 25).forEach(([k, us]) => console.log((us / 1000).toFixed(1).padStart(7), 'ms ', k));
}
for (const r of out) console.log(JSON.stringify(r));
console.log('errors', errors.length, JSON.stringify(errors.slice(0, 15)));
fs.writeFileSync(`/tmp/ui-bench-${mode}.json`, JSON.stringify({ out, errors }, null, 1));
ws.close();
