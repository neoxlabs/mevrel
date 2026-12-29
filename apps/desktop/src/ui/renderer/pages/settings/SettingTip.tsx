import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useI18n } from '../../hooks/useI18n';

interface Props {
  children: React.ReactNode;
  /** popover 对齐方向, default 'left' (从 i 图标左侧延伸) */
  align?: 'left' | 'right';
}

export const SettingTip: React.FC<Props> = ({ children, align = 'left' }) => {
  const { isZh } = useI18n();
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const popRef = useRef<HTMLSpanElement | null>(null);
  const tipId = useId();

  useLayoutEffect(() => {
    if (!open || !btnRef.current) return;
    const place = () => {
      const r = btnRef.current?.getBoundingClientRect();
      if (!r) return;
      const popW = popRef.current?.offsetWidth || 280;
      const popH = popRef.current?.offsetHeight || 96;
      const rawLeft = align === 'right' ? r.right - popW : r.left;
      const left = Math.max(12, Math.min(rawLeft, window.innerWidth - popW - 12));
      const belowTop = r.bottom + 6;
      const top = belowTop + popH > window.innerHeight - 12
        ? Math.max(12, r.top - popH - 6)
        : belowTop;
      setPos({ top, left });
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [open, align]);

  /* 点击外部 / Esc 关闭 — capture 阶段阻止 Esc 冒泡把整个设置页关掉 */
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (btnRef.current?.contains(t) || popRef.current?.contains(t)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.isComposing) {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown, true);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('mousedown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [open]);

  return (
    <span className="setting-tip" style={{ display: 'inline-flex', position: 'relative', verticalAlign: 'middle' }}>
      <button
        ref={btnRef}
        type="button"
        onClick={() => setOpen(o => !o)}
        aria-label={isZh ? '详细说明' : 'More details'}
        aria-expanded={open}
        aria-describedby={open ? tipId : undefined}
        title={isZh ? '详细说明' : 'More details'}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          width: 18,
          height: 18,
          marginLeft: 5,
          padding: 0,
          border: 0,
          borderRadius: '50%',
          background: open
            ? 'color-mix(in srgb, var(--neox-primary-600, #2563eb) 16%, transparent)'
            : 'color-mix(in srgb, var(--neox-fg-primary) 8%, transparent)',
          color: open ? 'var(--neox-primary-600, #2563eb)' : 'var(--neox-fg-secondary, #64748b)',
          cursor: 'pointer',
          fontSize: 11,
          fontWeight: 700,
          lineHeight: 1,
          fontFamily: 'serif',
          fontStyle: 'italic',
          transition: 'background 120ms, color 120ms',
        }}
      >i</button>
      {open && createPortal(
        <span
          ref={popRef}
          id={tipId}
          role="tooltip"
          style={{
            position: 'fixed',
            top: pos?.top ?? -9999,
            left: pos?.left ?? -9999,
            zIndex: 100020,
            padding: '10px 12px',
            background: 'var(--neox-bg-elevated, var(--neox-bg-card, #fff))',
            color: 'var(--neox-fg-secondary, #475569)',
            border: '1px solid var(--neox-line, rgba(15,23,42,0.10))',
            borderRadius: 10,
            fontSize: 12,
            lineHeight: 1.55,
            minWidth: 220,
            maxWidth: 340,
            boxShadow: '0 8px 28px rgba(15,23,42,0.16)',
            whiteSpace: 'normal',
            textAlign: 'left',
            fontWeight: 400,
          }}
        >
          {children}
        </span>,
        document.body,
      )}
    </span>
  );
};

export default SettingTip;
