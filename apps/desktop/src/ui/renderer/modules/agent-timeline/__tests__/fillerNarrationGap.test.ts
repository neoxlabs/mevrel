// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { dropFillerNarration } from '../mapTimelineToRows';
import { isEmptyVirtualRow } from '../hooks/useTimelineVirtualizer';

const msg = (id: string, text: string, extra: Record<string, unknown> = {}) =>
  ({ kind: 'message', id, role: 'assistant', text, ...extra }) as any;
const step = (id: string) => ({ kind: 'step', id }) as any;

describe('dropFillerNarration', () => {
  it('回合中间的「.」/ 空白叙述拿掉, 前后工具挨在一起', () => {
    const out = dropFillerNarration([step('a'), msg('m1', '.'), step('b'), msg('m2', ' 。 '), step('c'), msg('m3', '找到了')]);
    expect(out.map((x: any) => x.id)).toEqual(['a', 'b', 'c', 'm3']);
  });
  it('最后一条留着 (折叠收尾的锚); 流式中 / 带附件的不动', () => {
    expect(dropFillerNarration([step('a'), msg('m1', '.')]).map((x: any) => x.id)).toEqual(['a', 'm1']);
    expect(dropFillerNarration([msg('m1', '', { streaming: true }), step('a')]).map((x: any) => x.id)).toEqual(['m1', 'a']);
    expect(dropFillerNarration([msg('m1', '.', { attachments: [{ id: 'x' }] }), step('a')]).map((x: any) => x.id)).toEqual(['m1', 'a']);
  });
  it('没有可拿的就原样返回同一个数组 (不打断缓存)', () => {
    const items = [step('a'), msg('m', '正文')];
    expect(dropFillerNarration(items)).toBe(items);
  });
});

describe('isEmptyVirtualRow', () => {
  const el = (html: string) => { const d = document.createElement('div'); d.innerHTML = html; return d; };
  it('只有一个空 row-clamp = 真 0 高', () => {
    expect(isEmptyVirtualRow(el('<div class="atl-row-clamp" data-timeline-row-index="8"></div>'))).toBe(true);
  });
  it('有内容的不算', () => {
    expect(isEmptyVirtualRow(el('<div class="atl-row-clamp"><div class="atl-msg">hi</div></div>'))).toBe(false);
    expect(isEmptyVirtualRow(el('<div class="other"></div>'))).toBe(false);
  });
});
