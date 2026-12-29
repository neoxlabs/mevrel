import { describe, expect, it } from 'vitest';
import { rehypeStreamFade } from '../rehypeStreamFade';

type N = { type: string; tagName?: string; value?: string; properties?: Record<string, unknown>; children?: N[] };

const text = (value: string): N => ({ type: 'text', value });
const el = (tagName: string, children: N[], className?: string[]): N => ({
  type: 'element', tagName, properties: className ? { className } : {}, children,
});
const run = (tree: N) => { rehypeStreamFade()(tree as never); return tree; };
const tokens = (n: N): string[] =>
  (n.children ?? []).flatMap((c) => (c.tagName === 'span' && (c.properties?.className as string[])?.includes('nx-tk')
    ? [c.children![0].value!]
    : c.children ? tokens(c) : []));

describe('rehypeStreamFade', () => {
  it('汉字逐个、英文按词 (带后随空白) 切段', () => {
    const tree = run(el('root', [el('p', [text('所有权 is simple')])]));
    expect(tokens(tree)).toEqual(['所', '有', '权', 'is ', 'simple']);
  });

  it('追加文字时, 前面的段落位置不变 (React 复用节点, 不重播动画)', () => {
    const a = tokens(run(el('root', [el('p', [text('Rust 的所有')])])));
    const b = tokens(run(el('root', [el('p', [text('Rust 的所有权规则')])])));
    expect(b.slice(0, a.length)).toEqual(a);
  });

  it('代码 / 公式不切', () => {
    const tree = run(el('root', [
      el('p', [text('用 '), el('code', [text('go f()')]), text(' 启动')]),
      el('span', [text('x+y')], ['katex']),
    ]));
    const code = tree.children![0].children!.find((c) => c.tagName === 'code')!;
    expect(code.children).toEqual([text('go f()')]);
    expect(tree.children![1].children).toEqual([text('x+y')]);
  });

  it('纯空白不包 span', () => {
    const tree = run(el('root', [text('\n')]));
    expect(tree.children).toEqual([text('\n')]);
  });
});
