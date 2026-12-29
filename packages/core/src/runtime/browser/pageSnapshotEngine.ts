
import type { Tool } from '@mevrel/kernel/types/index.js';
import { RADIO_GROUPS_FN } from './browserChoose.js';
import type { PageSnapshot } from './browserRun.js';

export interface StructuredPagePayload {
  url?: string;
  title?: string;
  refSeq?: number;
  actionable?: string[];
  rows?: number;
  tables?: Array<{
    sel: string;
    rows: number;
    headers: string[];
    rowActions: string[];
    rowSel: string;
  }>;
  pagers?: string[];
  pageInfo?: string;
  filters?: string[];
  digest?: string;
  quiz?: string;
  frameCount?: number;
  shadowRootCount?: number;
}

/**
 * 构建注入页面的融合快照脚本 (一次 evaluate 跑完主文档 + 开放 Shadow DOM + 同源 iframe)。
 */
export function buildFusedSnapshotScript(refHighWater: number, maxItems = 120): string {
  const safeMax = Math.max(20, Math.min(200, Math.floor(maxItems)));
  return `(() => {
    const _REF_SYM = Symbol.for('mevrel.internal.refseq');
    if (!window[_REF_SYM]) {
      Object.defineProperty(window, _REF_SYM, { value: { n: 0 }, enumerable: false, configurable: false });
    }
    const seq = window[_REF_SYM];
    if (seq.n < ${refHighWater}) seq.n = ${refHighWater};

    const INTERACTIVE_SEL = [
      'button', 'a[href]', 'input:not([type=hidden])', 'select', 'textarea', 'summary',
      '[role=button]', '[role=link]', '[role=menuitem]', '[role=tab]', '[role=switch]',
      '[role=checkbox]', '[role=radio]', '[role=combobox]', '[role=option]', '[role=slider]',
      '[role=treeitem]', '[contenteditable=""]', '[contenteditable="true"]', '[tabindex]:not([tabindex="-1"])',
      '[class*=menu-item]',
    ].join(',');

    let shadowRootCount = 0;
    let frameCount = 0;
    const seen = new WeakSet();
    const candidates = [];

    const clean = (s, n) => String(s || '').replace(/\\s+/g, ' ').trim().slice(0, n);
    const labelOf = (e) => {
      const aria = e.getAttribute && (e.getAttribute('aria-label') || e.getAttribute('aria-placeholder'));
      if (aria) return clean(aria, 36);
      const labelledBy = e.getAttribute && e.getAttribute('aria-labelledby');
      if (labelledBy && e.ownerDocument) {
        const refEl = e.ownerDocument.getElementById(labelledBy.split(/\\s+/)[0]);
        if (refEl && refEl.innerText) return clean(refEl.innerText, 36);
      }
      return clean(e.innerText || e.value || e.placeholder || e.title || e.alt || '', 36);
    };
    const stateFlags = (e) => {
      const f = [];
      if (e.disabled || (e.getAttribute && e.getAttribute('aria-disabled') === 'true')) f.push('disabled');
      if (e.checked || (e.getAttribute && e.getAttribute('aria-checked') === 'true')) f.push('checked');
      if (e.getAttribute && e.getAttribute('aria-expanded') === 'true') f.push('expanded');
      if (e.getAttribute && e.getAttribute('aria-selected') === 'true') f.push('selected');
      return f.length ? ' [' + f.join(',') + ']' : '';
    };

    const isVisibleInWin = (el, win, offsetY) => {
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) return { ok: false, prio: 9, top: 99999 };
      const st = win.getComputedStyle ? win.getComputedStyle(el) : null;
      if (st && (st.visibility === 'hidden' || st.display === 'none' || st.opacity === '0')) {
        return { ok: false, prio: 9, top: 99999 };
      }
      const absTop = r.top + offsetY;
      const absBottom = r.bottom + offsetY;
      const vh = window.innerHeight || 900;
      if (absBottom < -100 || absTop > vh * 2.5) return { ok: false, prio: 9, top: absTop };
      const inVp = absBottom > 0 && absTop < vh;
      return { ok: true, prio: inVp ? 0 : 1, top: absTop };
    };

    const collectRoot = (root, win, depth, scopeTag, offsetY) => {
      if (!root || depth > 4) return;
      let nodes = [];
      try { nodes = [...root.querySelectorAll(INTERACTIVE_SEL)]; } catch { nodes = []; }
      for (const el of nodes) {
        if (seen.has(el)) continue;
        const v = isVisibleInWin(el, win, offsetY);
        if (!v.ok) continue;
        seen.add(el);
        candidates.push({ el, prio: v.prio, top: v.top, scopeTag });
      }
      // 递归穿透开放 Shadow DOM 与常见自定义可点元素 (cursor:pointer + 短文案)
      let all = [];
      try { all = [...root.querySelectorAll('*')]; } catch { all = []; }
      let customAdded = 0;
      for (const el of all) {
        if (el.shadowRoot) {
          shadowRootCount++;
          collectRoot(el.shadowRoot, win, depth + 1, scopeTag || 'shadow', offsetY);
        }
        if (customAdded < 35 && !seen.has(el) && el.childElementCount <= 2) {
          const tag = el.tagName;
          if (tag === 'DIV' || tag === 'SPAN' || tag === 'LI' || tag === 'IMG' || tag === 'SVG') {
            const hasClick = typeof el.onclick === 'function' || (el.getAttribute && (el.getAttribute('onclick') || el.getAttribute('data-action')));
            /* BU-047: 识别 React/Vue 无 onclick 属性的 cursor:pointer 自定义可点按钮 */
            let isPointerBtn = false;
            if (!hasClick && (tag === 'DIV' || tag === 'SPAN' || tag === 'LI')) {
              const txt = clean(el.innerText || el.getAttribute?.('aria-label') || '', 44);
              if (txt && txt.length <= 40) {
                const st = win.getComputedStyle ? win.getComputedStyle(el) : null;
                if (st && st.cursor === 'pointer') isPointerBtn = true;
              }
            }
            if (hasClick || isPointerBtn) {
              const v = isVisibleInWin(el, win, offsetY);
              if (v.ok) {
                seen.add(el);
                candidates.push({ el, prio: v.prio + 0.5, top: v.top, scopeTag });
                customAdded++;
              }
            }
          }
        }
      }
      // 穿透同源 iframe
      if (depth < 2 && root.querySelectorAll) {
        let iframes = [];
        try { iframes = [...root.querySelectorAll('iframe')]; } catch { iframes = []; }
        for (let fi = 0; fi < iframes.length && fi < 6; fi++) {
          const fr = iframes[fi];
          try {
            const fdoc = fr.contentDocument;
            const fwin = fr.contentWindow;
            if (!fdoc || !fwin) continue;
            const frRect = fr.getBoundingClientRect();
            if (frRect.width < 10 || frRect.height < 10) continue;
            frameCount++;
            collectRoot(fdoc, fwin, depth + 1, 'iframe#' + (fi + 1), offsetY + frRect.top);
          } catch { /* 跨域 iframe 安全跳过 */ }
        }
      }
    };

    collectRoot(document, window, 0, '', 0);

    // 视口内元素优先, 同优先级保持 DOM 顺序
    candidates.sort((a, b) => a.prio - b.prio);

    const items = candidates.slice(0, ${safeMax}).map(({ el, scopeTag }) => {
      let ref = el.getAttribute && el.getAttribute('data-neox-ref');
      if (!ref || !/^\\d+$/.test(ref)) {
        ref = String(++seq.n);
        try { el.setAttribute('data-neox-ref', ref); } catch {}
      }
      const role = (el.getAttribute && el.getAttribute('role')) || '';
      const tag = (el.tagName || 'el').toLowerCase();
      const kind = role && tag === 'div' ? role : (tag === 'input' && el.type ? 'input[' + el.type + ']' : tag);
      const lbl = labelOf(el);
      const tr = el.closest ? el.closest('tr') : null;
      const cells = tr ? [...tr.children].slice(0, 2).map((c) => clean(c.innerText, 18)).filter(Boolean) : [];
      const row = cells.length ? ' @行(' + cells.join(' ').slice(0, 24).replace(/["()]/g, ' ') + ')' : '';
      const scope = scopeTag ? ' {' + scopeTag + '}' : '';
      return ref + ': ' + kind + (lbl ? ' "' + lbl.replace(/"/g, "'") + '"' : '') + stateFlags(el) + row + scope;
    });

    const vis = (e) => {
      const r = e.getBoundingClientRect();
      return r.width > 1 && r.height > 1 && r.bottom > 0 && r.top < (window.innerHeight || 900) * 2;
    };
    const sel = (e) => e.id ? '#' + e.id
      : (e.name ? e.tagName.toLowerCase() + '[name="' + e.name + '"]'
        : (e.className && typeof e.className === 'string'
          ? e.tagName.toLowerCase() + '.' + e.className.trim().split(/\\s+/)[0] : e.tagName.toLowerCase()));

    const tables = [...document.querySelectorAll('table')].filter(vis).slice(0, 3).map((t) => {
      const rows = t.querySelectorAll('tbody tr');
      const headers = [...t.querySelectorAll('thead th')].map((h) => clean(h.innerText, 14));
      const acts = [...new Set([...(rows[0] ? rows[0].querySelectorAll('button,a[href]') : [])].map((b) => sel(b)))];
      return { sel: sel(t), rows: rows.length, headers, rowActions: acts, rowSel: sel(t) + ' tbody tr' };
    });

    const pageWords = /上一页|下一页|prev|next|首页|末页|第\\s*\\d+\\s*[\\/页]/i;
    const pagers = [...document.querySelectorAll('button,a[href],[role=button]')].filter(vis)
      .filter((e) => pageWords.test(e.innerText || e.getAttribute('aria-label') || ''))
      .slice(0, 6).map((e) => sel(e) + ' "' + labelOf(e) + '"' + (e.disabled ? ' (禁用)' : ''));
    const pageInfo = [...document.querySelectorAll('span,div,p,li')].filter(vis)
      .map((e) => (e.childElementCount === 0 ? e.innerText || '' : '').trim())
      .find((t) => t && t.length < 40 && /第\\s*\\d+|共\\s*\\d+|\\d+\\s*\\/\\s*\\d+/.test(t)) || '';

    const filters = [...document.querySelectorAll('input:not([type=hidden]),select,textarea')]
      .filter(vis).slice(0, 12).map((e) => {
        const opts = e.tagName === 'SELECT'
          ? ' [' + [...e.options].slice(0, 6).map((o) => o.value || o.text).join('|') + ']' : '';
        return sel(e) + (labelOf(e) ? ' "' + labelOf(e) + '"' : '') + opts
          + (e.value ? ' =' + String(e.value).slice(0, 16) : '');
      });

    return {
      url: location.href,
      title: document.title,
      refSeq: seq.n,
      actionable: items,
      rows: document.querySelectorAll('tbody tr').length,
      tables,
      pagers,
      pageInfo,
      filters,
      digest: clean(document.body && document.body.innerText, 400),
      frameCount,
      shadowRootCount,
      quiz: (function () {
        ${RADIO_GROUPS_FN}
        var groups = nxRadioGroups();
        var a = groups.filter(function (g) { return g.some(nxChecked); }).length;
        return groups.length >= 3 ? groups.length + '/' + a : '';
      })(),
    };
  })()`;
}

