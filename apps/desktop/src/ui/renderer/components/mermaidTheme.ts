
type RGB = [number, number, number];

let mermaidPromise: Promise<any> | null = null;
let lastKey = '';

/** 让浏览器把 token (可能是 var / color-mix 链) 算成具体颜色, 再读出 rgb */
function resolveToken(name: string, fallback: string): RGB {
  const probe = document.createElement('span');
  probe.style.cssText = `position:absolute;visibility:hidden;color:var(${name}, ${fallback})`;
  document.body.appendChild(probe);
  const raw = getComputedStyle(probe).color;
  probe.remove();
  return parseColor(raw) ?? parseColor(fallback) ?? [128, 128, 128];
}

function parseColor(raw: string): RGB | null {
  const rgb = raw.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i);
  if (rgb) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
  /* color-mix 的计算值是 color(srgb r g b) —— 0..1 */
  const srgb = raw.match(/color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)/i);
  if (srgb) return [Number(srgb[1]) * 255, Number(srgb[2]) * 255, Number(srgb[3]) * 255];
  const hex = raw.match(/^#([0-9a-f]{6})$/i);
  if (hex) return [0, 2, 4].map((i) => parseInt(hex[1].slice(i, i + 2), 16)) as RGB;
  return null;
}

/** base 上叠 t 比例的 over —— 半透明 token 在画布上的实际观感 */
function mix(base: RGB, over: RGB, t: number): string {
  const c = base.map((b, i) => Math.round(b + (over[i] - b) * t));
  return `#${c.map((v) => Math.max(0, Math.min(255, v)).toString(16).padStart(2, '0')).join('')}`;
}

function themeVariables(isDark: boolean): Record<string, string | boolean> {
  const canvas = resolveToken('--neox-bg-canvas', isDark ? '#1c1c1e' : '#ffffff');
  const fg = resolveToken('--neox-fg-primary', isDark ? '#e5e5e1' : '#1d1d1f');
  const accent = resolveToken('--neox-primary-500', '#7c5cff');
  /* 图卡片底 = .md-mermaid 的 2.5% 底色 (markdown-message.css); 节点是卡片上的白块 (暗色下稍亮一档),
   * 跟 timeline 里「浅灰面板 + 白卡片」同一个层次。连线标签底必须等于图卡片底, 否则每个标签一块白补丁。 */
  /* 11-19 起图不再套灰底卡片, 直接画在正文底上 (markdown-message.css .md-mermaid), 所以面板色 = 画布色 */
  const panel = mix(canvas, fg, 0);
  const node = mix(canvas, fg, isDark ? 0.08 : 0);
  const border = mix(canvas, fg, isDark ? 0.22 : 0.14);
  return {
    darkMode: isDark,
    fontFamily: getComputedStyle(document.body).fontFamily,
    fontSize: '13px',
    background: panel,
    primaryColor: node,
    primaryBorderColor: border,
    primaryTextColor: mix(canvas, fg, 1),
    secondaryColor: mix(canvas, accent, isDark ? 0.18 : 0.1),
    secondaryBorderColor: mix(canvas, accent, 0.4),
    secondaryTextColor: mix(canvas, fg, 1),
    tertiaryColor: mix(canvas, fg, 0.025),
    tertiaryBorderColor: border,
    tertiaryTextColor: mix(canvas, fg, 1),
    lineColor: mix(canvas, fg, 0.42),
    textColor: mix(canvas, fg, 0.85),
    mainBkg: node,
    nodeBorder: border,
    clusterBkg: mix(canvas, fg, 0.025),
    clusterBorder: border,
    edgeLabelBackground: panel,
    titleColor: mix(canvas, fg, 1),
    noteBkgColor: mix(canvas, accent, isDark ? 0.16 : 0.08),
    noteBorderColor: mix(canvas, accent, 0.35),
    noteTextColor: mix(canvas, fg, 1),
    actorBkg: node,
    actorBorder: border,
    actorTextColor: mix(canvas, fg, 1),
    signalColor: mix(canvas, fg, 0.6),
    signalTextColor: mix(canvas, fg, 0.85),
    labelBoxBkgColor: node,
    labelBoxBorderColor: border,
  };
}

function diagramCSS(_isDark: boolean): string {
  /* 11-19 定的仍然算: 不加投影、不套卡 (Codex 那样画在正文上) —— 这里只收线粗和圆角 */
  return `
    .node rect, .node polygon, .node circle, .node path, .actor, rect.actor, .mindmap-node rect, .mindmap-node path {
      stroke-width: 0.75px !important;
    }
    .node rect, rect.actor, .labelBox { rx: 8px; ry: 8px; }
    .flowchart-link, .edgePath .path, .relation, .messageLine0, .messageLine1, .actor-line { stroke-width: 1.25px !important; }
    .actor-line { stroke-dasharray: 2 4; opacity: .55; }
    .edgeLabel, .edgeLabel p, .edgeLabel span { font-size: 12px; }
    .cluster rect { rx: 12px; ry: 12px; stroke-dasharray: 3 3; }
    .mindmap-edges path, .mindmap-edges line { stroke-width: 1.5px !important; opacity: .7; }
    .section-root circle, .section-root rect { filter: none; }
  `;
}

