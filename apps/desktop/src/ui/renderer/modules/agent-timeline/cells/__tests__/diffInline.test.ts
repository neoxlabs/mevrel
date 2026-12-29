import { describe, expect, test } from 'vitest';
import { inlineChangeRanges } from '../diffInline';
import type { DiffLine } from '../../types';

const L = (kind: DiffLine['kind'], text: string): DiffLine => ({ kind, text });

describe('行内差异 (对标 Codex diff 卡)', () => {
  test('一删一加配对, 只圈中间改了的那截', () => {
    const r = inlineChangeRanges([
      L('ctx', 'a'),
      L('del', 'const { findClaude } = require("./x");'),
      L('add', 'const { findClaude, envOf } = require("./x");'),
    ]);
    expect(r.get(1)).toBeUndefined(); // 删除行这一侧没有多出来的字 (纯插入)
    expect(r.get(2)).toEqual([18, 25]);
  });
  test('删加行数不等不配对; 改得太散不圈', () => {
    expect(inlineChangeRanges([L('del', 'a'), L('del', 'b'), L('add', 'c')]).size).toBe(0);
    expect(inlineChangeRanges([L('del', 'abcdefgh'), L('add', 'zyxwvuts')]).size).toBe(0);
  });
});
