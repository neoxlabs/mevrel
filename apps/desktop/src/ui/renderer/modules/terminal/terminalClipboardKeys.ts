import type { Terminal } from '@xterm/xterm';
import { copyToClipboard } from '../../utils/copyToClipboard';
import { isImeKeyEvent } from '../../utils/imeGuard';

type KeyTerm = Pick<Terminal, 'attachCustomKeyEventHandler' | 'hasSelection' | 'getSelection' | 'clearSelection'>;

/* 复制 / 粘贴快捷键。mac 上 ⌘C/⌘V 走应用菜单的 Edit 角色, 本来就好用;
 * Windows / Linux 上 Ctrl+C / Ctrl+V 会被 xterm 当成 ^C / ^V 发给 shell, 于是内置终端既不能复制也不能粘贴。
 * 规矩照 Windows Terminal / VS Code: 有选区时 Ctrl+C 复制 (没选区仍是中断), Ctrl+Shift+C 总是复制,
 * Ctrl+V / Ctrl+Shift+V 交给浏览器原生粘贴 (xterm 自己会收 paste 事件并按 bracketed paste 写进去)。
 *
 * 组字中的键一律原样交还 xterm (V-36): xterm 先问这个 handler, 返回 false 它就跳过自己的
 * CompositionHelper.keydown —— 组字状态跟着乱, 确认的字丢掉或下一次被重复发进 shell。 */
export function attachClipboardKeys(
  term: KeyTerm,
  isMac = navigator.platform.toLowerCase().includes('mac'),
  copy: (text: string) => unknown = copyToClipboard,
): void {
  if (isMac) return;
  term.attachCustomKeyEventHandler((e) => {
    if (isImeKeyEvent(e)) return true;
    if (e.type !== 'keydown' || !e.ctrlKey || e.altKey || e.metaKey) return true;
    const key = e.key.toLowerCase();
    if (key === 'c' && (e.shiftKey || term.hasSelection())) {
      const sel = term.getSelection();
      if (sel) void copy(sel);
      term.clearSelection();
      e.preventDefault();
      return false;
    }
    /* 返回 false 且不 preventDefault: xterm 不发 ^V, 浏览器照常触发 paste */
    if (key === 'v') return false;
    return true;
  });
}
