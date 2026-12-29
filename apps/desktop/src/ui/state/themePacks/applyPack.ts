/* ============================================================
 * applyThemePack — 把 ThemePack 应用到 DOM
 *
 * 三件事:
 *   1) data-theme-pack="{id}"     — 让 CSS 文件可挂钩特殊视觉
 *   2) data-theme="{light|dark}"   — 沿用 base.css 的明暗规则
 *   3) 注入 CSS 变量到 :root.style (所有内置包统一走数据驱动)
 *   4) 壁纸: --wallpaper-image 变量, body::before 消费
 *
 * 关键设计:
 *   - 注入到 :root 的 inline style, 优先级最高
 *   - 老的 data-theme-preset 只做迁移兜底, 运行时一律清掉避免旧 CSS 误激活
 *   - 切换时先清掉旧 pack 设的 vars (避免残留)
 * ============================================================ */

import type { ThemePack, ThemePackTokens } from './types';

/* token key → CSS 变量名映射 (全套) */
const TOKEN_TO_VAR: Array<[keyof ThemePackTokens, string]> = [
  ['bgCanvas',    '--neox-bg-canvas'],
  ['bgPanel',     '--neox-bg-panel'],
  ['bgCard',      '--neox-bg-card'],
  ['bgElevated',  '--neox-bg-elevated'],
  ['bgMuted',     '--neox-bg-muted'],
  ['bgHover',     '--neox-bg-hover'],
  ['bgSunken',    '--neox-bg-sunken'],

  ['primary900',  '--neox-primary-900'],
  ['primary800',  '--neox-primary-800'],
  ['primary700',  '--neox-primary-700'],
  ['primary600',  '--neox-primary-600'],
  ['primary500',  '--neox-primary-500'],
  ['primary400',  '--neox-primary-400'],
  ['primary300',  '--neox-primary-300'],
  ['primary200',  '--neox-primary-200'],
  ['primary100',  '--neox-primary-100'],
  ['primary50',   '--neox-primary-50'],
  ['primary25',   '--neox-primary-25'],
  ['primaryRing', '--neox-primary-ring'],

  ['fgPrimary',   '--neox-fg-primary'],
  ['fgSecondary', '--neox-fg-secondary'],
  ['fgMuted',     '--neox-fg-muted'],
  ['fgHint',      '--neox-fg-hint'],
  ['fgInvert',    '--neox-fg-invert'],
  ['fgCode',      '--neox-fg-code'],

  ['line',        '--neox-line'],
  ['lineSoft',    '--neox-line-soft'],
  ['lineStrong',  '--neox-line-strong'],
  ['lineSubtle',  '--neox-line-subtle'],

  ['warn',        '--neox-warn'],
  ['warnSoft',    '--neox-warn-soft'],
  ['warnInk',     '--neox-warn-ink'],
  ['err',         '--neox-err'],
  ['errSoft',     '--neox-err-soft'],
  ['errInk',      '--neox-err-ink'],
  ['ok',          '--neox-ok'],
  ['okSoft',      '--neox-ok-soft'],
  ['okInk',       '--neox-ok-ink'],

  ['glassBg',     '--glass-bg'],
  ['glassBorder', '--glass-border'],
  ['cardBg',      '--card-bg'],
  ['cardBorder',  '--card-border'],

  ['shadow1',     '--neox-shadow-1'],
  ['shadow2',     '--neox-shadow-2'],
  ['shadow3',     '--neox-shadow-3'],
];

/* 同时把一些 legacy CSS 还在用的变量也派生过去 (text-accent / border-accent / accent-{50..900}) */
const LEGACY_VAR_MAP: Array<[keyof ThemePackTokens, string]> = [
  ['primary600',  '--text-accent'],
  ['primary600',  '--accent-500'],
  ['primary500',  '--accent-400'],
  ['primary700',  '--accent-600'],
  ['primary800',  '--accent-700'],
  ['primary900',  '--accent-800'],
  ['primary400',  '--accent-300'],
  ['primary300',  '--accent-200'],
  ['primary200',  '--accent-100'],
  ['primary100',  '--accent-50'],
  ['bgCanvas',    '--bg-primary'],
  ['bgPanel',     '--bg-secondary'],
  ['bgElevated',  '--bg-elevated'],
  ['bgHover',     '--bg-hover'],
  ['fgPrimary',   '--text-primary'],
  ['fgSecondary', '--text-secondary'],
  ['fgMuted',     '--text-tertiary'],
  ['fgHint',      '--text-muted'],
  ['line',        '--border-default'],
  ['lineSubtle',  '--border-subtle'],
  ['shadow2',     '--shadow-md'],
  ['shadow1',     '--shadow-sm'],
  ['shadow3',     '--shadow-lg'],
];

/* 记下我们设过的所有变量, 切换时清掉 (避免上一个 pack 的色残留) */
const APPLIED_VARS = new Set<string>([
  ...TOKEN_TO_VAR.map(([, v]) => v),
  ...LEGACY_VAR_MAP.map(([, v]) => v),
  '--glass-blur',
  '--glass-saturate',
  '--wallpaper-image',
  '--theme-pack-overlay',
]);

/* 清掉 :root 上所有我们注入过的 inline CSS 变量 */
const clearInlineVars = (el: HTMLElement) => {
  for (const v of APPLIED_VARS) el.style.removeProperty(v);
};

