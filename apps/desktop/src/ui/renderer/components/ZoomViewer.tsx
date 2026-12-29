import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { defaultIsZh } from '../hooks/useI18n';
import './zoom-viewer.css';

export type ZoomViewerProps = {
  /** 内容: 一张图 (src) 或一段 svg 源码 */
  src?: string;
  svg?: string;
  alt?: string;
  onClose: () => void;
  onCopy?: () => Promise<boolean> | boolean;
  onSave?: () => void;
  zh?: boolean;
};

const MIN = 0.1;
const MAX = 8;
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

export const ZoomViewer: React.FC<ZoomViewerProps> = ({ src, svg, alt, onClose, onCopy, onSave, zh = defaultIsZh() }) => {
  const stageRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const [nat, setNat] = useState<{ w: number; h: number } | null>(null);
  const [view, setView] = useState({ s: 1, x: 0, y: 0 });
  const [fitScale, setFitScale] = useState(1);
  const [closing, setClosing] = useState(false);
  const [hint, setHint] = useState('');
  const drag = useRef<{ x: number; y: number; vx: number; vy: number } | null>(null);

  const close = useCallback(() => {
    setClosing(true);
    window.setTimeout(onClose, 160);
  }, [onClose]);

  /* 量内容的天然尺寸 → 算「适应」倍数, 居中 */
  const fit = useCallback((n = nat) => {
    const stage = stageRef.current;
    if (!stage || !n) return;
    const W = stage.clientWidth - 96;
    const H = stage.clientHeight - 140;
    const s = clamp(Math.min(W / n.w, H / n.h, svg ? 3 : 1), MIN, MAX);
    setFitScale(s);
    setView({ s, x: 0, y: 0 });
  }, [nat, svg]);

  useLayoutEffect(() => {
    if (!svg || !contentRef.current) return;
    const el = contentRef.current.querySelector('svg');
    if (!el) return;
    const vb = el.viewBox?.baseVal;
    const w = vb && vb.width ? vb.width : el.getBoundingClientRect().width;
    const h = vb && vb.height ? vb.height : el.getBoundingClientRect().height;
    el.setAttribute('width', String(w));
    el.setAttribute('height', String(h));
    el.style.maxWidth = 'none';
    const n = { w, h };
    setNat(n);
    fit(n);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [svg]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); close(); }
      else if (e.key === '+' || e.key === '=') setView((v) => ({ ...v, s: clamp(v.s * 1.25, MIN, MAX) }));
      else if (e.key === '-') setView((v) => ({ ...v, s: clamp(v.s / 1.25, MIN, MAX) }));
      else if (e.key === '0') fit();
    };
    const onResize = () => fit();
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', onResize);
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('resize', onResize); };
  }, [close, fit]);

  /* 以指针为中心缩放: 指针下那一点缩放前后位置不变 */
  const zoomAt = (factor: number, cx: number, cy: number) => {
    const stage = stageRef.current;
    if (!stage) return;
    const r = stage.getBoundingClientRect();
    const px = cx - (r.left + r.width / 2);
    const py = cy - (r.top + r.height / 2);
    setView((v) => {
      const s = clamp(v.s * factor, MIN, MAX);
      const k = s / v.s;
      return { s, x: px - (px - v.x) * k, y: py - (py - v.y) * k };
    });
  };

  const onWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    /* 触控板捏合 = ctrlKey + 小 deltaY; 普通滚轮也直接缩放 (查看器里没有别的可滚) */
    const factor = Math.exp(-e.deltaY * (e.ctrlKey ? 0.012 : 0.0022));
    zoomAt(factor, e.clientX, e.clientY);
  };
  const onPointerDown = (e: React.PointerEvent) => {
    if ((e.target as HTMLElement).closest('.nx-zv__bar')) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y };
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    setView((v) => ({ ...v, x: d.vx + (e.clientX - d.x), y: d.vy + (e.clientY - d.y) }));
  };
  const onPointerUp = (e: React.PointerEvent) => {
    const d = drag.current;
    drag.current = null;
    /* 没怎么动 = 点了一下背景 → 关 (点在内容上不关) */
    if (d && Math.abs(e.clientX - d.x) < 3 && Math.abs(e.clientY - d.y) < 3 && !(e.target as HTMLElement).closest('.nx-zv__content')) close();
  };
  const onDouble = (e: React.MouseEvent) => {
    if (Math.abs(view.s - fitScale) < 0.01) zoomAt(2, e.clientX, e.clientY);
    else setView({ s: fitScale, x: 0, y: 0 });
  };

  const flash = (t: string) => { setHint(t); window.setTimeout(() => setHint(''), 1400); };
  const pct = Math.round(view.s * 100);

  return createPortal(
    <div
      className={`nx-zv${closing ? ' is-closing' : ''}`}
      onWheel={onWheel}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onDoubleClick={onDouble}
      role="dialog"
      aria-label={alt || (zh ? '查看大图' : 'Viewer')}
    >
      <div className="nx-zv__stage" ref={stageRef}>
        <div
          className="nx-zv__content"
          ref={contentRef}
          style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.s})` }}
        >
          {svg ? (
            /* 带上 md-mermaid: 节点 / 连线那套定制样式 (markdown-message.css) 在查看器里一样生效 */
            <div className="nx-zv__svg md-mermaid" dangerouslySetInnerHTML={{ __html: svg }} />
          ) : (
            <img
              src={src}
              alt={alt || ''}
              draggable={false}
              onLoad={(e) => {
                const im = e.currentTarget;
                const n = { w: im.naturalWidth || 800, h: im.naturalHeight || 600 };
                setNat(n);
                fit(n);
              }}
            />
          )}
        </div>
      </div>
      <div className="nx-zv__bar" onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
        <button type="button" className="nx-zv__btn" title={zh ? '缩小 (-)' : 'Zoom out (-)'} onClick={() => setView((v) => ({ ...v, s: clamp(v.s / 1.25, MIN, MAX) }))}>
          <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><path d="M3.5 8h9" /></svg>
        </button>
        <span className="nx-zv__pct">{pct}%</span>
        <button type="button" className="nx-zv__btn" title={zh ? '放大 (+)' : 'Zoom in (+)'} onClick={() => setView((v) => ({ ...v, s: clamp(v.s * 1.25, MIN, MAX) }))}>
          <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><path d="M3.5 8h9M8 3.5v9" /></svg>
        </button>
        <span className="nx-zv__sep" />
        <button type="button" className="nx-zv__btn is-text" onClick={() => fit()}>{zh ? '适应' : 'Fit'}</button>
        <button type="button" className="nx-zv__btn is-text" onClick={() => setView({ s: 1, x: 0, y: 0 })}>1:1</button>
        {(onCopy || onSave) && <span className="nx-zv__sep" />}
        {onCopy && (
          <button type="button" className="nx-zv__btn is-text" onClick={async () => { const ok = await onCopy(); flash(ok ? (zh ? '已复制' : 'Copied') : (zh ? '复制失败' : 'Copy failed')); }}>
            {zh ? '复制' : 'Copy'}
          </button>
        )}
        {onSave && <button type="button" className="nx-zv__btn is-text" onClick={onSave}>{zh ? '保存' : 'Save'}</button>}
        <span className="nx-zv__sep" />
        <button type="button" className="nx-zv__btn" title={zh ? '关闭 (Esc)' : 'Close (Esc)'} onClick={close}>
          <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><path d="m4 4 8 8M12 4l-8 8" /></svg>
        </button>
        {hint && <span className="nx-zv__hint">{hint}</span>}
      </div>
    </div>,
    document.body,
  );
};

/** svg 源码 → 下载成文件 */
export function saveSvg(svg: string, name = 'diagram.svg'): void {
  const blob = new Blob([svg], { type: 'image/svg+xml' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

/** svg 源码 → PNG 进剪贴板 (2 倍清晰度) */
export async function copySvgAsPng(svg: string): Promise<boolean> {
  try {
    const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
    const el = doc.documentElement;
    const vb = (el.getAttribute('viewBox') || '').split(/[\s,]+/).map(Number);
    const w = vb[2] || Number(el.getAttribute('width')) || 800;
    const h = vb[3] || Number(el.getAttribute('height')) || 600;
    el.setAttribute('width', String(w));
    el.setAttribute('height', String(h));
    const url = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(el))}`;
    const img = new Image();
    await new Promise<void>((res, rej) => { img.onload = () => res(); img.onerror = () => rej(new Error('load')); img.src = url; });
    const c = document.createElement('canvas');
    c.width = w * 2; c.height = h * 2;
    const ctx = c.getContext('2d');
    if (!ctx) return false;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.scale(2, 2);
    ctx.drawImage(img, 0, 0, w, h);
    const blob = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/png'));
    if (!blob) return false;
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    return true;
  } catch {
    return false;
  }
}
