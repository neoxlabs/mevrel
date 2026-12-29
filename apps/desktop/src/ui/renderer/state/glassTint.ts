import { useEffect, useState } from 'react';

export type GlassTint = 'none' | 'gold' | 'ocean' | 'violet' | 'aurora';
export const GLASS_TINTS: GlassTint[] = ['none', 'gold', 'ocean', 'violet', 'aurora'];
/* 稿上黑玻璃就是黑金那种: 默认它 */
export const DEFAULT_GLASS_TINT: GlassTint = 'gold';
const KEY = 'neox.glassTint';
const EVENT = 'neox:glass-tint';

export const GLASS_TINT_LABEL: Record<'dark' | 'light', Record<GlassTint, { zh: string; en: string }>> = {
  dark: {
    none: { zh: '纯黑', en: 'Black' },
    gold: { zh: '黑金', en: 'Black gold' },
    ocean: { zh: '深海', en: 'Deep sea' },
    violet: { zh: '暮紫', en: 'Dusk' },
    aurora: { zh: '极光', en: 'Aurora' },
  },
  light: {
    none: { zh: '纯白', en: 'White' },
    gold: { zh: '香槟', en: 'Champagne' },
    ocean: { zh: '晴空', en: 'Clear sky' },
    violet: { zh: '丁香', en: 'Lilac' },
    aurora: { zh: '薄荷', en: 'Mint' },
  },
};

/* 背景配色的小圆片 (跟 glass-tint.css 同一组颜色, 缩成两三个色停); 设置页和 ⌘K 共用 */
export const GLASS_TINT_SWATCH: Record<'dark' | 'light', Record<GlassTint, string>> = {
  dark: {
    none: '#1e1e1e',
    gold: 'linear-gradient(180deg, #2f3544 0%, #232120 45%, #5a3b1f 100%)',
    ocean: 'linear-gradient(180deg, #284270 0%, #1c2028 55%, #55391f 100%)',
    violet: 'linear-gradient(180deg, #3d3474 0%, #241f2c 55%, #552c48 100%)',
    aurora: 'linear-gradient(180deg, #1d5244 0%, #1c2329 55%, #263c60 100%)',
  },
  light: {
    none: '#fbfcfd',
    gold: 'linear-gradient(180deg, #efe9df 0%, #f3e3d0 100%)',
    ocean: 'linear-gradient(180deg, #bcd4ee 0%, #eceef0 55%, #f8d9bf 100%)',
    violet: 'linear-gradient(180deg, #d6d1f0 0%, #f4dfe8 100%)',
    aurora: 'linear-gradient(180deg, #cde9e1 0%, #d9e5f4 100%)',
  },
};

/** 哪张主题包认背景配色: 黑玻璃 → 深色那组, 白玻璃 → 浅色那组, 其他不认 */
export function glassTintFamily(packId: string): 'dark' | 'light' | null {
  return packId === 'obsidian' ? 'dark' : packId === 'frost' ? 'light' : null;
}

export const isGlassTint =(v: unknown): v is GlassTint => typeof v === 'string' && (GLASS_TINTS as string[]).includes(v);

export function getGlassTint(): GlassTint {
  try { const v = window.localStorage.getItem(KEY); if (isGlassTint(v)) return v; } catch { /* ignore */ }
  return DEFAULT_GLASS_TINT;
}

export function applyGlassTint(t: GlassTint = getGlassTint()): void {
  if (typeof document === 'undefined') return;
  document.documentElement.setAttribute('data-glass-tint', t);
}

export function setGlassTint(t: GlassTint): void {
  try { window.localStorage.setItem(KEY, t); } catch { /* ignore */ }
  applyGlassTint(t);
  window.dispatchEvent(new CustomEvent(EVENT, { detail: t }));
}

export function useGlassTint(): [GlassTint, (t: GlassTint) => void] {
  const [t, setT] = useState<GlassTint>(() => getGlassTint());
  useEffect(() => {
    const sync = () => setT(getGlassTint());
    window.addEventListener(EVENT, sync);
    window.addEventListener('storage', sync);
    return () => { window.removeEventListener(EVENT, sync); window.removeEventListener('storage', sync); };
  }, []);
  return [t, setGlassTint];
}

export type CardGlass = 'solid' | 'frost' | 'clear';
export const CARD_GLASS_LEVELS: CardGlass[] = ['solid', 'frost', 'clear'];
export const CARD_GLASS_LABEL: Record<CardGlass, { zh: string; en: string }> = {
  solid: { zh: '实色', en: 'Solid' },
  frost: { zh: '磨砂', en: 'Frosted' },
  clear: { zh: '通透', en: 'Clear' },
};
const CARD_KEY = 'neox.cardGlass';
const CARD_EVENT = 'neox:card-glass';
const isCardGlass = (v: unknown): v is CardGlass => typeof v === 'string' && (CARD_GLASS_LEVELS as string[]).includes(v);

export function getCardGlass(): CardGlass {
  try { const v = window.localStorage.getItem(CARD_KEY); if (isCardGlass(v)) return v; } catch { /* ignore */ }
  return 'frost';
}

export function applyCardGlass(v: CardGlass = getCardGlass()): void {
  if (typeof document === 'undefined') return;
  document.documentElement.setAttribute('data-card-glass', v);
}

export function setCardGlass(v: CardGlass): void {
  try { window.localStorage.setItem(CARD_KEY, v); } catch { /* ignore */ }
  applyCardGlass(v);
  window.dispatchEvent(new CustomEvent(CARD_EVENT, { detail: v }));
}

export function useCardGlass(): [CardGlass, (v: CardGlass) => void] {
  const [v, setV] = useState<CardGlass>(() => getCardGlass());
  useEffect(() => {
    const sync = () => setV(getCardGlass());
    window.addEventListener(CARD_EVENT, sync);
    window.addEventListener('storage', sync);
    return () => { window.removeEventListener(CARD_EVENT, sync); window.removeEventListener('storage', sync); };
  }, []);
  return [v, setCardGlass];
}
