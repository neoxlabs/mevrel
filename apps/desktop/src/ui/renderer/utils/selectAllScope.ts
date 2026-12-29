let lastPointerTarget: Element | null = null;

function isEditable(el: Element | null): boolean {
  if (!el) return false;
  /* 树 / 列表 / 表格控件有自己的全选 (文件树 ⌘A 选中全部节点) */
  if (el.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"], .monaco-editor, .xterm, [role="tree"], [role="listbox"], [role="grid"]')) return true;
  return false;
}

function scrollAreaOf(el: Element | null): Element | null {
  for (let n = el; n && n !== document.body; n = n.parentElement) {
    const st = getComputedStyle(n);
    if (/(auto|scroll)/.test(st.overflowY) && n.scrollHeight > n.clientHeight + 1) return n;
  }
  return null;
}

export function installSelectAllScope(): void {
  window.addEventListener('pointerdown', (e) => { lastPointerTarget = e.target instanceof Element ? e.target : null; }, true);
  window.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.isComposing) return;
    if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'a') return;
    if (isEditable(document.activeElement) || isEditable(e.target instanceof Element ? e.target : null)) return;
    e.preventDefault();
    const scope = (lastPointerTarget && lastPointerTarget.isConnected ? scrollAreaOf(lastPointerTarget) : null)
      ?? document.querySelector('.atl-feed');
    const sel = window.getSelection();
    if (!sel) return;
    sel.removeAllRanges();
    if (!scope) return;
    const range = document.createRange();
    range.selectNodeContents(scope);
    sel.addRange(range);
  });
}
