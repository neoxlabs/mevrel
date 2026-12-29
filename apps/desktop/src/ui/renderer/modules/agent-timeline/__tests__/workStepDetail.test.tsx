import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, test, expect, beforeEach } from 'vitest';
import { buildWorkStepDetail, workDetailIsEmpty } from '../workStepDetail';
import { workRawOf, rowStepWorkRaw } from '../workStepRaw';
import { buildWorkProgress } from '../workProgress';
import { WorkProgressCard } from '../WorkProgressCard';
import { __resetWorkStepOpenForTests } from '../WorkStepPanel';
import { buildTimelineRows, __resetBuildSegmentCacheForTests } from '../timelineRows';

describe('buildWorkStepDetail', () => {
  test('分段录音保留时长和句数，身份待核对不能变成确定人数', () => {
    const d = buildWorkStepDetail({ tool: 'transcribe_recording', args: { path: '/tmp/长录音.wav' }, output: '文字稿已存: /tmp/长录音.转写.md\n时长 30:00 · 分段说话人编号，身份待核对 · 200 句 · 共 300 行\n\n# 录音\n第1段发言' }, true);
    expect(d.counts).toContainEqual({ label: '时长 30:00' });
    expect(d.counts).toContainEqual({ label: '200 句' });
    expect(d.counts).toContainEqual({ label: '分段说话人编号，身份待核对', mark: 'warn' });
    expect(d.text).toContain('第1段发言');
  });
  test('转写录音: 时长 / 说话人 / 句数, 文字稿和录音都能点开', () => {
    const d = buildWorkStepDetail({
      tool: 'transcribe_recording',
      args: { path: '/u/项目/周会.m4a' },
      output: '文字稿已存: /u/项目/周会.转写.md\n时长 12:30 · 2 位说话人 · 88 句\n\n# 周会\n\n说话人1 00:00\n你好',
    }, true);
    expect(d.files.map((f) => [f.label, f.path])).toEqual([['文字稿', '/u/项目/周会.转写.md'], ['录音', '/u/项目/周会.m4a']]);
    expect(d.counts.map((c) => c.label)).toEqual(['时长 12:30', '2 位说话人', '88 句']);
    expect(d.text).toContain('说话人1');
  });

  test('出修订稿: 改了几处 / 批注几条, 修订稿 + 清洁稿 + 原稿, 列出改动', () => {
    const d = buildWorkStepDetail({
      tool: 'word_redline',
      args: { file_path: '/u/合同.docx', edits: [{ find: '甲方', replace: '出借人', comment: '统一称谓' }] },
      output: JSON.stringify({ ok: true, file_path: '/u/合同-修订稿.docx', source: '/u/合同.docx', clean_copy_path: '/u/合同-清洁稿.docx', applied: 3, total: 3, verify: { comments: 2 } }),
    }, true);
    expect(d.files.map((f) => f.label)).toEqual(['修订稿', '清洁稿', '原稿']);
    expect(d.counts.map((c) => c.label)).toEqual(['改了 3 处', '批注 2 条']);
    expect(d.items[0]).toMatchObject({ title: '统一称谓', before: '甲方', after: '出借人' });
  });

  test('联网搜索: 搜索词 + 结果标题链接 (metadata.results)', () => {
    const output = JSON.stringify({
      type: 'contextual', tool: 'web_search', status: 'success', summary: '2 results', content: '…',
      metadata: { results: [{ title: '民间借贷利率上限', url: 'https://www.court.gov.cn/a', description: '四倍 LPR' }] },
    });
    const d = buildWorkStepDetail({ tool: 'web_search', args: { query: '民间借贷 利率上限' }, output }, true);
    expect(d.ask[0]).toEqual({ k: '搜索', v: '民间借贷 利率上限' });
    expect(d.items[0]).toMatchObject({ title: '民间借贷利率上限', url: 'https://www.court.gov.cn/a', sub: 'court.gov.cn' });
  });

  test('兜底: 入参说成 key: value (路径变成可点文件), 结果前几行纯文本, 长的给全文', () => {
    const long = Array.from({ length: 20 }, (_, i) => `第 ${i + 1} 行`).join('\n');
    const d = buildWorkStepDetail({ tool: 'some_tool', args: { query: '张三', file_path: '/u/a.txt', overwrite: true }, output: long }, true);
    expect(d.ask).toEqual([{ k: '关键词', v: '张三' }]);
    expect(d.files[0]!.path).toBe('/u/a.txt');
    expect(d.text!.split('\n')).toHaveLength(6);
    expect(d.textFull).toContain('第 20 行');
  });

  test('兜底: JSON 结果不摊原文, 只说短字段', () => {
    const d = buildWorkStepDetail({ tool: 'x', output: JSON.stringify({ ok: true, count: 3, saved_to: '/u/b.md', big: { a: 1 } }) }, true);
    expect(d.text).toBe('count: 3');
    expect(d.files[0]!.path).toBe('/u/b.md');
    expect(d.text).not.toContain('{');
  });

  test('读文件: 去掉工具头和行号、markdown 记号, 只留正文', () => {
    const d = buildWorkStepDetail({
      tool: 'read_file', args: { file_path: '/u/会见录音.转写.md' },
      output: '✓ 文件: ../u/会见录音.转写.md\n总行数: 3 | 显示: 第 1-3 行\n策略: full\n\n--- 内容（带行号，便于阅读）---\n   1 │ # 会见录音\n   2 │ **说话人1** `00:00`\n   3 │ 你好',
    }, true);
    expect(d.files[0]!.path).toBe('/u/会见录音.转写.md');
    expect(d.text).toBe('会见录音\n说话人1 00:00\n你好');
  });

  test('失败不贴报错原文', () => {
    const d = buildWorkStepDetail({ tool: 'law_search', args: { query: 'a' }, output: 'Error: ECONNRESET at …', failed: true }, true);
    expect(d.failed).toBe(true);
    expect(d.text).toBeUndefined();
    expect(d.note).toBeUndefined();
    expect(workDetailIsEmpty(d)).toBe(false);
  });
});

