import { hierarchy, tree, type HierarchyPointNode } from 'd3-hierarchy';

type MNode = { text: string; children: MNode[] };

/* 8 个柔和色, 按一级分支轮换 (浅色 / 深色都能读) */
const PALETTE = ['#4f7cff', '#8b5cf6', '#10a37f', '#e08a00', '#e5484d', '#0ea5e9', '#d6409f', '#2f9e44'];

/** mermaid mindmap 源码 → 树。认缩进; 形状记号 ((x)) [x] (x) {{x}} ))x(( )x( 都剥掉; ::icon / 空行跳过 */
export function parseMermaidMindmap(src: string): MNode | null {
  const lines = src.replace(/\r/g, '').split('\n').filter((l) => l.trim() && !/^\s*mindmap\s*$/.test(l) && !/^\s*::/.test(l) && !/^\s*%%/.test(l));
  if (!lines.length) return null;
  const clean = (s: string) => {
    let t = s.trim();
    const m = t.match(/^[\w-]*\s*(\(\(|\)\)|\{\{|\(|\[|\))([\s\S]*?)(\)\)|\(\(|\}\}|\)|\]|\()$/);
    if (m) t = m[2];
    return t.replace(/^["'`]|["'`]$/g, '').replace(/\*\*/g, '').trim();
  };
  const stack: Array<{ indent: number; node: MNode }> = [];
  let root: MNode | null = null;
  for (const raw of lines) {
    const indent = raw.replace(/\t/g, '  ').match(/^\s*/)![0].length;
    const node: MNode = { text: clean(raw), children: [] };
    if (!node.text) continue;
    if (!root) { root = node; stack.push({ indent, node }); continue; }
    while (stack.length > 1 && stack[stack.length - 1].indent >= indent) stack.pop();
    stack[stack.length - 1].node.children.push(node);
    stack.push({ indent, node });
  }
  return root;
}

let _ctx: CanvasRenderingContext2D | null = null;
function textWidth(text: string, size: number, weight: number): number {
  try {
    if (!_ctx) _ctx = document.createElement('canvas').getContext('2d');
    if (_ctx) {
      const fam = getComputedStyle(document.body).fontFamily || 'system-ui, sans-serif';
      _ctx.font = `${weight} ${size}px ${fam}`;
      return _ctx.measureText(text).width;
    }
  } catch { /* 量不了就估 */ }
  return [...text].reduce((w, ch) => w + (/[⺀-￿]/.test(ch) ? size : size * 0.56), 0);
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

type Box = { w: number; h: number; fs: number; fw: number; padX: number };
function boxOf(depth: number, text: string): Box {
  if (depth === 0) { const fs = 15, fw = 600, padX = 18; return { w: textWidth(text, fs, fw) + padX * 2, h: 40, fs, fw, padX }; }
  if (depth === 1) { const fs = 13.5, fw = 600, padX = 13; return { w: textWidth(text, fs, fw) + padX * 2, h: 30, fs, fw, padX }; }
  const fs = 13, fw = 400, padX = 2;
  return { w: textWidth(text, fs, fw) + padX * 2, h: 24, fs, fw, padX };
}

/** 树 → SVG 字符串 (横向, 根居中左右分) */
export function renderMindmapSvg(rootNode: MNode, isDark: boolean): string {
  const ROW = 34;            // 叶子之间的竖向节距
  const GAP = 34;            // 父右缘到子左缘的水平间距
  const kids = rootNode.children;
  const leafCount = (n: MNode): number => (n.children.length ? n.children.reduce((s, c) => s + leafCount(c), 0) : 1);
  /* 左右均分: 按叶子数贪心, 先右后左 (阅读顺序从右上开始, 跟 XMind 一致) */
  const right: Array<{ n: MNode; i: number }> = [];
  const left: Array<{ n: MNode; i: number }> = [];
  let rw = 0, lw = 0;
  kids.forEach((n, i) => { const w = leafCount(n); if (kids.length <= 3 || rw <= lw) { right.push({ n, i }); rw += w; } else { left.push({ n, i }); lw += w; } });

  type P = { text: string; depth: number; color: string; box: Box; x: number; y: number; side: 1 | -1; parent?: P };
  const placed: P[] = [];
  const rootBox = boxOf(0, rootNode.text);
  const rootP: P = { text: rootNode.text, depth: 0, color: '', box: rootBox, x: 0, y: 0, side: 1 };
  placed.push(rootP);

  const layoutSide = (items: Array<{ n: MNode; i: number }>, side: 1 | -1) => {
    if (!items.length) return;
    const fake: MNode = { text: '', children: items.map((it) => it.n) };
    const h = hierarchy(fake, (d) => d.children);
    tree<MNode>().nodeSize([ROW, 1]).separation((a, b) => (a.parent === b.parent ? 1 : 1.35))(h);
    const pts = h.descendants() as HierarchyPointNode<MNode>[];
    const midY = (Math.min(...pts.map((p) => p.x)) + Math.max(...pts.map((p) => p.x))) / 2;
    const byNode = new Map<HierarchyPointNode<MNode>, P>();
    for (const p of pts) {
      if (p.depth === 0) { byNode.set(p, rootP); continue; }
      /* 所属一级分支 → 它在根下的原始序号决定颜色 (左右两侧颜色不撞) */
      const top = (p.depth === 1 ? p : p.ancestors().find((a) => a.depth === 1)) as HierarchyPointNode<MNode>;
      const branchIdx = items[h.children!.indexOf(top)]?.i ?? 0;
      const color = PALETTE[branchIdx % PALETTE.length];
      const parent = byNode.get(p.parent!)!;
      const box = boxOf(p.depth, p.data.text);
      const px = parent.depth === 0 ? side * rootBox.w / 2 : parent.x + side * parent.box.w;
      const node: P = { text: p.data.text, depth: p.depth, color, box, x: px + side * GAP, y: p.x - midY, side, parent };
      byNode.set(p, node);
      placed.push(node);
    }
  };
  layoutSide(right, 1);
  layoutSide(left, -1);

  /* 包围盒 (x 是节点靠父那一侧的边) */
  let minX = -rootBox.w / 2, maxX = rootBox.w / 2, minY = -rootBox.h / 2, maxY = rootBox.h / 2;
  for (const p of placed) {
    if (p.depth === 0) continue;
    const x1 = p.side === 1 ? p.x : p.x - p.box.w;
    minX = Math.min(minX, x1); maxX = Math.max(maxX, x1 + p.box.w);
    minY = Math.min(minY, p.y - p.box.h / 2); maxY = Math.max(maxY, p.y + p.box.h / 2);
  }
  const PAD = 16;
  const W = Math.ceil(maxX - minX + PAD * 2);
  const H = Math.ceil(maxY - minY + PAD * 2);
  const ox = -minX + PAD, oy = -minY + PAD;

  const fg = isDark ? '#ececec' : '#1d1d1f';
  const fg2 = isDark ? '#c9c9c9' : '#3d4350';
  const links: string[] = [];
  const nodes: string[] = [];
  for (const p of placed) {
    if (p.depth === 0) continue;
    const par = p.parent!;
    /* 起点: 根 = 胶囊左右缘中点; 一级 = 胶囊外缘中点; 更深 = 下划线外端 */
    const sx = par.depth === 0 ? p.side * rootBox.w / 2 : par.x + p.side * par.box.w;
    const sy = par.depth <= 1 ? par.y : par.y + par.box.h / 2 - 3;
    const ex = p.x;
    const ey = p.depth === 1 ? p.y : p.y + p.box.h / 2 - 3;
    const mx = (sx + ex) / 2;
    const sw = p.depth === 1 ? 2.4 : p.depth === 2 ? 1.7 : 1.3;
    links.push(`<path d="M${(sx + ox).toFixed(1)} ${(sy + oy).toFixed(1)} C${(mx + ox).toFixed(1)} ${(sy + oy).toFixed(1)}, ${(mx + ox).toFixed(1)} ${(ey + oy).toFixed(1)}, ${(ex + ox).toFixed(1)} ${(ey + oy).toFixed(1)}" fill="none" stroke="${p.color}" stroke-opacity="${p.depth === 1 ? 0.75 : 0.6}" stroke-width="${sw}" stroke-linecap="round"/>`);
    const x0 = (p.side === 1 ? p.x : p.x - p.box.w) + ox;
    const yc = p.y + oy;
    if (p.depth === 1) {
      nodes.push(`<rect x="${x0.toFixed(1)}" y="${(yc - p.box.h / 2).toFixed(1)}" width="${p.box.w.toFixed(1)}" height="${p.box.h}" rx="${p.box.h / 2}" fill="${p.color}" fill-opacity="${isDark ? 0.2 : 0.11}" stroke="${p.color}" stroke-opacity="0.45" stroke-width="1"/>`);
      nodes.push(`<text x="${(x0 + p.box.w / 2).toFixed(1)}" y="${yc.toFixed(1)}" text-anchor="middle" dominant-baseline="central" font-size="${p.box.fs}" font-weight="${p.box.fw}" fill="${isDark ? '#f2f2f2' : p.color}">${esc(p.text)}</text>`);
    } else {
      nodes.push(`<text x="${(x0 + p.box.padX).toFixed(1)}" y="${(yc - 2).toFixed(1)}" dominant-baseline="central" font-size="${p.box.fs}" font-weight="${p.box.fw}" fill="${p.depth === 2 ? fg : fg2}">${esc(p.text)}</text>`);
      nodes.push(`<path d="M${x0.toFixed(1)} ${(yc + p.box.h / 2 - 3).toFixed(1)} H${(x0 + p.box.w).toFixed(1)}" stroke="${p.color}" stroke-opacity="0.55" stroke-width="${p.depth === 2 ? 1.7 : 1.3}" stroke-linecap="round"/>`);
    }
  }
  const rx0 = -rootBox.w / 2 + ox, ry0 = -rootBox.h / 2 + oy;
  const rootFill = isDark ? '#f2f2f2' : '#1f2430';
  const rootText = isDark ? '#16171a' : '#ffffff';
  const root = `<rect x="${rx0.toFixed(1)}" y="${ry0.toFixed(1)}" width="${rootBox.w.toFixed(1)}" height="${rootBox.h}" rx="${rootBox.h / 2}" fill="${rootFill}"/>`
    + `<text x="${(rx0 + rootBox.w / 2).toFixed(1)}" y="${(ry0 + rootBox.h / 2).toFixed(1)}" text-anchor="middle" dominant-baseline="central" font-size="${rootBox.fs}" font-weight="${rootBox.fw}" fill="${rootText}">${esc(rootNode.text)}</text>`;
  const font = esc((typeof document !== 'undefined' ? getComputedStyle(document.body).fontFamily : '') || 'system-ui, sans-serif');
  return `<svg xmlns="http://www.w3.org/2000/svg" class="nx-mindmap" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" font-family="${font}">${links.join('')}${nodes.join('')}${root}</svg>`;
}
