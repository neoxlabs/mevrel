import React from 'react';
import { createPortal } from 'react-dom';
import './nx-select.css';

export type NxSelectOption<V extends string = string> = {
  value: V;
  label: React.ReactNode;
  /** 打字跳转 / 无障碍用的纯文本 (label 不是字符串时给) */
  text?: string;
  hint?: React.ReactNode;
  icon?: React.ReactNode;
  disabled?: boolean;
};

type Props<V extends string> = {
  value: V;
  options: Array<NxSelectOption<V>>;
  onChange: (v: V) => void;
  placeholder?: React.ReactNode;
  disabled?: boolean;
  size?: 'sm' | 'md';
  mono?: boolean;
  className?: string;
  title?: string;
  'aria-label'?: string;
  /** 菜单最小宽度 (默认跟按钮一样宽, 至少 160) */
  menuMinWidth?: number;
};

const textOf = (o: NxSelectOption<string>) => o.text ?? (typeof o.label === 'string' ? o.label : String(o.value));

export function NxSelect<V extends string>({ value, options, onChange, placeholder, disabled, size = 'md', mono, className, title, menuMinWidth, ...rest }: Props<V>) {
  const [open, setOpen] = React.useState(false);
  const [hi, setHi] = React.useState(0);
  const [pos, setPos] = React.useState<{ left: number; top: number; width: number; up: boolean } | null>(null);
  const btn = React.useRef<HTMLButtonElement>(null);
  const menu = React.useRef<HTMLDivElement>(null);
  const typed = React.useRef({ s: '', t: 0 });
  const cur = options.find((o) => o.value === value);
  const listId = React.useId();

  const openMenu = () => { if (disabled) return; setHi(Math.max(0, options.findIndex((o) => o.value === value))); setOpen(true); };
  const pick = (o: NxSelectOption<V>) => { if (o.disabled) return; setOpen(false); btn.current?.focus(); if (o.value !== value) onChange(o.value); };
  const move = (d: number) => setHi((h) => {
    for (let i = 1; i <= options.length; i++) { const n = (h + d * i + options.length) % options.length; if (!options[n].disabled) return n; }
    return h;
  });

  React.useLayoutEffect(() => {
    if (!open || !btn.current) { setPos(null); return; }
    const b = btn.current.getBoundingClientRect();
    const h = menu.current?.offsetHeight ?? 240;
    const width = Math.max(b.width, menuMinWidth ?? 160);
    const up = b.bottom + 6 + h > window.innerHeight - 8 && b.top - 6 - h > 8;
    setPos({ left: Math.max(8, Math.min(b.left, window.innerWidth - width - 8)), top: up ? b.top - 6 - h : b.bottom + 6, width, up });
  }, [open, menuMinWidth]);
  React.useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => { if (!menu.current?.contains(e.target as Node) && !btn.current?.contains(e.target as Node)) setOpen(false); };
    const scroll = (e: Event) => { if (!menu.current?.contains(e.target as Node)) setOpen(false); };
    window.addEventListener('mousedown', down, true);
    window.addEventListener('scroll', scroll, true);
    window.addEventListener('resize', () => setOpen(false), { once: true });
    return () => { window.removeEventListener('mousedown', down, true); window.removeEventListener('scroll', scroll, true); };
  }, [open]);
  React.useEffect(() => { if (open) menu.current?.querySelector<HTMLElement>(`[data-i="${hi}"]`)?.scrollIntoView({ block: 'nearest' }); }, [open, hi]);

  const onKey = (e: React.KeyboardEvent) => {
    if (!open) {
      if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) { e.preventDefault(); openMenu(); }
      return;
    }
    if (e.key === 'Escape') { e.preventDefault(); setOpen(false); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); move(1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); }
    else if (e.key === 'Home') { e.preventDefault(); setHi(0); }
    else if (e.key === 'End') { e.preventDefault(); setHi(options.length - 1); }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); const o = options[hi]; if (o) pick(o); }
    else if (e.key === 'Tab') setOpen(false);
    else if (e.key.length === 1) {
      const now = Date.now();
      typed.current = { s: (now - typed.current.t < 700 ? typed.current.s : '') + e.key.toLowerCase(), t: now };
      const i = options.findIndex((o) => !o.disabled && textOf(o).toLowerCase().startsWith(typed.current.s));
      if (i >= 0) setHi(i);
    }
  };

  return (
    <>
      <button
        ref={btn}
        type="button"
        className={`nx-sel is-${size}${mono ? ' is-mono' : ''}${open ? ' is-open' : ''}${cur ? '' : ' is-empty'}${className ? ` ${className}` : ''}`}
        disabled={disabled}
        title={title}
        aria-label={rest['aria-label']}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        onClick={() => (open ? setOpen(false) : openMenu())}
        onKeyDown={onKey}
      >
        {cur?.icon && <span className="nx-sel-ic">{cur.icon}</span>}
        <span className="nx-sel-v">{cur ? cur.label : placeholder ?? '—'}</span>
        <svg className="nx-sel-chev" width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M3 4.5 6 7.5l3-3" /></svg>
      </button>
      {open && createPortal(
        <div
          ref={menu}
          id={listId}
          role="listbox"
          className={`nx-sel-menu${pos?.up ? ' is-up' : ''}${mono ? ' is-mono' : ''}`}
          style={pos ? { left: pos.left, top: pos.top, minWidth: pos.width } : { visibility: 'hidden', left: 0, top: 0 }}
          onKeyDown={onKey}
        >
          {options.map((o, i) => (
            <button
              key={o.value || `_${i}`}
              type="button"
              role="option"
              data-i={i}
              aria-selected={o.value === value}
              disabled={o.disabled}
              className={`${o.value === value ? 'is-on' : ''}${i === hi ? ' is-hi' : ''}`}
              onMouseEnter={() => setHi(i)}
              onClick={() => pick(o)}
            >
              {o.icon && <span className="nx-sel-ic">{o.icon}</span>}
              <span className="nx-sel-l">{o.label}</span>
              {o.hint && <em>{o.hint}</em>}
              <svg className="nx-sel-ck" width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="m3.5 8.5 3 3 6-7" /></svg>
            </button>
          ))}
        </div>,
        document.body,
      )}
    </>
  );
}

export default NxSelect;