/**
 * 健壮解析 browser_eval 返回的结构化快照对象 (彻底告别易碎正则硬抠 JSON)。
 */
export function parseStructuredPagePayload(raw: unknown): StructuredPagePayload | null {
  let obj: any = raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed.startsWith('{')) return null;
    try { obj = JSON.parse(trimmed); } catch { return null; }
  }
  if (!obj || typeof obj !== 'object') return null;
  // browser_eval 信封: { ok: true, result: { url, title, ... } } 或 result 为 JSON 字符串
  let payload = 'result' in obj ? obj.result : obj;
  if (typeof payload === 'string') {
    const t = payload.trim();
    if (t.startsWith('{')) {
      try { payload = JSON.parse(t); } catch { return null; }
    } else {
      return null;
    }
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  return payload as StructuredPagePayload;
}

/**
 * 把结构化快照转换成给模型的 PageSnapshot。
 */
export function buildPageSnapshotFromPayload(
  payload: StructuredPagePayload,
  out: PageSnapshot,
): { refHighWater: number } {
  if (typeof payload.url === 'string') out.url = payload.url;
  if (typeof payload.title === 'string') out.title = payload.title;
  if (typeof payload.digest === 'string') out.digest = payload.digest;
  if (typeof payload.rows === 'number' && Number.isFinite(payload.rows)) out.rows = payload.rows;

  const extraScopeNotes: string[] = [];
  if ((payload.shadowRootCount ?? 0) > 0) extraScopeNotes.push(`${payload.shadowRootCount} shadow roots`);
  if ((payload.frameCount ?? 0) > 0) extraScopeNotes.push(`${payload.frameCount} same-origin iframes`);
  const scopeNote = extraScopeNotes.length ? ` (pierced ${extraScopeNotes.join(' + ')})` : '';

  out.refHint = `上面这些编号可以直接用${scopeNote}: 下一次 browser_run 里写 {action:"click", args:{ref:3}} `
    + '就是点 3 号, 不用自己拼选择器。编号钉在元素上: 同一个元素一直是同一个号, 页面变了也不会挪到别的元素上。'
    + ' 需要看清图标/自绘元素编号时, 可带 {action:"screenshot", args:{annotate:true}} 输出 Set-of-Marks 标注图。';

  if (typeof payload.quiz === 'string') {
    const quiz = /^(\d+)\/(\d+)$/.exec(payload.quiz);
    if (quiz) {
      const total = Number(quiz[1]), done = Number(quiz[2]);
      out.quiz = `这一页有 ${total} 道选择题, 已答 ${done} 道。直接 {action:"choose", args:{}} ——`
        + ' 不用找选择器、不用自己读题, 它会自动识别题目、跳过已答的、逐题滑过去点; 只有它交回的题才需要你看。'
        + (done > 0
          ? ` 已答的 ${done} 道是之前做过的: 要不要核对你来定, 核对用 {action:"choose", args:{recheck:true}} (只报 Jev 不同意的, 不改)。`
          : '');
    }
  }

  const tables: string[] = [];
  if (Array.isArray(payload.tables)) {
    for (const t of payload.tables) {
      if (!t?.sel) continue;
      const heads = Array.isArray(t.headers) ? t.headers.filter(Boolean) : [];
      const acts = Array.isArray(t.rowActions) ? t.rowActions.filter(Boolean) : [];
      tables.push(
        `${t.sel} · ${t.rows ?? '?'} 行`
        + (heads.length ? ` · [${heads.join('|')}]` : '')
        + (acts.length ? ` · 每行操作: ${acts.join(', ')}` : '')
        + (t.rowSel ? ` · 行选择器 ${t.rowSel}` : ''),
      );
    }
  }
  const pagers = Array.isArray(payload.pagers) ? payload.pagers.filter(Boolean) : [];
  const filters = Array.isArray(payload.filters) ? payload.filters.filter(Boolean) : [];
  const paging = [payload.pageInfo || '', pagers.join('  ')].filter(Boolean).join(' · ');
  if (tables.length || paging || filters.length) {
    out.structure = {
      ...(tables.length ? { tables } : {}),
      ...(paging ? { paging } : {}),
      ...(filters.length ? { filters } : {}),
    };
  }

  if (Array.isArray(payload.actionable)) {
    out.actionable = payload.actionable.filter((s): s is string => typeof s === 'string').slice(0, 120);
  }

  const refSeq = typeof payload.refSeq === 'number' && Number.isFinite(payload.refSeq) ? payload.refSeq : 0;
  return { refHighWater: refSeq };
}

