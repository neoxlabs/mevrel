
type HastNode = {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
};

const SKIP_TAGS = new Set(['pre', 'code', 'svg', 'math', 'script', 'style', 'kbd']);

/* 一个汉字 / 全角标点一段; 拉丁词连同它后面的空白一段; 剩下的空白单独一段 (不包 span) */
const TOKEN_RE = /[⺀-鿿豈-﫿　-〿＀-￯]|[^\s⺀-鿿豈-﫿　-〿＀-￯]+\s*|\s+/g;

function isSkipped(node: HastNode): boolean {
  if (node.type !== 'element') return false;
  if (node.tagName && SKIP_TAGS.has(node.tagName)) return true;
  const cls = node.properties?.className;
  const list = Array.isArray(cls) ? cls : typeof cls === 'string' ? cls.split(' ') : [];
  return list.some((c) => typeof c === 'string' && (c.startsWith('katex') || c === 'ncard-wrap'));
}

function splitText(value: string): HastNode[] {
  const out: HastNode[] = [];
  for (const m of value.matchAll(TOKEN_RE)) {
    const t = m[0];
    if (/^\s+$/.test(t)) {
      out.push({ type: 'text', value: t });
    } else {
      out.push({
        type: 'element',
        tagName: 'span',
        properties: { className: ['nx-tk'] },
        children: [{ type: 'text', value: t }],
      });
    }
  }
  return out;
}

function walk(node: HastNode): void {
  if (!node.children || isSkipped(node)) return;
  const next: HastNode[] = [];
  for (const child of node.children) {
    if (child.type === 'text' && child.value) {
      next.push(...splitText(child.value));
    } else {
      walk(child);
      next.push(child);
    }
  }
  node.children = next;
}

export function rehypeStreamFade() {
  return (tree: HastNode) => {
    walk(tree);
  };
}
