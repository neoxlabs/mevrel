export function installPageScrollLock(win: Window = window): () => void {
  const doc = win.document;
  let reported = false;
  const reset = () => {
    const el = doc.scrollingElement ?? doc.documentElement;
    if (!el || (el.scrollTop === 0 && el.scrollLeft === 0)) return;
    el.scrollTop = 0;
    el.scrollLeft = 0;
    if (reported) return;
    reported = true;
    const culprits = Array.from(doc.body?.children ?? [])
      .filter((c) => {
        const pos = win.getComputedStyle(c).position;
        return c.id !== 'root' && pos !== 'fixed' && pos !== 'absolute';
      })
      .map((c) => `${c.tagName.toLowerCase()}${c.id ? `#${c.id}` : ''}${c.className && typeof c.className === 'string' ? `.${c.className.split(' ')[0]}` : ''}`);
    console.warn('[pageScrollLock] 整页被滚动, 已归零。body 里的文档流元素:', culprits);
  };
  win.addEventListener('scroll', reset, { passive: true });
  return () => win.removeEventListener('scroll', reset);
}
