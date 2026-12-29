export function measureTextareaScrollHeight(el: HTMLTextAreaElement): number {
  const prevHeight = el.style.height;
  const prevTransition = el.style.transition;
  const prevMinHeight = el.style.minHeight;

  el.style.transition = 'none';
  el.style.minHeight = '0px';
  el.style.height = '0px';
  const scrollHeight = el.scrollHeight;

  el.style.minHeight = prevMinHeight;
  el.style.height = prevHeight;
  // Flush layout at prevHeight while transition is still disabled so the subsequent
  // target height write animates cleanly from prevHeight -> targetHeight.
  void el.offsetHeight;
  el.style.transition = prevTransition;

  return scrollHeight;
}

export function applyTextareaAutoHeight(
  el: HTMLTextAreaElement,
  opts: { maxH: number; minH?: number; isEmpty?: boolean },
): number {
  const empty = opts.isEmpty ?? el.value.length === 0;
  if (empty) {
    el.style.height = '';
    el.style.overflowY = 'hidden';
    return opts.minH ?? 0;
  }
  const scrollHeight = measureTextareaScrollHeight(el);
  const clamped = Math.min(Math.max(scrollHeight, opts.minH ?? 0), opts.maxH);
  el.style.height = `${clamped}px`;
  el.style.overflowY = scrollHeight > opts.maxH + 1 ? 'auto' : 'hidden';
  return scrollHeight;
}
