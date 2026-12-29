
/** 时间线里「最后一个用户提问之后、不是回答正文」的那些行 (过程行) */
export function lastTurnProcessRows(feed: HTMLElement): HTMLElement[] {
  const rows = Array.from(feed.querySelectorAll<HTMLElement>('.atl-row-clamp[data-timeline-row-index]'))
    .sort((a, b) => Number(a.dataset.timelineRowIndex) - Number(b.dataset.timelineRowIndex));
  let lastUser = -1;
  rows.forEach((r, i) => { if (r.querySelector('.atl-msg.is-user')) lastUser = i; });
  if (lastUser < 0) return [];
  return rows.slice(lastUser + 1).filter((r) => !r.querySelector('.atl-msg'));
}

export function anyRowInView(rows: HTMLElement[], feed: HTMLElement): boolean {
  if (!rows.length) return false;
  const f = feed.getBoundingClientRect();
  return rows.some((r) => {
    const b = r.getBoundingClientRect();
    return b.height > 0 && b.bottom > f.top && b.top < f.bottom;
  });
}
