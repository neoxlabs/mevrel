import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { ProjectListEmptyFallback } from '../ProjectListEmptyFallback';

it('omits the whole empty-chat block above Code projects, without removing project-specific hints', () => {
  const html = renderToStaticMarkup(<>
    <ProjectListEmptyFallback projectCount={2}>这里还是空的</ProjectListEmptyFallback>
    <section>项目<div>code<span>还没有会话</span></div></section>
  </>);
  expect(html).not.toContain('neox-sidebar__empty');
  expect(html).not.toContain('这里还是空的');
  expect(html).toContain('还没有会话');
});

it('keeps the standalone empty state when there are no project rows, including Work mode', () => {
  const html = renderToStaticMarkup(<ProjectListEmptyFallback projectCount={0}>新建一个会话开始</ProjectListEmptyFallback>);
  expect(html).toContain('neox-sidebar__empty');
  expect(html).toContain('新建一个会话开始');
});
