import { describe, expect, it, vi } from 'vitest';
import { installImeKeyShield, shouldShieldImeKey } from '../imeKeyShield';

/* 仓库没有 jsdom: 用 node 的 EventTarget 模拟 window, 事件上挂键盘字段 */
const key = (init: { key?: string; keyCode?: number; isComposing?: boolean; inside?: string | null }) => {
  const e = new Event('keydown', { cancelable: true }) as Event & Record<string, unknown>;
  Object.assign(e, { key: init.key, keyCode: init.keyCode ?? 0, isComposing: init.isComposing ?? false });
  Object.defineProperty(e, 'target', { value: { closest: (sel: string) => (init.inside && sel.includes(init.inside) ? {} : null) } });
  return e as unknown as KeyboardEvent;
};

describe('输入法按键挡板 (12-03)', () => {
  it('组字中的键挡, 普通键放', () => {
    expect(shouldShieldImeKey(key({ key: 'Escape', isComposing: true }))).toBe(true);
    expect(shouldShieldImeKey(key({ key: 'Enter', keyCode: 229 }))).toBe(true);   /* Safari 先 compositionend 再回车 */
    expect(shouldShieldImeKey(key({ key: 'Process' }))).toBe(true);               /* Windows TSF */
    expect(shouldShieldImeKey(key({ key: 'Escape' }))).toBe(false);
    expect(shouldShieldImeKey(key({ key: 'k' }))).toBe(false);
  });

  it('终端 / 编辑器里放行 (它们自己靠 229 认组字)', () => {
    expect(shouldShieldImeKey(key({ key: 'Process', keyCode: 229, inside: '.xterm' }))).toBe(false);
    expect(shouldShieldImeKey(key({ key: 'Escape', isComposing: true, inside: '.monaco-editor' }))).toBe(false);
  });

  it('捕获阶段挡住后面的监听, 不 preventDefault; 卸载后恢复', () => {
    const win = new EventTarget() as unknown as Window;
    const off = installImeKeyShield(win);
    const later = vi.fn();
    win.addEventListener('keydown', later);
    const ime = key({ key: 'Escape', isComposing: true });
    win.dispatchEvent(ime);
    expect(later).not.toHaveBeenCalled();
    expect(ime.defaultPrevented).toBe(false);
    win.dispatchEvent(key({ key: 'Escape' }));
    expect(later).toHaveBeenCalledTimes(1);
    off();
    win.dispatchEvent(key({ key: 'Escape', isComposing: true }));
    expect(later).toHaveBeenCalledTimes(2);
  });
});