export function mindmapToMermaid(src: string): string {
  const text = src.replace(/\r/g, '').trim();
  if (/^mindmap\b/.test(text)) return text;
  const out: string[] = ['mindmap'];
  let headingDepth = 0;
  const clean = (s: string) => s.replace(/[()[\]{}]/g, ' ').replace(/\s+/g, ' ').trim();
  let rooted = false;
  for (const raw of text.split('\n')) {
    if (!raw.trim()) continue;
    const h = raw.match(/^(#{1,6})\s+(.*)$/);
    if (h) {
      headingDepth = h[1].length;
      const label = clean(h[2]);
      if (!rooted) { out.push(`  root((${label}))`); rooted = true; continue; }
      out.push(`${'  '.repeat(headingDepth)}${label}`);
      continue;
    }
    const li = raw.match(/^(\s*)[-*+]\s+(.*)$/) || raw.match(/^(\s*)\d+[.)]\s+(.*)$/);
    if (li) {
      if (!rooted) { out.push(`  root((${clean(li[2])}))`); rooted = true; headingDepth = 1; continue; }
      const listDepth = Math.floor(li[1].replace(/\t/g, '  ').length / 2);
      out.push(`${'  '.repeat(Math.max(1, headingDepth) + 1 + listDepth)}${clean(li[2])}`);
    }
  }
  return out.join('\n');
}

/**
 * 渲染一张 mermaid 图, 不管成败都把 mermaid 挂在 <body> 上的临时节点 (#d<id> / #i<id> / #<id>) 清掉。
 * 所有渲染路径都走这里, 不直接调 mermaid.render。
 */
export async function renderMermaid(mermaid: any, id: string, source: string): Promise<{ svg: string }> {
  try {
    return await mermaid.render(id, source);
  } finally {
    for (const sel of [`d${id}`, `i${id}`, id]) {
      const el = document.getElementById(sel);
      if (el && el.parentElement === document.body) el.remove();
    }
  }
}

/** 唯一入口: 拿一个已按当前主题 initialize 好的 mermaid */
export async function getNeoxMermaid(isDark: boolean): Promise<any> {
  if (!mermaidPromise) mermaidPromise = import('mermaid').then((m) => m.default);
  const mermaid = await mermaidPromise;
  const vars = themeVariables(isDark);
  const key = JSON.stringify(vars);
  if (key !== lastKey) {
    mermaid.initialize({
      startOnLoad: false,
      suppressErrorRendering: true,
      securityLevel: 'strict',
      theme: 'base',
      themeVariables: vars,
      fontFamily: vars.fontFamily,
      /* 12-11: 节点内留白 14 → 9、层距 44 → 34 —— 竖排流程图原来一节点 60 高, 一张图占满一屏 */
      flowchart: { curve: 'basis', padding: 9, nodeSpacing: 30, rankSpacing: 34, htmlLabels: true, diagramPadding: 6, wrappingWidth: 180 } as any,
      /* 时序图参与者原来 150×65 大方块、字 16 —— 收成 110×36、字 13, 消息字 12.5 */
      sequence: { actorMargin: 48, width: 110, height: 36, boxMargin: 8, messageMargin: 30, mirrorActors: false, actorFontSize: 13, messageFontSize: 12.5, noteFontSize: 12, messageFontWeight: 400, noteFontWeight: 400 } as any,
      mindmap: { padding: 14 } as any,
      themeCSS: diagramCSS(isDark),
    });
    lastKey = key;
  }
  return mermaid;
}

export function normalizeMermaidSource(code: string): string {
  return code
    /* ① subgraph海外用户 → subgraph 海外用户 */
    .replace(/^(\s*)subgraph(?=[^\s\x00-\x7F])/gm, '$1subgraph ')
    /* ② subgraph 海外用户 → subgraph "海外用户" (仅当裸标题含非 ASCII 且没带方括号) */
    .replace(/^(\s*)subgraph[ \t]+(?!["'])([^\n\[]*[^\x00-\x7F][^\n\[]*)$/gm,
      (_m, indent: string, title: string) => `${indent}subgraph "${title.trim()}"`)
    /* ③ 节点标签里的反斜杠 / 断掉的形状语法 → 加引号包成矩形 (见上面说明) */
    .replace(/(\b[A-Za-z_][\w-]*)\[([^\[\]\n]+)\]/g, (m: string, id: string, inner: string) => {
      const t = inner.trim();
      if (t.startsWith('"')) return m;                       // 已带引号
      if (/^[\\/]/.test(t) && /[\\/]$/.test(t)) return m;    // A[\text\] / A[/text/] 等**故意**的形状
      const risky = inner.includes('\\') || /^\//.test(t);    // 反斜杠, 或开头就断的形状语法
      if (!risky) return m;
      return `${id}["${inner.replace(/"/g, '#quot;')}"]`;
    });
}