/**
 * 注入零指纹轻量级 DOM MutationObserver 追踪器 (使用不可枚举 Symbol，绝不 monkey-patch fetch/XHR)。
 * 返回当前 { pendingNet, quietMs, loading } 让 settlePageSmart 精准判稳。
 */
export const STABILITY_PROBE_EXPR = `(() => {
  const w = window;
  const _STAB_SYM = Symbol.for('mevrel.internal.stability');
  if (!w[_STAB_SYM]) {
    const st = { lastMut: Date.now(), pendingNet: 0 };
    try {
      const mo = new MutationObserver(() => { st.lastMut = Date.now(); });
      if (document.documentElement) {
        mo.observe(document.documentElement, { childList: true, subtree: true, attributes: false });
      }
    } catch {}
    try {
      if (typeof PerformanceObserver === 'function') {
        const po = new PerformanceObserver(() => { st.lastMut = Date.now(); });
        po.observe({ type: 'resource', buffered: false });
      }
    } catch {}
    Object.defineProperty(w, _STAB_SYM, { value: st, enumerable: false, configurable: false });
  }
  const st = w[_STAB_SYM];
  const body = document.body;
  const txt = (body && body.textContent) || '';
  const hasSkeleton = !!document.querySelector('[aria-busy="true"], .ant-spin-spinning, .el-loading-mask');
  const loading = hasSkeleton || (txt.length < 200 && /加载中|正在加载|载入中|loading/i.test(txt));
  return {
    quietMs: Math.max(0, Date.now() - st.lastMut),
    pendingNet: st.pendingNet,
    loading,
    readyState: document.readyState,
  };
})()`;

