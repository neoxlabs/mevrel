/**
 * Orch 菜单的键盘操作 (进程菜单 / 交给… / 模型菜单共用):
 *   打开时焦点落到选中的那一行 (没有就第一行); ↑↓ 在行之间移动 (首尾循环); 回车 = 按钮自己的点击; Esc 关。
 * 只认 .orch-mm__row —— 菜单里的输入框、滑杆不受影响 (它们自己处理方向键)。
 */
import { useEffect, type RefObject } from 'react';

export function useMenuKeys(ref: RefObject<HTMLElement | null>, onClose: () => void, opts: { autoFocus?: boolean } = {}): void {
  const { autoFocus = true } = opts;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const rows = () => [...el.querySelectorAll<HTMLButtonElement>('button.orch-mm__row:not(:disabled)')];
    if (autoFocus) {
      const r = rows();
      (r.find((b) => b.classList.contains('is-on') || b.getAttribute('aria-checked') === 'true') ?? r[0])?.focus({ preventScroll: true });
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); return; }
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      const t = e.target as HTMLElement;
      if (t.closest('[role="slider"], input, textarea')) return;
      const r = rows();
      if (!r.length) return;
      e.preventDefault();
      const i = r.indexOf(document.activeElement as HTMLButtonElement);
      const next = e.key === 'ArrowDown' ? (i + 1) % r.length : (i <= 0 ? r.length - 1 : i - 1);
      r[next]!.focus({ preventScroll: false });
    };
    el.addEventListener('keydown', onKey);
    return () => el.removeEventListener('keydown', onKey);
  }, [ref, onClose, autoFocus]);
}