describe('workRawOf', () => {
  test('call_tool 拆出里面的工具和入参; 思考不挂', () => {
    expect(workRawOf({ type: 'tool_result', toolName: 'call_tool', toolArgs: { name: 'web_search', args: { query: 'q' } }, output: 'o' }).workRaw)
      .toEqual({ tool: 'web_search', args: { query: 'q' }, output: 'o', failed: false });
    expect(workRawOf({ type: 'thinking', toolName: 'x' })).toEqual({});
  });
});

describe('WorkProgressCard 每一行能点开', () => {
  beforeEach(() => __resetWorkStepOpenForTests());
  const items = [
    { kind: 'message', id: 'u1', role: 'user', text: '查一下', timestamp: new Date(1700000000000).toISOString() },
    { kind: 'tool', id: 't1', title: '查法条', iconKind: 'search', status: 'done', content: { type: 'none' },
      workRaw: { tool: 'law_search', args: { query: '利息' }, output: '《民法典》第六百八十条\n禁止高利放贷。' } },
    { kind: 'tool', id: 't2', title: '查法条', iconKind: 'search', status: 'done', content: { type: 'none' },
      workRaw: { tool: 'law_search', args: { query: '违约' }, output: '《民法典》第五百七十七条\n…' } },
  ];
  const rows = () => {
    __resetBuildSegmentCacheForTests();
    return buildTimelineRows(items as never, false, new Set(), true, true);
  };

  test('workRaw 一路带到行上, 合并的 ×2 记着两次', () => {
    const p = buildWorkProgress(rows());
    expect(p.lines).toHaveLength(1);
    expect(p.lines[0]!.count).toBe(2);
    expect(p.lines[0]!.steps!.map((s) => rowStepWorkRaw(s)?.args?.query)).toEqual(['利息', '违约']);
  });

  test('收着: 行是可点的按钮 (aria-expanded=false), 详情不挂 DOM', () => {
    const html = renderToStaticMarkup(<WorkProgressCard rows={rows()} live={false} zh />);
    expect(html).toContain('nx-wp__row');
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain('nx-wsd__subs');
  });
});
