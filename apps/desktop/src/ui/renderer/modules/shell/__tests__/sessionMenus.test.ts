import { describe, expect, it } from 'vitest';
import { moveTargets } from '../sessionModeMove';
import { tidySeparators } from '../../../components/ContextMenu';

describe('会话跨模式迁移的目标 (U-4)', () => {
  it('列开通了的、不是当前的; 下线的旧模式值当办公', () => {
    expect(moveTargets('work', { work: true, code: true })).toEqual(['code']);
    expect(moveTargets('code', { work: true, code: true })).toEqual(['work']);
    expect(moveTargets('code', { work: false, code: true })).toEqual([]);
    expect(moveTargets('assistant', { work: true, code: true })).toEqual(['code']);
    expect(moveTargets('legal', { work: true, code: false })).toEqual([]);
  });
});

describe('右键菜单分隔线收拾 (U-3)', () => {
  it('去掉开头 / 结尾 / 连着的分隔线', () => {
    const s = { separator: true };
    const a = { id: 'a', label: 'A' };
    const b = { id: 'b', label: 'B' };
    expect(tidySeparators([s, a, s, s, b, s])).toEqual([a, s, b]);
    expect(tidySeparators([s, s])).toEqual([]);
  });
});
