/**
 * 输入法按键挡板 (12-03) —— 组字中的按键不许传到页面的快捷键处理器。
 *
 * 渲染端有一百多个 window / document 级 keydown 监听 (Esc 收面板、Esc 停止、方向键选菜单、
 * 单键快捷键…), 只有三处用了 imeGuard。中文用户按 Esc 取消候选 → 面板被收 / Agent 被停;
 * 方向键挑候选 → 菜单跟着跳。逐个补判据必然会漏 (新加的监听照样不判), 所以在最外层统一挡:
 * window 捕获阶段认出输入法的键 (判据同 imeGuard) → stopImmediatePropagation。
 *
 *   · 不 preventDefault —— 输入法自己的处理不受影响, 字照常上屏。
 *   · 内置终端 (xterm)、代码编辑器 (Monaco / CodeMirror)、富文本 (ProseMirror) 自己靠 keyCode 229
 *     识别组字, 放行; 别的组件要自己处理组字键, 加 data-ime-passthrough。
 */
import { isImeKeyEvent } from './imeGuard';

const PASSTHROUGH = '.xterm, .monaco-editor, .cm-editor, .ProseMirror, [data-ime-passthrough]';

export function shouldShieldImeKey(e: KeyboardEvent): boolean {
  if (!isImeKeyEvent(e)) return false;
  const t = e.target as Element | null;
  if (t && typeof t.closest === 'function' && t.closest(PASSTHROUGH)) return false;
  return true;
}

export function installImeKeyShield(win: Window = window): () => void {
  const onKey = (e: KeyboardEvent) => {
    if (shouldShieldImeKey(e)) e.stopImmediatePropagation();
  };
  const opts = { capture: true };
  win.addEventListener('keydown', onKey, opts);
  win.addEventListener('keyup', onKey, opts);
  return () => {
    win.removeEventListener('keydown', onKey, opts);
    win.removeEventListener('keyup', onKey, opts);
  };
}