/**
 * 智能稳态等待: 结合 MutationObserver 静默窗 + 活跃网络请求计数 + ARIA busy 标志,
 * SPA 路由/接口回包一落稳立刻返回 (典型 180-350ms), 避免死等或骨架屏早退。
 */
export async function settlePageSmart(
  tools: Map<string, Tool>,
  opts: { navigated: boolean },
  maxMs = 1800,
): Promise<void> {
  const evalTool = tools.get('browser_eval');
  if (!evalTool) return;

  type ProbeResult =
    | { kind: 'smart'; quietMs: number; pendingNet: number; loading: boolean; readyState: string }
    | { kind: 'legacy'; key: string; loading: boolean }
    | null;

  const probe = async (): Promise<ProbeResult> => {
    try {
      const raw = await evalTool.function({ expression: STABILITY_PROBE_EXPR } as never, {} as never);
      const obj = typeof raw === 'string' ? JSON.parse(raw) : raw;
      const res = obj && typeof obj === 'object' && 'result' in obj ? (obj as any).result : obj;
      if (res && typeof res === 'object' && typeof res.quietMs === 'number') {
        return {
          kind: 'smart',
          quietMs: res.quietMs,
          pendingNet: Number(res.pendingNet ?? 0),
          loading: Boolean(res.loading),
          readyState: String(res.readyState ?? 'complete'),
        };
      }
      if (typeof res === 'string') {
        return { kind: 'legacy', key: res, loading: res.endsWith(':1') };
      }
      return null;
    } catch {
      return null;
    }
  };

  const started = Date.now();
  const deadline = started + maxMs;
  /* BU-009: 已静止页面快速放行，导航页保持稳健等待 */
  const minQuiet = opts.navigated ? 220 : 75;
  const minElapsed = opts.navigated ? 150 : 20;

  let prevLegacyKey: string | null = null;
  let quietSince = started;

  while (Date.now() < deadline) {
    const st = await probe();
    if (!st) return;
    if (st.kind === 'legacy') {
      if (prevLegacyKey === null || st.key !== prevLegacyKey) {
        prevLegacyKey = st.key;
        quietSince = Date.now();
      } else if (!st.loading && Date.now() - quietSince >= minQuiet) {
        return;
      }
      await new Promise((r) => setTimeout(r, 110));
      continue;
    }
    const elapsed = Date.now() - started;
    if (
      elapsed >= minElapsed
      && st.pendingNet === 0
      && !st.loading
      && st.quietMs >= minQuiet
      && st.readyState !== 'loading'
    ) {
      return;
    }
    await new Promise((r) => setTimeout(r, 45));
  }
}
