import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { getGlobalLanguage } from '../hooks/useI18n';
import './mac-traffic-lights.css';

type WindowTileMode =
  | 'left'
  | 'right'
  | 'top'
  | 'bottom'
  | 'fill'
  | 'left-right'
  | 'left-two-thirds'
  | 'quarters'
  | 'center'
  | 'restore';

type NeoxMacWindowApi = {
  windowClose?: () => Promise<unknown> | unknown;
  windowMinimize?: () => Promise<unknown> | unknown;
  windowToggleFullScreen?: () => Promise<boolean> | unknown;
  windowIsFullScreen?: () => Promise<boolean>;
  windowIsFocused?: () => Promise<boolean>;
  windowTile?: (mode: WindowTileMode) => Promise<unknown> | unknown;
  onWindowFullScreenChanged?: (cb: (full: boolean) => void) => () => void;
  onWindowFocusChanged?: (cb: (focused: boolean) => void) => () => void;
};

function getApi(): NeoxMacWindowApi | undefined {
  return (window as unknown as { neox?: NeoxMacWindowApi }).neox;
}

function useDarwinEnabled(): boolean {
  const [enabled, setEnabled] = useState(
    () => typeof document !== 'undefined'
      && document.documentElement.getAttribute('data-platform') === 'darwin',
  );

  useEffect(() => {
    if (enabled || typeof document === 'undefined') return;
    const obs = new MutationObserver(() => {
      if (document.documentElement.getAttribute('data-platform') === 'darwin') {
        setEnabled(true);
        obs.disconnect();
      }
    });
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-platform'] });
    return () => obs.disconnect();
  }, [enabled]);

  return enabled;
}

function useWindowState(enabled: boolean): { fullScreen: boolean; focused: boolean } {
  const [fullScreen, setFullScreen] = useState(false);
  const [focused, setFocused] = useState(() => (typeof document !== 'undefined' ? document.hasFocus() : true));

  useEffect(() => {
    if (!enabled) return;
    const api = getApi();
    let cancelled = false;
    void api?.windowIsFullScreen?.().then((v) => {
      if (!cancelled && typeof v === 'boolean') setFullScreen(v);
    });
    void api?.windowIsFocused?.().then((v) => {
      if (!cancelled && typeof v === 'boolean') setFocused(v);
    });
    const offFull = api?.onWindowFullScreenChanged?.((v) => setFullScreen(!!v));
    const offFocus = api?.onWindowFocusChanged?.((v) => setFocused(!!v));
    /* 在 Electron 下只信任主进程 BrowserWindow 焦点态 —— 点进内嵌 webview / iframe 会触发
     * 宿主页面 DOM blur，但窗口本身仍处于激活态，不能误把红绿灯变灰。仅纯浏览器预览退回 DOM 事件。 */
    if (offFocus) {
      return () => {
        cancelled = true;
        offFull?.();
        offFocus();
      };
    }
    const onFocus = () => setFocused(true);
    const onBlur = () => setFocused(false);
    window.addEventListener('focus', onFocus);
    window.addEventListener('blur', onBlur);
    return () => {
      cancelled = true;
      offFull?.();
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('blur', onBlur);
    };
  }, [enabled]);

  return { fullScreen, focused };
}

function useOptionPressed(enabled: boolean): boolean {
  const [alt, setAlt] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    const onDown = (e: KeyboardEvent) => { if (e.key === 'Alt') setAlt(true); };
    const onUp = (e: KeyboardEvent) => { if (e.key === 'Alt') setAlt(false); };
    const onBlur = () => setAlt(false);
    window.addEventListener('keydown', onDown);
    window.addEventListener('keyup', onUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onDown);
      window.removeEventListener('keyup', onUp);
      window.removeEventListener('blur', onBlur);
    };
  }, [enabled]);
  return alt;
}

interface TileOption {
  mode: WindowTileMode;
  labelEn: string;
  labelZh: string;
  renderIcon: () => React.ReactNode;
}

