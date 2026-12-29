/**
 * streamTail —— 流式中「半句 markdown」先不显示 / 临时补闭合, 避免正文高度来回翻 (11-27)。
 */
import { describe, expect, test } from 'vitest';
import { stabilizeStreamingTail as s } from '../streamTail';

describe('stabilizeStreamingTail', () => {
  test('只有列表 / 标题标记的最后一行先不显示', () => {
    expect(s('分几点说:\n\n1')).toBe('分几点说:\n');
    expect(s('分几点说:\n\n2.')).toBe('分几点说:\n');
    expect(s('a\n-')).toBe('a');
    expect(s('a\n##')).toBe('a');
    expect(s('a\n---')).toBe('a');
    expect(s('1. 散射')).toBe('1. 散射');
    expect(s('- 散射')).toBe('- 散射');
  });

  test('代码围栏开头那一行写完前不显示, 围栏里面照常出', () => {
    expect(s('看代码:\n\n```pyt')).toBe('看代码:\n');
    expect(s('看代码:\n\n``')).toBe('看代码:\n');
    expect(s('看代码:\n\n```python\ndef f(')).toBe('看代码:\n\n```python\ndef f(');
    /* 收尾围栏写到一半不显示 (不然多一行空代码, 写满时整行消失) */
    expect(s('```python\nx = 1\n``')).toBe('```python\nx = 1');
    expect(s('```python\nx = 1\n')).toBe('```python\nx = 1\n');
    expect(s('```python\nx = 1\n```\n\n结束')).toBe('```python\nx = 1\n```\n\n结束');
  });

  test('表格分隔行写完前整块不显示', () => {
    expect(s('表:\n\n| 颜色 | 波')).toBe('表:\n');
    expect(s('表:\n\n| 颜色 | 波长 |\n')).toBe('表:\n');
    expect(s('表:\n\n| 颜色 | 波长 |\n|---|-')).toBe('表:\n');
    expect(s('表:\n\n| 颜色 | 波长 |\n|---|---|\n')).toBe('表:\n\n| 颜色 | 波长 |\n|---|---|\n');
    /* 成形后正在写的那一行整行写完再出 (不然列宽一个字一个字重排) */
    expect(s('表:\n\n| 颜色 | 波长 |\n|---|---|\n| 紫 | 4')).toBe('表:\n\n| 颜色 | 波长 |\n|---|---|\n');
    expect(s('表:\n\n| 颜色 | 波长 |\n|---|---|\n| 紫 | 400 |\n')).toBe('表:\n\n| 颜色 | 波长 |\n|---|---|\n| 紫 | 400 |\n');
  });

  test('没闭合的加粗 / 行内代码临时补上', () => {
    expect(s('1. **散射强度')).toBe('1. **散射强度**');
    expect(s('看 `npm ru')).toBe('看 `npm ru`');
    expect(s('文字 **')).toBe('文字 ');
    expect(s('**完整** 的')).toBe('**完整** 的');
    expect(s('上一段 **x\n\n新段')).toBe('上一段 **x\n\n新段');
    expect(s('a **b\n')).toBe('a **b**\n');
  });

  test('11-28 结尾空行先不渲染 (列表项后先到 \\n\\n, 列表收尾又接上 = 底边一上一下)', () => {
    expect(s('1. 强五倍多。\n\n')).toBe('1. 强五倍多。');
    expect(s('1. 强五倍多。\n\n2. 为什么')).toBe('1. 强五倍多。\n\n2. 为什么');
    expect(s('段落\n \n')).toBe('段落');
  });

  test('11-28 列表号后只来了加粗开头 (「2. *」会渲染成项里套一个空列表) 整行先不显示', () => {
    expect(s('1. 强五倍多。\n2. *')).toBe('1. 强五倍多。');
    expect(s('1. 强五倍多。\n2. **')).toBe('1. 强五倍多。');
    expect(s('- a\n- _')).toBe('- a');
    expect(s('1. 强五倍多。\n2. **为什么')).toBe('1. 强五倍多。\n2. **为什么**');
  });

  test('空串原样', () => {
    expect(s('')).toBe('');
  });
});