/* 应用一个 data-driven pack 的 tokens 到 :root */
const injectTokens = (el: HTMLElement, tokens: ThemePackTokens) => {
  /* important: 压过 theme-packs.css 里 :root[data-theme-pack][data-theme=dark]
   * 的 --neox-bg-canvas:#111216 !important, 否则暮云青/海月等彩暗色全被洗成同灰. */
  for (const [k, varName] of TOKEN_TO_VAR) {
    const val = tokens[k];
    if (val != null) el.style.setProperty(varName, String(val), 'important');
  }
  for (const [k, varName] of LEGACY_VAR_MAP) {
    const val = tokens[k];
    if (val != null) el.style.setProperty(varName, String(val), 'important');
  }
};

let _lastAppliedSignature = '';
let _lastAppliedVars = new Map<string, string>();
let _themeSwitchRaf1 = 0;
let _themeSwitchRaf2 = 0;

/* 切主题期间临时禁用全局 transition 一帧，避免数百个元素同时发起色值/背景过渡导致主线程掉帧 */
const beginThemeSwitchFreeze = (root: HTMLElement): void => {
  if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') return;
  if (_themeSwitchRaf1) window.cancelAnimationFrame(_themeSwitchRaf1);
  if (_themeSwitchRaf2) window.cancelAnimationFrame(_themeSwitchRaf2);
  root.setAttribute('data-theme-switching', '1');
  _themeSwitchRaf1 = window.requestAnimationFrame(() => {
    _themeSwitchRaf1 = 0;
    _themeSwitchRaf2 = window.requestAnimationFrame(() => {
      _themeSwitchRaf2 = 0;
      root.removeAttribute('data-theme-switching');
    });
  });
};

/* 主入口 — 给定 pack, 一行应用 (所有包统一走数据驱动管线) */
export const applyThemePack = (pack: ThemePack): void => {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  /* PERF P0-8: 签名去重 —— getLastState() 返回与启动初态一致的主题时，跳过全量清写 85 个 :root 变量导致的二次 170K 行样式重算 */
  const sig = `${pack.id}|${pack.mode}|${pack.cssBase ?? ''}|${pack.glass.blur}|${pack.glass.saturate}|${pack.wallpaper?.kind ?? ''}|${pack.wallpaper?.value ?? ''}|${pack.wallpaper?.overlay ?? ''}`;
  if (
    sig === _lastAppliedSignature &&
    root.getAttribute('data-theme-skin') === pack.id &&
    root.getAttribute('data-theme') === pack.mode
  ) {
    return;
  }
  const isSwitch = _lastAppliedSignature !== '';
  _lastAppliedSignature = sig;

  if (isSwitch) beginThemeSwitchFreeze(root);

  /* legacy 时代设过的 data-theme-preset 一律清除, 防止老 CSS 文件 (如还存在) 误激活 */
  if (root.hasAttribute('data-theme-preset')) root.removeAttribute('data-theme-preset');

  /* 1. 数据属性 */
  const nextPackAttr = pack.cssBase ?? pack.id;
  if (root.getAttribute('data-theme-pack') !== nextPackAttr) root.setAttribute('data-theme-pack', nextPackAttr);
  if (root.getAttribute('data-theme-skin') !== pack.id) root.setAttribute('data-theme-skin', pack.id);
  if (root.getAttribute('data-theme') !== pack.mode) root.setAttribute('data-theme', pack.mode);
  const nextWallpaperAttr = pack.wallpaper?.kind ?? 'none';
  if (root.getAttribute('data-theme-wallpaper') !== nextWallpaperAttr) {
    root.setAttribute('data-theme-wallpaper', nextWallpaperAttr);
  }

  /* 2. 增量同步 CSS 变量: 仅更新变化项、仅删除新主题不再使用的旧项，避免全量清 85 个再写 85 个 */
  const nextVars = new Map<string, { val: string; important: boolean }>();
  if (pack.tokens) {
    for (const [k, varName] of TOKEN_TO_VAR) {
      const val = pack.tokens[k];
      if (val != null) nextVars.set(varName, { val: String(val), important: true });
    }
    for (const [k, varName] of LEGACY_VAR_MAP) {
      const val = pack.tokens[k];
      if (val != null) nextVars.set(varName, { val: String(val), important: true });
    }
  }
  nextVars.set('--glass-blur', { val: `${pack.glass.blur}px`, important: false });
  nextVars.set('--glass-saturate', { val: `${pack.glass.saturate}%`, important: false });
  if (pack.wallpaper) {
    nextVars.set('--wallpaper-image', { val: pack.wallpaper.value, important: false });
    if (pack.wallpaper.overlay) {
      nextVars.set('--theme-pack-overlay', { val: pack.wallpaper.overlay, important: false });
    }
  }

  if (!isSwitch) {
    clearInlineVars(root);
  } else {
    for (const prevVar of _lastAppliedVars.keys()) {
      if (!nextVars.has(prevVar)) root.style.removeProperty(prevVar);
    }
  }

  const appliedNext = new Map<string, string>();
  for (const [varName, entry] of nextVars) {
    const serialized = `${entry.val}|${entry.important ? '1' : '0'}`;
    appliedNext.set(varName, serialized);
    if (!isSwitch || _lastAppliedVars.get(varName) !== serialized) {
      if (entry.important) root.style.setProperty(varName, entry.val, 'important');
      else root.style.setProperty(varName, entry.val);
    }
  }
  _lastAppliedVars = appliedNext;

  /* 5. 通知 Windows 标题栏控件与玻璃态同步。切主题时延后到 rAF 避免同步监听在 click 帧内触发二次重排。 */
  const dispatchApplied = () => {
    try {
      window.dispatchEvent(new CustomEvent('neox:theme-pack-applied', {
        detail: { packId: pack.id, mode: pack.mode },
      }));
    } catch { /* non-browser / 测试环境 */ }
  };
  if (isSwitch && typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
    window.requestAnimationFrame(dispatchApplied);
  } else {
    dispatchApplied();
  }
};

