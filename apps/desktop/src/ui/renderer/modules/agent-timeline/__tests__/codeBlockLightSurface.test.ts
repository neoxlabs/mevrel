import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const CSS = readFileSync(join(__dirname, '..', 'agent-timeline.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, (m) => '\n'.repeat((m.match(/\n/g) ?? []).length));

/** 取所有选中 .md-code-block 本身(不含后代)的规则体。 */
function codeBlockRules(): Array<{ sel: string; body: string }> {
  const out: Array<{ sel: string; body: string }> = [];
  const re = /([^{}]*\.md-code-block)\s*\{([^}]*)\}/g;
  for (const m of CSS.matchAll(re)) {
    const sel = m[1].trim();
    if (/\.md-code-block\s+\S/.test(sel)) continue; // 后代选择器, 不是块本身
    out.push({ sel, body: m[2] });
  }
  return out;
}

describe('浅色下的代码块表面', () => {
  it('自检: 确实读到了代码块规则', () => {
    const rules = codeBlockRules();
    expect(rules.length, '一条都没读到, 闸失效了').toBeGreaterThan(0);
    expect(CSS).toContain('md-code-block');
  });

  it('有一条浅色专属规则, 且不是白叠白', () => {
    const light = codeBlockRules().filter((r) => /\[data-theme="light"\]/.test(r.sel) && /background/.test(r.body));
    expect(light.length, '浅色没有自己的 background —— 会落到深色那条白叠白上').toBeGreaterThan(0);
    for (const r of light) {
      expect(r.body,
        `浅色下 bg-elevated 是近白色, 叠在白底页面上看不见: ${r.sel.slice(0, 70)}`)
        .not.toMatch(/--neox-bg-elevated[^;]*transparent/);
    }
  });

  it('浅色下无描边, 靠底色立住', () => {
    const light = codeBlockRules().filter((r) => /\[data-theme="light"\]/.test(r.sel) && /background/.test(r.body));
    for (const r of light) {
      expect(r.body, '代码块不要描边').not.toMatch(/border:\s*1px/);
      const a = /background:\s*rgba\(\s*\d+,\s*\d+,\s*\d+,\s*([\d.]+)\)/.exec(r.body);
      if (a) expect(Number(a[1]), '没描边时底色太淡就散了').toBeGreaterThanOrEqual(0.04);
    }
  });

  it('Copy 不压字 —— 第一行右侧给复制图标让位', () => {
    // 26px 图标按钮, 不压字靠「第一行右侧让位」保证。
    const md = readFileSync(
      join(__dirname, '..', '..', '..', 'styles', 'editor-core', 'text-ui', 'markdown-message.css'), 'utf8');
    const first = /\.md-code-line:first-child\s*\{([^}]*)\}/.exec(md);
    expect(first, '第一行没有让位规则, Copy 会压在字上').toBeTruthy();
    expect(Number(/padding-right:\s*(\d+)px/.exec(first![1])?.[1] ?? 0)).toBeGreaterThanOrEqual(32);
    const copy = /\.markdown-content \.md-code-copy\s*\{([^}]*)\}/.exec(md);
    expect(Number(/width:\s*(\d+)px/.exec(copy![1])?.[1] ?? 99), 'Copy 比让出的位置宽').toBeLessThanOrEqual(28);
  });
});
