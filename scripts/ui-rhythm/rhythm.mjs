#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { attachRenderer, waitForShell } from '../timeline-jitter/lib/attach.mjs';

const args = process.argv.slice(2);
const flag = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const PORT = Number(flag('--port', 41799));
const LIMIT = Number(flag('--limit', 12));
const ONLY = flag('--session', null);
const SHOTS = flag('--shots', path.join(process.cwd(), '.tmp-test/ui-rhythm'));
const log = (m) => process.stderr.write(m + '\n');

/* 在页面里跑的测量 —— 返回这一屏的违规 */
const MEASURE = () => {
  const ALLOWED = [0, 6, 12];
  const TOL = 1.5;
  const out = [];
  const tl = document.querySelector('.agent-timeline');
  /* 出图工作室这类会话没有 agent 时间线 —— 不归这里管 */
  if (!tl) return { violations: [], mode: 'no-timeline' };
  /* 自检: 模拟修复前的 Work 会话 (摘掉 --code), 规则该报一堆 */
  if (window.__rhythmSelfTest) { tl.classList.remove('agent-timeline--code'); tl.classList.add('agent-timeline--work'); }
  const mode = tl.classList.contains('agent-timeline--work') ? 'work' : tl.classList.contains('agent-timeline--code') ? 'code' : 'other';
  if (!tl.classList.contains('agent-timeline--code')) {
    out.push({ rule: 'root-class', detail: `时间线根缺 agent-timeline--code (${tl.className})` });
  }
  const vis = (el) => { const r = el.getBoundingClientRect(); return r.height > 1 && r.bottom > 0 && r.top < innerHeight; };
  const snip = (el) => (el.innerText || '').replace(/\s+/g, ' ').slice(0, 28);
  const rect = (el) => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; };
  const CONTENT = '.nx-tool, .nx-tlist, .nx-tgroup, .atl-msg.is-assistant, .atl-seen, .atl-imagegen';
  const isContent = (el) => el.matches(CONTENT) || !!el.querySelector(`:scope > :is(${CONTENT})`);
  /* 本块是不是「卡片收尾」(展开的命令框 / diff / 打开的组) —— 后面该是 12 */
  const blockKind = (el) => {
    if (el.querySelector('.atl-msg.is-assistant')) return 'text';
    if (el.querySelector('.atl-seen:not(.is-compact), .atl-imagegen')) return 'media';
    return 'tool';
  };

  const containers = [
    ...document.querySelectorAll('.atl-turnfold__body'),
    ...document.querySelectorAll('.atl-feed'),
  ];
  for (const c of containers) {
    const kids = [...c.children].filter((k) => vis(k) && isContent(k));
    for (let i = 1; i < kids.length; i++) {
      const a = kids[i - 1], b = kids[i];
      /* 只比真正上下相邻的 (中间夹着用户消息 / 折叠头的不算) */
      if (a.nextElementSibling !== b) continue;
      /* 量里面的内容块, 不量外层行壳 —— 行壳上的 padding 是看得见的空白, 量壳就漏掉 (12-07: 旁白上 6 下 14 没报) */
      /* 一个行壳里可能叠着几行: 上面那块取最后一行的底, 下面那块取第一行的顶 */
      const inner = (el, last) => {
        if (el.matches(CONTENT)) return el;
        const all = el.querySelectorAll(`:scope > :is(${CONTENT})`);
        return (last ? all[all.length - 1] : all[0]) || el;
      };
      /* 上块的底 = 壳里最低的可见子块 (工具行下面挂的提交卡 / 改动卡也算) */
      const aEl = a.matches(CONTENT) ? a : null;
      const aBottom = aEl ? aEl.getBoundingClientRect().bottom
        : Math.max(inner(a, true).getBoundingClientRect().bottom,
          ...[...a.children].filter((k) => k.getBoundingClientRect().height > 1).map((k) => k.getBoundingClientRect().bottom));
      const gap = inner(b, false).getBoundingClientRect().top - aBottom;
      if (!ALLOWED.some((v) => Math.abs(gap - v) <= TOL)) {
        out.push({
          rule: 'block-gap',
          detail: `${blockKind(a)} → ${blockKind(b)} 间距 ${gap.toFixed(1)}px (只许 ${ALLOWED.join('/')})`,
          at: `${snip(a)}  ⟶  ${snip(b)}`,
          clip: rect(a), clip2: rect(b),
        });
      }
    }
  }

  /* ── 看得见的间距 (12-07 用户截图: 旁白上 6 下 14) ──────────────────────────
   *   量「墨」: 文字行框 / 图 / 有底色或边框的卡片, 不量盒子 —— 盒子上的 padding / margin 怎么叠都看不出来,
   *   人眼看到的是字到字、字到卡边的空白。只收集, 一致性在所有会话量完后统一比 (同一对块型只许一种间距)。 */
  const ink = (el) => {
    let t = Infinity, b = -Infinity, l = Infinity;
    const add = (r) => { if (r.height < 1 || r.width < 1) return; t = Math.min(t, r.top); b = Math.max(b, r.bottom); l = Math.min(l, r.left); };
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode: (nd) => {
        if (nd.nodeType === 3) return nd.textContent.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
        const cs = getComputedStyle(nd);
        /* 读屏专用的隐藏副本 (KaTeX 的 MathML / sr-only: 1px + clip) 不是看得见的墨 */
        const r = nd.getBoundingClientRect();
        if (nd.matches('.katex-mathml, .sr-only, .visually-hidden, [aria-hidden="true"][style*="clip"]') || (cs.position === 'absolute' && r.width <= 1 && r.height <= 1)
          || (cs.clip && cs.clip !== 'auto') || cs.clipPath === 'inset(50%)') return NodeFilter.FILTER_REJECT;
        return (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT;
      },
    });
    let n = 0;
    for (let node = walker.nextNode(); node && n < 800; node = walker.nextNode(), n++) {
      if (node.nodeType === 3) {
        if (getComputedStyle(node.parentElement).visibility === 'hidden') continue;
        const rg = document.createRange(); rg.selectNodeContents(node);
        for (const r of rg.getClientRects()) add(r);
        continue;
      }
      const cs = getComputedStyle(node);
      if (/^(IMG|SVG|CANVAS|VIDEO)$/i.test(node.tagName)) { add(node.getBoundingClientRect()); continue; }
      const bg = cs.backgroundColor;
      const painted = (bg && bg !== 'transparent' && !/rgba\([^)]*,\s*0\)$/.test(bg)) || parseFloat(cs.borderTopWidth) > 0 || parseFloat(cs.borderBottomWidth) > 0;
      if (painted && node !== el) add(node.getBoundingClientRect());
    }
    return t === Infinity ? null : { top: t, bottom: b, left: l };
  };
  const kindOf = (el) => {
    if (el.querySelector('.atl-msg.is-user')) return 'user';
    if (el.matches('.atl-turnfold') || el.querySelector(':scope > .atl-turnfold')) return 'fold';
    if (el.querySelector('.atl-seen:not(.is-compact), .atl-imagegen')) return 'media';
    if (el.querySelector('.atl-msg.is-assistant')) return 'text';
    if (el.querySelector('.nx-tool, .nx-tlist, .nx-tgroup, .atl-tool')) return el.dataset?.atlWideContent ? 'tool+card' : 'tool';
    if (el.dataset?.atlWideContent) return 'card';
    return 'other:' + String(el.firstElementChild?.className || el.className).split(' ')[0];
  };
  const gaps = [];
  const lefts = { text: new Set(), tool: new Set() };
  for (const c of containers) {
    const kids = [...c.children].filter(vis);
    const boxes = kids.map((k) => ({ k, kind: kindOf(k), ink: ink(k) }));
    for (let i = 1; i < boxes.length; i++) {
      const A = boxes[i - 1], B = boxes[i];
      if (!A.ink || !B.ink || A.k.nextElementSibling !== B.k) continue;
      /* 展开的折叠: 它的体里各块自己量, 体和下一块之间也照样比 */
      gaps.push({ pair: `${A.kind}→${B.kind}`, gap: Math.round(B.ink.top - A.ink.bottom), at: `${snip(A.k)}  ⟶  ${snip(B.k)}`, clip: rect(A.k), clip2: rect(B.k) });
      /* 夹在两条工具行之间的旁白: 上下空白要一样 */
      const C = boxes[i + 1];
      if (A.kind === 'tool' && B.kind === 'text' && C && C.kind === 'tool' && C.ink && B.k.nextElementSibling === C.k) {
        const up = B.ink.top - A.ink.bottom, down = C.ink.top - B.ink.bottom;
        if (Math.abs(up - down) > 2) out.push({ rule: 'sandwich', detail: `工具行之间的旁白上 ${up.toFixed(0)} 下 ${down.toFixed(0)}`, at: snip(B.k), clip: rect(A.k), clip2: rect(C.k) });
      }
    }
    for (const x of boxes) {
      if (!x.ink) continue;
      if (x.kind === 'text') lefts.text.add(Math.round(x.ink.left));
      if (x.kind === 'tool' && x.k.closest('.atl-feed') && !x.k.closest('.atl-turnfold__body')) lefts.tool.add(Math.round(x.ink.left));
    }
  }
  /* 回答正文和工具行左边对齐 (同一页) */
  const tl0 = Math.min(...lefts.text), tw0 = Math.min(...lefts.tool);
  if (isFinite(tl0) && isFinite(tw0) && Math.abs(tl0 - tw0) > 2) out.push({ rule: 'left-edge', detail: `正文左边 ${tl0} / 工具行左边 ${tw0}` });

  /* 工具行高: 同一页一种 */
  const rows = [...document.querySelectorAll('.nx-tool > .nx-trow, .nx-tgroup > .nx-tgroup__head')].filter(vis);
  const rowH = new Map();
  for (const r of rows) { const h = Math.round(r.getBoundingClientRect().height); rowH.set(h, (rowH.get(h) || 0) + 1); }
  if (rowH.size > 1) out.push({ rule: 'row-height', detail: `工具行高不一: ${[...rowH].map(([h, n]) => `${h}px×${n}`).join(' ')}` });

  /* 工具动词字重 */
  for (const v of [...document.querySelectorAll('.nx-trow__v, .nx-tgroup__verb')].filter(vis)) {
    const w = Number(getComputedStyle(v).fontWeight);
    if (w > 500) { out.push({ rule: 'verb-weight', detail: `工具动词字重 ${w}`, at: snip(v), clip: rect(v) }); break; }
  }

  /* 正文字号 / 行高: 折叠体内、外各自只许一种 */
  const typo = (scope) => {
    const m = new Map();
    for (const p of [...document.querySelectorAll('.atl-msg.is-assistant .markdown-content :is(p, .md-paragraph)')].filter(vis)) {
      if (p.closest('.md-mermaid, .md-code-block, table')) continue;
      const inFold = !!p.closest('.atl-turnfold__body');
      if (inFold !== scope) continue;
      const cs = getComputedStyle(p);
      const k = `${cs.fontSize}/${cs.lineHeight}`;
      m.set(k, (m.get(k) || 0) + 1);
    }
    return m;
  };
  for (const scope of [true, false]) {
    const m = typo(scope);
    if (m.size > 1) out.push({ rule: 'body-type', detail: `${scope ? '折叠体内' : '回答'}正文字号/行高不一: ${[...m].map(([k, n]) => `${k}×${n}`).join(' ')}` });
  }

  /* 看图说明里不许出现给模型看的元信息 */
  for (const l of [...document.querySelectorAll('.atl-seen__label, .atl-imagegen figcaption')].filter(vis)) {
    if (/\(\s*[\d.]+\s*KB|image\/(png|jpe?g|webp)|resized/i.test(l.textContent || '')) {
      out.push({ rule: 'image-label', detail: `缩略图说明带内部元信息: ${l.textContent}`, clip: rect(l) });
    }
  }
  return { violations: out, mode, gaps };
};

