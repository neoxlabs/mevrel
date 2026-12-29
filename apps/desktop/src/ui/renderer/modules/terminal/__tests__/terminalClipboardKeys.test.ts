/* 内置终端: 自定义按键处理不许截输入法的键 (V-36)。
 * xterm 先问 customKeyEventHandler, 返回 false 就跳过自己的 CompositionHelper.keydown ——
 * 组字状态跟着乱, 确认的字丢掉或被重复写进 shell。 */
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { attachClipboardKeys } from '../terminalClipboardKeys';

type Handler = (e: KeyboardEvent) => boolean;

function fakeTerm(selection = '') {
  let handler: Handler | null = null;
  const term = {
    attachCustomKeyEventHandler: (h: Handler) => { handler = h; },
    hasSelection: () => selection.length > 0,
    getSelection: () => selection,
    clearSelection: vi.fn(),
  };
  return { term, call: (e: Partial<KeyboardEvent>) => {
    const ev = { type: 'keydown', key: '', keyCode: 0, ctrlKey: false, altKey: false, metaKey: false, shiftKey: false, isComposing: false, preventDefault: vi.fn(), ...e };
    return { ret: handler!(ev as unknown as KeyboardEvent), ev };
  } };
}

describe('终端复制粘贴快捷键不截输入法的键', () => {
  it('组字中带 Ctrl 的键 (isComposing / Process / 229) 原样交还 xterm, 不复制、不 preventDefault', () => {
    const copy = vi.fn();
    const { term, call } = fakeTerm('selected');
    attachClipboardKeys(term as never, false, copy);
    for (const e of [
      { key: 'c', keyCode: 67, ctrlKey: true, isComposing: true },
      { key: 'v', keyCode: 86, ctrlKey: true, isComposing: true },
      { key: 'Process', keyCode: 229, ctrlKey: true },
      { key: 'v', keyCode: 229, ctrlKey: true },
    ]) {
      const { ret, ev } = call(e);
      expect(ret, JSON.stringify(e)).toBe(true);
      expect(ev.preventDefault).not.toHaveBeenCalled();
    }
    expect(copy).not.toHaveBeenCalled();
  });

  it('组字外照旧: 有选区 Ctrl+C 复制, Ctrl+V 交给原生粘贴, 其它键交 xterm', () => {
    const copy = vi.fn();
    const { term, call } = fakeTerm('selected');
    attachClipboardKeys(term as never, false, copy);
    const c = call({ key: 'c', keyCode: 67, ctrlKey: true });
    expect(c.ret).toBe(false);
    expect(copy).toHaveBeenCalledWith('selected');
    expect(call({ key: 'v', keyCode: 86, ctrlKey: true }).ret).toBe(false);
    expect(call({ key: 'a', keyCode: 65 }).ret).toBe(true);
  });

  it('mac 不挂 (⌘C/⌘V 走应用菜单)', () => {
    const attach = vi.fn();
    attachClipboardKeys({ attachCustomKeyEventHandler: attach } as never, true);
    expect(attach).not.toHaveBeenCalled();
  });

  it('TerminalPanel 用的是这一份', () => {
    const src = readFileSync(join(__dirname, '..', 'components', 'TerminalPanel.tsx'), 'utf8');
    expect(src).toMatch(/import \{ attachClipboardKeys \} from '\.\.\/terminalClipboardKeys'/);
    expect(src).not.toMatch(/function attachClipboardKeys/);
  });
});