const MOVE_RESIZE_ITEMS: TileOption[] = [
  {
    mode: 'left',
    labelEn: 'Left',
    labelZh: '左半屏',
    renderIcon: () => (
      <svg width="30" height="22" viewBox="0 0 30 22" fill="none" aria-hidden>
        <rect x="1.5" y="1.5" width="27" height="19" rx="3.5" stroke="currentColor" strokeWidth="1.6" />
        <rect x="4" y="4" width="10.2" height="14" rx="1.6" fill="currentColor" />
      </svg>
    ),
  },
  {
    mode: 'right',
    labelEn: 'Right',
    labelZh: '右半屏',
    renderIcon: () => (
      <svg width="30" height="22" viewBox="0 0 30 22" fill="none" aria-hidden>
        <rect x="1.5" y="1.5" width="27" height="19" rx="3.5" stroke="currentColor" strokeWidth="1.6" />
        <rect x="15.8" y="4" width="10.2" height="14" rx="1.6" fill="currentColor" />
      </svg>
    ),
  },
  {
    mode: 'top',
    labelEn: 'Top',
    labelZh: '上半屏',
    renderIcon: () => (
      <svg width="30" height="22" viewBox="0 0 30 22" fill="none" aria-hidden>
        <rect x="1.5" y="1.5" width="27" height="19" rx="3.5" stroke="currentColor" strokeWidth="1.6" />
        <rect x="4" y="4" width="22" height="6.2" rx="1.5" fill="currentColor" />
      </svg>
    ),
  },
  {
    mode: 'bottom',
    labelEn: 'Bottom',
    labelZh: '下半屏',
    renderIcon: () => (
      <svg width="30" height="22" viewBox="0 0 30 22" fill="none" aria-hidden>
        <rect x="1.5" y="1.5" width="27" height="19" rx="3.5" stroke="currentColor" strokeWidth="1.6" />
        <rect x="4" y="11.8" width="22" height="6.2" rx="1.5" fill="currentColor" />
      </svg>
    ),
  },
];

const FILL_ARRANGE_ITEMS: TileOption[] = [
  {
    mode: 'fill',
    labelEn: 'Fill',
    labelZh: '填满屏幕',
    renderIcon: () => (
      <svg width="30" height="22" viewBox="0 0 30 22" fill="none" aria-hidden>
        <rect x="1.5" y="1.5" width="27" height="19" rx="3.5" stroke="currentColor" strokeWidth="1.6" />
        <rect x="4" y="4" width="22" height="14" rx="1.6" fill="currentColor" />
      </svg>
    ),
  },
  {
    mode: 'left-right',
    labelEn: 'Left & Right',
    labelZh: '左右分屏',
    renderIcon: () => (
      <svg width="30" height="22" viewBox="0 0 30 22" fill="none" aria-hidden>
        <rect x="1.5" y="1.5" width="27" height="19" rx="3.5" stroke="currentColor" strokeWidth="1.6" />
        <rect x="4" y="4" width="10.2" height="14" rx="1.6" fill="currentColor" />
        <rect x="15.8" y="4" width="10.2" height="14" rx="1.6" fill="currentColor" opacity="0.32" />
      </svg>
    ),
  },
  {
    mode: 'left-two-thirds',
    labelEn: 'Main & Side',
    labelZh: '主辅分栏',
    renderIcon: () => (
      <svg width="30" height="22" viewBox="0 0 30 22" fill="none" aria-hidden>
        <rect x="1.5" y="1.5" width="27" height="19" rx="3.5" stroke="currentColor" strokeWidth="1.6" />
        <rect x="4" y="4" width="11.4" height="14" rx="1.6" fill="currentColor" />
        <rect x="17" y="4" width="9" height="6.2" rx="1.4" fill="currentColor" opacity="0.32" />
        <rect x="17" y="11.8" width="9" height="6.2" rx="1.4" fill="currentColor" opacity="0.32" />
      </svg>
    ),
  },
  {
    mode: 'quarters',
    labelEn: 'Quarters',
    labelZh: '四象限',
    renderIcon: () => (
      <svg width="30" height="22" viewBox="0 0 30 22" fill="none" aria-hidden>
        <rect x="1.5" y="1.5" width="27" height="19" rx="3.5" stroke="currentColor" strokeWidth="1.6" />
        <rect x="4" y="4" width="10.2" height="6.2" rx="1.4" fill="currentColor" />
        <rect x="15.8" y="4" width="10.2" height="6.2" rx="1.4" fill="currentColor" />
        <rect x="4" y="11.8" width="10.2" height="6.2" rx="1.4" fill="currentColor" />
        <rect x="15.8" y="11.8" width="10.2" height="6.2" rx="1.4" fill="currentColor" />
      </svg>
    ),
  },
];

const POPOVER_OPEN_DELAY_MS = 340;
const POPOVER_CLOSE_DELAY_MS = 220;

/**
 * macOS 自绘红绿灯（含绿灯悬停 Move & Resize / Fill & Arrange / Full Screen 液态玻璃浮层）。
 * - 摆脱 macOS 26 Tahoe 放大后的原生 14pt 红绿灯，收起侧栏可贴齐 WeChat 级 60px 精致窄轨
 * - Portal 到 document.body，覆盖欢迎 / 登录 / 引导 / 设置 / 主工作台全部页面
 * - 进入原生全屏时自动隐藏，由系统菜单栏接管
 */