const { page } = await attachRenderer({ port: PORT });
await waitForShell(page);
const SELF_TEST = args.includes('--self-test');
if (SELF_TEST) await page.evaluate(() => { window.__rhythmSelfTest = true; });

const ids = ONLY ? [ONLY] : await page.evaluate((n) =>
  [...new Set([...document.querySelectorAll('.neox-wb-row[data-session-id]')].map((e) => e.dataset.sessionId))].slice(0, n), LIMIT);
if (!ids.length) { log('侧栏里没有会话'); process.exit(2); }
fs.mkdirSync(SHOTS, { recursive: true });

let total = 0;
const summary = [];
const allGaps = [];
const gapSeen = new Set();
for (const sid of ids) {
  const title = await page.evaluate((id) => {
    const row = document.querySelector(`.neox-wb-row[data-session-id="${CSS.escape(id)}"]`);
    if (!row) return null;
    row.click();
    return row.getAttribute('title') || row.textContent.trim();
  }, sid);
  if (title === null) { log(`· ${sid} 侧栏里找不到, 跳过`); continue; }
  await page.waitForTimeout(1400);
  /* 展开所有折叠 (只动界面, 不改数据) */
  await page.evaluate(() => {
    for (const h of document.querySelectorAll('.atl-turnfold__head')) {
      if (!h.closest('.atl-turnfold--open')) h.click();
    }
  });
  await page.waitForTimeout(500);

  /* 长会话有虚拟窗口: 从顶到底分屏量 */
  const seen = new Set();
  const found = [];
  let mode = null;
  const height = await page.evaluate(() => document.querySelector('.atl-feed')?.scrollHeight ?? 0);
  const view = await page.evaluate(() => document.querySelector('.atl-feed')?.clientHeight ?? 800);
  for (let y = 0; y <= Math.max(0, height - view) + 1; y += Math.max(200, view - 120)) {
    await page.evaluate((top) => { const f = document.querySelector('.atl-feed'); if (f) f.scrollTop = top; }, y);
    await page.waitForTimeout(250);
    const r = await page.evaluate(MEASURE);
    mode = r.mode;
    for (const g of r.gaps ?? []) {
      const key = `${g.pair}|${g.at}`;
      if (gapSeen.has(key)) continue;
      gapSeen.add(key);
      allGaps.push({ ...g, sid, title });
    }
    for (const v of r.violations) {
      const key = `${v.rule}|${v.detail}|${v.at ?? ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (v.clip) {
        const x = Math.max(0, Math.min(v.clip.x, v.clip2?.x ?? v.clip.x) - 20);
        const y0 = Math.max(0, v.clip.y - 20);
        const bottom = (v.clip2 ? v.clip2.y + v.clip2.h : v.clip.y + v.clip.h) + 20;
        const file = path.join(SHOTS, `${sid.slice(-8)}-${found.length}.png`);
        await page.screenshot({ path: file, clip: { x, y: y0, width: Math.min(900, Math.max(v.clip.w, v.clip2?.w ?? 0) + 40), height: Math.max(20, Math.min(500, bottom - y0)) } }).catch(() => {});
        v.shot = file;
      }
      found.push(v);
    }
  }
  total += found.length;
  summary.push({ sid, title, mode, violations: found });
  log(`${found.length ? '✗' : '✓'} [${mode}] ${String(title).slice(0, 30)}  ${found.length ? found.length + ' 处' : ''}`);
  for (const v of found.slice(0, 8)) log(`    · ${v.rule}: ${v.detail}${v.at ? `  «${v.at}»` : ''}${v.shot ? `\n      ${v.shot}` : ''}`);
}

if (SELF_TEST) {
  await page.evaluate(() => { delete window.__rhythmSelfTest; location.reload(); });
  log(total ? `\n自检通过: 模拟旧 Work 排版报了 ${total} 处` : '\n✗ 自检失败: 模拟旧 Work 排版却一处没报, 规则失效');
  process.exit(total ? 0 : 1);
}
/* 同一对块型 (如 tool→text) 在所有会话里只许一种看得见的间距 (±2) —— 少数派就是不一致的那处 */
const byPair = new Map();
for (const g of allGaps) { if (!byPair.has(g.pair)) byPair.set(g.pair, []); byPair.get(g.pair).push(g); }
const pairReport = [];
for (const [pair, list] of byPair) {
  const hist = new Map();
  for (const g of list) hist.set(g.gap, (hist.get(g.gap) || 0) + 1);
  const major = [...hist].sort((a, b) => b[1] - a[1])[0][0];
  const odd = list.filter((g) => Math.abs(g.gap - major) > 2);
  pairReport.push({ pair, hist: Object.fromEntries(hist), major, odd: odd.length });
  if (!odd.length) continue;
  total += odd.length;
  log(`✗ ${pair}: 多数 ${major}px, 不一致 ${odd.length} 处  分布 ${[...hist].map(([v, n]) => `${v}×${n}`).join(' ')}`);
  for (const g of odd.slice(0, 4)) log(`    · ${g.gap}px  [${String(g.title).slice(0, 16)}]  «${g.at}»`);
}
log(`\n块间距一致性: ${pairReport.map((p) => `${p.pair}=${p.major}${p.odd ? '✗' : ''}`).join('  ')}`);
fs.writeFileSync(path.join(SHOTS, 'report.json'), JSON.stringify({ summary, pairReport, allGaps }, null, 2));
log(`\n${summary.length} 个会话, ${total} 处违规 → ${path.join(SHOTS, 'report.json')}`);
process.exit(total ? 1 : 0);
