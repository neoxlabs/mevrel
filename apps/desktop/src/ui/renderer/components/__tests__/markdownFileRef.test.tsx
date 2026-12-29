/**
 * 带名字的代码引用 (12-04, 学 Codex): `[PTY 启动](/abs/desktop.cjs:282)` 渲染成
 * 「类型图标 + 名字 (第 282 行)」, 悬停是完整路径; 网址照旧是普通链接。
 */
import { describe, expect, it } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import Markdown from '../Markdown';

const render = (text: string): string => renderToStaticMarkup(<Markdown content={text} />);

describe('本机文件链接', () => {
  it('绝对路径 + 行号: 名字 + 行号, 悬停完整路径', () => {
    const html = render('见 [PTY 启动](/Users/a/app/electron/desktop.cjs:282)。');
    expect(html).toContain('md-file-link');
    expect(html).toMatch(/PTY 启动 \((line 282|第 282 行)\)/);
    expect(html).toMatch(/title="\/Users\/a\/app\/electron\/desktop.cjs \((line 282|第 282 行)\)"/);
  });
  it('没斜杠的「文件名:行号」也认', () => {
    expect(render('[入口](main.ts:42)')).toContain('md-file-link');
  });
  it('#L 行号', () => {
    expect(render('[入口](src/main.ts#L7)')).toMatch(/(line 7|第 7 行)/);
  });
  it('网址照旧是链接', () => {
    const html = render('[文档](https://example.com/a.js)');
    expect(html).not.toContain('md-file-link');
    expect(html).toContain('href="https://example.com/a.js"');
  });
});
