import type { DiffLine } from '../types';

export type InlineRange = [start: number, end: number];

export function inlineChangeRanges(lines: readonly DiffLine[]): Map<number, InlineRange> {
  const out = new Map<number, InlineRange>();
  let i = 0;
  while (i < lines.length) {
    if (lines[i]!.kind !== 'del') { i++; continue; }
    const delStart = i;
    while (i < lines.length && lines[i]!.kind === 'del') i++;
    const addStart = i;
    while (i < lines.length && lines[i]!.kind === 'add') i++;
    const delN = addStart - delStart;
    const addN = i - addStart;
    if (delN !== addN) continue;
    for (let k = 0; k < delN; k++) {
      const a = lines[delStart + k]!.text;
      const b = lines[addStart + k]!.text;
      if (a === b) continue;
      let p = 0;
      const max = Math.min(a.length, b.length);
      while (p < max && a[p] === b[p]) p++;
      let s = 0;
      while (s < max - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
      const ra: InlineRange = [p, a.length - s];
      const rb: InlineRange = [p, b.length - s];
      const tooWide = (r: InlineRange, len: number) => len > 0 && (r[1] - r[0]) / len > 0.7;
      if (tooWide(ra, a.length) && tooWide(rb, b.length)) continue;
      if (ra[1] > ra[0]) out.set(delStart + k, ra);
      if (rb[1] > rb[0]) out.set(addStart + k, rb);
    }
  }
  return out;
}
