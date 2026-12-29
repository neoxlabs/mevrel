import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { usePanelLayout, useActivePanelTab, setPanelLayout, setActiveTab } from '../../state/panelLayoutStore';
import { useSuppressBrowserView } from './viewers/useSuppressBrowserView';
import { installSurfaceSwapDrag, setPanelLayoutAnimated } from '../../state/panelSwapMotion';

const ICON = { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, strokeLinejoin: 'round' as const, 'aria-hidden': true };

export const SurfaceLayoutButtons: React.FC<{ isZh: boolean }> = ({ isZh }) => {
  const layout = usePanelLayout();
  const tab = useActivePanelTab();
  const [open, setOpen] = useState(false);
  /* 菜单 portal 到 body、fixed 定位: Surface 顶栏是 overflow:hidden 的, 挂在里面会被裁掉; 内嵌浏览器 (原生层) 也会盖住它 */
  const [pos, setPos] = useState<{ top: number; right: number } | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  useSuppressBrowserView(open, menuRef);
  /* 拖 Surface 顶栏空白处换边 (panelSwapMotion.installSurfaceSwapDrag) —— 这颗按钮就长在顶栏里, 顺手挂上 */
  useEffect(() => {
    const chrome = rootRef.current?.closest('.sfc-chrome');
    return chrome instanceof HTMLElement ? installSurfaceSwapDrag(chrome) : undefined;
  }, []);
  const toggle = () => {
    if (open) { setOpen(false); return; }
    const r = rootRef.current?.getBoundingClientRect();
    if (r) setPos({ top: r.bottom + 4, right: Math.max(8, window.innerWidth - r.right) });
    setOpen(true);
  };
  const items = [
    {
      key: 'dock', on: layout === 'split', label: isZh ? '停靠在右' : 'Dock right',
      go: () => setPanelLayoutAnimated('split'),
      icon: <svg {...ICON}><rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2" /><rect x="9.5" y="4" width="3.5" height="8" rx="0.8" fill="currentColor" opacity="0.32" stroke="none" /><path d="M9.2 3v10" /></svg>,
    },
    {
      key: 'dock-left', on: layout === 'swap', label: isZh ? '停靠在左' : 'Dock left',
      go: () => setPanelLayoutAnimated('swap'),
      icon: <svg {...ICON}><rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2" /><rect x="3" y="4" width="3.5" height="8" rx="0.8" fill="currentColor" opacity="0.32" stroke="none" /><path d="M6.8 3v10" /></svg>,
    },
    {
      key: 'float', on: layout === 'float', label: isZh ? '悬浮' : 'Float',
      go: () => setPanelLayout('float'),
      icon: <svg {...ICON}><rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2" opacity=".45" /><rect x="6.5" y="5.5" width="6" height="5" rx="1.2" /></svg>,
    },
    {
      key: 'expand', on: layout === 'tabs' && tab === 'surface', label: isZh ? '展开铺满' : 'Expand',
      go: () => { setPanelLayout('tabs'); setActiveTab('surface'); },
      icon: <svg {...ICON}><path d="M9.5 2.5h4v4M6.5 13.5h-4v-4M13.5 2.5 9 7M2.5 13.5 7 9" /></svg>,
    },
  ];
  const cur = items.find((it) => it.on) ?? items[0]!;

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!rootRef.current?.contains(t) && !menuRef.current?.contains(t)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('mousedown', onDown, true);
    window.addEventListener('keydown', onKey);
    return () => { window.removeEventListener('mousedown', onDown, true); window.removeEventListener('keydown', onKey); };
  }, [open]);

  const label = isZh ? `布局：${cur.label}` : `Layout: ${cur.label}`;
  return (
    <div className="sfc-chrome__layout" ref={rootRef}>
      <button
        type="button"
        className={`sfc-chrome__layout-btn${open ? ' is-open' : ''}`}
        title={label}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={toggle}
      >
        {cur.icon}
      </button>
      {open && pos && createPortal(
        <div className="sfc-chrome__layout-menu" role="menu" ref={menuRef} style={{ top: pos.top, right: pos.right }}>
          {items.map((it) => (
            <button
              key={it.key}
              type="button"
              role="menuitemradio"
              aria-checked={it.on}
              className={`sfc-chrome__layout-item${it.on ? ' is-on' : ''}`}
              onClick={() => { setOpen(false); if (!it.on) it.go(); }}
            >
              {it.icon}<span>{it.label}</span>
              {it.on && <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="m3.5 8.2 3 3 6-6.4" /></svg>}
            </button>
          ))}
        </div>,
        document.body,
      )}
    </div>
  );
};

export default SurfaceLayoutButtons;
