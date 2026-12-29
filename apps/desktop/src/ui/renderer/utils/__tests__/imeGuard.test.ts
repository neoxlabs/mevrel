import { describe, it, expect } from 'vitest';
import { isImeKeyEvent } from '../imeGuard';

describe('isImeKeyEvent', () => {
  it('Chromium / Firefox 组字中的 keydown (isComposing)', () => {
    expect(isImeKeyEvent({ key: 'Enter', keyCode: 229, isComposing: true })).toBe(true);
    expect(isImeKeyEvent({ key: 'ArrowDown', keyCode: 40, isComposing: true })).toBe(true);
  });

  it('Windows TSF 的 Process 占位键', () => {
    expect(isImeKeyEvent({ key: 'Process', keyCode: 229, isComposing: false })).toBe(true);
  });

  it('Safari: compositionend 之后的确认回车 isComposing=false, 只有 229 认得出', () => {
    expect(isImeKeyEvent({ key: 'Enter', keyCode: 229, isComposing: false })).toBe(true);
    expect(isImeKeyEvent({ key: 'Enter', which: 229 })).toBe(true);
  });

  it('调用方记着正在组字时一律归输入法', () => {
    expect(isImeKeyEvent({ key: 'Enter', keyCode: 13, isComposing: false }, true)).toBe(true);
  });

  it('普通回车 / 韩文顶出音节后的真回车照常归页面', () => {
    expect(isImeKeyEvent({ key: 'Enter', keyCode: 13, isComposing: false })).toBe(false);
    expect(isImeKeyEvent({ key: 'Escape', keyCode: 27 })).toBe(false);
    expect(isImeKeyEvent({ key: 'v', keyCode: 86, isComposing: false }, false)).toBe(false);
  });
});