export const MacTrafficLights: React.FC = () => {
  const enabled = useDarwinEnabled();
  const { fullScreen, focused } = useWindowState(enabled);
  const altPressed = useOptionPressed(enabled);
  const [groupHovered, setGroupHovered] = useState(false);
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [hoverHint, setHoverHint] = useState<{ section: 'move' | 'fill'; label: string } | null>(null);

  const rootRef = useRef<HTMLDivElement | null>(null);
  const openTimerRef = useRef<number | null>(null);
  const closeTimerRef = useRef<number | null>(null);

  const clearTimers = useCallback(() => {
    if (openTimerRef.current !== null) {
      window.clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const closePopoverNow = useCallback(() => {
    clearTimers();
    setPopoverOpen(false);
    setHoverHint(null);
  }, [clearTimers]);

  const scheduleOpenPopover = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    if (popoverOpen || openTimerRef.current !== null) return;
    openTimerRef.current = window.setTimeout(() => {
      openTimerRef.current = null;
      setPopoverOpen(true);
    }, POPOVER_OPEN_DELAY_MS);
  }, [popoverOpen]);

  const scheduleClosePopover = useCallback(() => {
    if (openTimerRef.current !== null) {
      window.clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
    if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current);
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      setPopoverOpen(false);
      setHoverHint(null);
    }, POPOVER_CLOSE_DELAY_MS);
  }, []);

  const cancelScheduledClose = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  useEffect(() => clearTimers, [clearTimers]);

  useEffect(() => {
    if (!enabled || fullScreen) {
      document.documentElement.removeAttribute('data-custom-traffic-lights');
      closePopoverNow();
      return;
    }
    document.documentElement.setAttribute('data-custom-traffic-lights', '1');
    return () => {
      document.documentElement.removeAttribute('data-custom-traffic-lights');
    };
  }, [enabled, fullScreen, closePopoverNow]);

  useEffect(() => {
    if (!popoverOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        closePopoverNow();
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closePopoverNow();
    };
    const onBlur = () => closePopoverNow();
    window.addEventListener('mousedown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('mousedown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('blur', onBlur);
    };
  }, [popoverOpen, closePopoverNow]);

  if (!enabled || fullScreen) return null;

  const isZh = getGlobalLanguage() === 'zh';
  const api = getApi();
  const isUnfocused = !focused && !groupHovered && !popoverOpen;

  const handleTile = (mode: WindowTileMode) => {
    closePopoverNow();
    void api?.windowTile?.(mode);
  };

  const handleGreenClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    closePopoverNow();
    if (e.altKey || altPressed) {
      void api?.windowTile?.('fill');
    } else {
      void api?.windowToggleFullScreen?.();
    }
  };

  const node = (
    <div
      ref={rootRef}
      className={`nx-mac-tl${isUnfocused ? ' is-unfocused' : ''}${groupHovered || popoverOpen ? ' is-hovered' : ''}${popoverOpen ? ' is-popover-open' : ''}`}
      role="group"
      aria-label={isZh ? '窗口控制' : 'Window controls'}
      onMouseEnter={() => setGroupHovered(true)}
      onMouseLeave={() => {
        setGroupHovered(false);
        scheduleClosePopover();
      }}
    >
      <div className="nx-mac-tl__dots">
        <button
          type="button"
          className="nx-mac-tl__dot nx-mac-tl__dot--close"
          aria-label={isZh ? '关闭窗口' : 'Close window'}
          onMouseEnter={closePopoverNow}
          onClick={() => {
            closePopoverNow();
            void api?.windowClose?.();
          }}
        >
          <svg className="nx-mac-tl__glyph" width="8" height="8" viewBox="0 0 8 8" fill="none" aria-hidden>
            <path d="M1.9 1.9L6.1 6.1M6.1 1.9L1.9 6.1" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
          </svg>
        </button>

        <button
          type="button"
          className="nx-mac-tl__dot nx-mac-tl__dot--min"
          aria-label={isZh ? '最小化' : 'Minimize'}
          onMouseEnter={closePopoverNow}
          onClick={() => {
            closePopoverNow();
            void api?.windowMinimize?.();
          }}
        >
          <svg className="nx-mac-tl__glyph" width="8" height="8" viewBox="0 0 8 8" fill="none" aria-hidden>
            <path d="M1.5 4h5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
          </svg>
        </button>

        <button
          type="button"
          className="nx-mac-tl__dot nx-mac-tl__dot--zoom"
          aria-label={altPressed ? (isZh ? '填满屏幕' : 'Fill screen') : (isZh ? '全屏或分屏' : 'Full screen or tile')}
          aria-expanded={popoverOpen}
          aria-haspopup="menu"
          onMouseEnter={scheduleOpenPopover}
          onMouseLeave={scheduleClosePopover}
          onClick={handleGreenClick}
        >
          {altPressed ? (
            <svg className="nx-mac-tl__glyph" width="8" height="8" viewBox="0 0 8 8" fill="none" aria-hidden>
              <path d="M4 1.5v5M1.5 4h5" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
            </svg>
          ) : (
            <svg className="nx-mac-tl__glyph nx-mac-tl__glyph--fs" width="8" height="8" viewBox="0 0 8 8" fill="none" aria-hidden>
              <path d="M6.4 1.6H3.2L6.4 4.8V1.6Z" fill="currentColor" />
              <path d="M1.6 6.4H4.8L1.6 3.2V6.4Z" fill="currentColor" />
            </svg>
          )}
        </button>
      </div>

      {popoverOpen && (
        <div
          className="nx-mac-tl__pop"
          role="menu"
          aria-label={isZh ? '窗口排列' : 'Window tiling'}
          onMouseEnter={cancelScheduledClose}
          onMouseLeave={scheduleClosePopover}
        >
          <svg className="nx-mac-tl__beak" width="22" height="9" viewBox="0 0 22 9" fill="none" aria-hidden>
            <path
              className="nx-mac-tl__beak-fill"
              d="M0 9C5.5 9 8.2 1.2 11 1.2C13.8 1.2 16.5 9 22 9H0Z"
            />
            <path
              className="nx-mac-tl__beak-stroke"
              d="M0.5 8.75C5.6 8.5 8.2 1.2 11 1.2C13.8 1.2 16.4 8.5 21.5 8.75"
              strokeWidth="0.75"
              strokeLinecap="round"
            />
          </svg>

          <div className="nx-mac-tl__section">
            <div className="nx-mac-tl__head">
              <span>{isZh ? '移动与调整大小' : 'Move & Resize'}</span>
              {hoverHint?.section === 'move' && (
                <span className="nx-mac-tl__hint">{hoverHint.label}</span>
              )}
            </div>
            <div className="nx-mac-tl__grid">
              {MOVE_RESIZE_ITEMS.map((item) => {
                const label = isZh ? item.labelZh : item.labelEn;
                return (
                  <button
                    key={item.mode}
                    type="button"
                    role="menuitem"
                    className="nx-mac-tl__tile"
                    aria-label={label}
                    onMouseEnter={() => setHoverHint({ section: 'move', label })}
                    onMouseLeave={() => setHoverHint(null)}
                    onClick={() => handleTile(item.mode)}
                  >
                    {item.renderIcon()}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="nx-mac-tl__sep" />

          <div className="nx-mac-tl__section">
            <div className="nx-mac-tl__head">
              <span>{isZh ? '填充与排列' : 'Fill & Arrange'}</span>
              {hoverHint?.section === 'fill' && (
                <span className="nx-mac-tl__hint">{hoverHint.label}</span>
              )}
            </div>
            <div className="nx-mac-tl__grid">
              {FILL_ARRANGE_ITEMS.map((item) => {
                const label = isZh ? item.labelZh : item.labelEn;
                return (
                  <button
                    key={item.mode}
                    type="button"
                    role="menuitem"
                    className="nx-mac-tl__tile"
                    aria-label={label}
                    onMouseEnter={() => setHoverHint({ section: 'fill', label })}
                    onMouseLeave={() => setHoverHint(null)}
                    onClick={() => handleTile(item.mode)}
                  >
                    {item.renderIcon()}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="nx-mac-tl__sep" />

          <button
            type="button"
            role="menuitem"
            className="nx-mac-tl__foot"
            onClick={() => {
              closePopoverNow();
              void api?.windowToggleFullScreen?.();
            }}
          >
            <svg className="nx-mac-tl__foot-ic" width="16" height="14" viewBox="0 0 16 14" fill="none" aria-hidden>
              <rect x="1.25" y="1.5" width="13.5" height="11" rx="2.2" stroke="currentColor" strokeWidth="1.4" />
              <path d="M8 1.8v10.4" stroke="currentColor" strokeWidth="1.25" />
            </svg>
            <span className="nx-mac-tl__foot-label">{isZh ? '进入全屏' : 'Full Screen'}</span>
            <svg className="nx-mac-tl__foot-chev" width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden>
              <path d="M4.5 2.75L7.75 6L4.5 9.25" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        </div>
      )}
    </div>
  );

  return createPortal(node, document.body);
};
