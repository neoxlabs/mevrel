import { useSyncExternalStore } from 'react';

const load = (glob: Record<string, string>): Record<string, string> =>
  Object.fromEntries(Object.entries(glob).map(([p, url]) => [p.slice(p.lastIndexOf('/') + 1, -5), url]));

const SETS = {
  crystal: load(import.meta.glob<string>('../../assets/icons/surface/*.webp', { eager: true, query: '?url', import: 'default' })),
  dark: load(import.meta.glob<string>('../../assets/icons/surface/dark/*.webp', { eager: true, query: '?url', import: 'default' })),
  warm: load(import.meta.glob<string>('../../assets/icons/surface/warm/*.webp', { eager: true, query: '?url', import: 'default' })),
};
export type ArtSet = keyof typeof SETS;

const ALIAS: Record<string, string> = { pptx: 'plan', team: 'agents', console: 'terminal', doc: 'docx', code: 'files', diff: 'git' };

function currentSet(): ArtSet {
  if (typeof document === 'undefined') return 'crystal';
  const el = document.documentElement;
  if (el.getAttribute('data-theme') === 'dark') return 'dark';
  return el.getAttribute('data-theme-skin') === 'frost' ? 'crystal' : 'warm';
}

export function surfaceArt(kind: string, set: ArtSet = currentSet()): string | undefined {
  const k = ALIAS[kind] ?? kind;
  return SETS[set][k] ?? SETS.crystal[k];
}

/* 主题切换时图标跟着换 —— 订阅 <html> 的 data-theme / data-theme-skin */
const subscribe = (cb: () => void) => {
  const obs = new MutationObserver(cb);
  obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-theme-skin'] });
  return () => obs.disconnect();
};
export function useArtSet(): ArtSet {
  return useSyncExternalStore(subscribe, currentSet, () => 'crystal' as ArtSet);
}
