#!/usr/bin/env node
import { createRequire } from 'node:module';
const require = createRequire(new URL('../../packages/core/package.json', import.meta.url));
const { chromium } = require('playwright-core');
const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const port = arg('--port', '41799');
const max = Number(arg('--max', '20'));

const app = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
let page;
for (const c of app.contexts()) for (const q of c.pages()) {
  const u = q.url();
  if (/overlay|pet|float|about:blank|devtools/.test(u)) continue;
  if (/:51[89]0\//.test(u) || /^file:/.test(u)) page = q;
}

const audit = () => {
  const box = document.querySelector('.atl-composer__box')?.getBoundingClientRect();
  if (!box) return { err: 'no composer' };
  const out = [];
  const rows = document.querySelectorAll('.atl-feed > .atl-row-clamp, .atl-feed__virtual-item > .atl-row-clamp');
  for (const r of rows) {
    const rr = r.getBoundingClientRect();
    if (rr.height < 2) continue;
    const cs = getComputedStyle(r);
    const left = rr.left + parseFloat(cs.paddingLeft);
    const right = rr.right - parseFloat(cs.paddingRight);
    /* 行里实际画出来的最宽子元素 (超出内容区才算撑宽) */
    let widest = null; let wR = right;
    /* 只算看得见的部分: 往上找到行为止, 有裁剪 (overflow 不是 visible) 的祖先就按它的右边截 */
    const visibleRight = (el, b) => {
      let right = b.right;
      for (let a = el.parentElement; a && a !== r.parentElement; a = a.parentElement) {
        const s = getComputedStyle(a);
        if (s.overflowX !== 'visible' || s.overflow === 'hidden' || s.contain.includes('paint')) right = Math.min(right, a.getBoundingClientRect().right);
      }
      return right;
    };
    for (const el of r.querySelectorAll('*')) {
      const b0 = el.getBoundingClientRect();
      if (b0.width < 40 || b0.height < 4) continue;
      if (el.closest('svg') && el.tagName.toLowerCase() !== 'svg') continue;
      const b = { left: b0.left, right: visibleRight(el, b0) };
      if (b.right > wR + 2 || b.left < left - 2) { wR = Math.max(wR, b.right); widest = el; }
    }
    const dl = Math.round(left - box.left), dr = Math.round(right - box.right);
    const over = widest ? Math.round(wR - box.right) : 0;
    if (Math.abs(dl) > 2 || Math.abs(dr) > 2 || over > 2) {
      out.push({
        virtual: r.parentElement.classList.contains('atl-feed__virtual-item'),
        wide: r.hasAttribute('data-atl-wide-content'),
        dl, dr, over,
        cls: (r.firstElementChild?.className || '').toString().slice(0, 50),
        culprit: widest ? `${widest.tagName.toLowerCase()}.${(widest.className || '').toString().split(' ').slice(0, 2).join('.')}` : '',
      });
    }
  }
  return { rows: rows.length, bad: out };
};

/* --titles "标题1,标题2": 按标题点开 (项目下面那些会话不在顶部列表里); 不给就按侧栏顺序 */
const titles = arg('--titles', '');
const names = titles
  ? titles.split(',')
  : await page.evaluate(() => [...document.querySelectorAll('.neox-sidebar [data-session-id], .neox-sidebar .sidebar-session-row, .neox-sidebar li[role=button]')].filter((e) => e.offsetParent).map((e) => e.textContent.trim().slice(0, 24)));
let total = 0;
for (let i = 0; i < Math.min(max, names.length); i++) {
  if (titles && names[i].startsWith('session-')) {
    /* 按会话 id 打开 (不在侧栏可见范围里的长会话) */
    await page.evaluate((id) => window.dispatchEvent(new CustomEvent('neox:select-session', { detail: { sessionId: id } })), names[i]);
  } else if (titles) {
    await page.getByText(names[i], { exact: false }).locator('visible=true').first().click().catch(() => {});
  } else {
    await page.evaluate((n) => { const r = [...document.querySelectorAll('.neox-sidebar [data-session-id], .neox-sidebar .sidebar-session-row, .neox-sidebar li[role=button]')].filter((e) => e.offsetParent); r[n]?.click(); }, i);
  }
  await page.waitForTimeout(1500);
  /* 从顶滚到底, 每屏审一次 (虚拟列表只渲染可见的那几行) */
  const seen = new Map();
  let rowsMax = 0;
  for (let step = 0; step < 40; step++) {
    const res = await page.evaluate(audit);
    rowsMax = Math.max(rowsMax, res.rows || 0);
    for (const b of res.bad || []) seen.set(`${b.cls}|${b.culprit}|${b.dl}|${b.dr}`, b);
    const more = await page.evaluate((first) => {
      const sc = document.querySelector('.atl-feed')?.closest('.atl-scroll, [class*=scroller], .atl-feed-shell') || document.querySelector('.atl-feed')?.parentElement;
      let s = document.querySelector('.atl-feed'); while (s && !(s.scrollHeight > s.clientHeight + 10 && getComputedStyle(s).overflowY !== 'visible')) s = s.parentElement;
      if (!s) return false;
      if (first) { s.scrollTop = 0; return true; }
      const before = s.scrollTop; s.scrollTop += s.clientHeight * 0.8; return s.scrollTop > before + 4;
    }, step === 0);
    await page.waitForTimeout(220);
    if (!more && step > 0) break;
  }
  total += seen.size;
  console.log(`${names[i].padEnd(24)} 行≈${rowsMax}  ${seen.size ? '不齐 ' + seen.size : 'OK'}`);
  for (const b of seen.values()) console.log(`    ${b.virtual ? '[虚拟] ' : ''}${b.wide ? '[宽内容] ' : ''}左差 ${b.dl} 右差 ${b.dr}${b.over ? ` 超出 ${b.over}` : ''}  ${b.cls}  ← ${b.culprit}`);
}
console.log(total ? `共 ${total} 处不齐` : '全部对齐');
await app.close().catch(() => {});
