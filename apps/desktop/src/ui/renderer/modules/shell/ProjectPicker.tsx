/**
 * ProjectPicker — 统一风格的「新建任务 / 切换项目」轻浮层。
 *
 * 两处共用: 点侧栏「新建任务」(挑项目新建), 点空会话首屏「在 X 里」的项目名 (换到别的项目)。
 * 设计对齐全局菜单面 (--nx-menu-*):
 *   · 顶部融合式搜索栏（无框中框、无冗余三层标题堆叠），直接输入即可筛选；
 *   · 极简细线文件夹图标（与侧栏项目树同源，摒弃卡通糖果色块），主名 + 副路径两行层次清晰；
 *   · 当前项目置顶并柔和标出，确认或关闭后自动将焦点交回对话输入框；
 *   · 临时目录 (/tmp、/var/folders 等) 折叠为「临时文件夹 · N ›」，底部「打开其他文件夹… ⌘O」快捷键右对齐。
 */
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { IconCheck, IconPlus } from './shellIcons';
import { displayWorkspaceName } from '../../utils/modeHomeName';
import { kbd } from '../../utils/keymap';
import './project-picker.css';

export interface ProjectChoice { path: string; name?: string | null }

/** 同一路径大小写 / 尾斜杠不同也算一个 (Windows 盘符大小写常不一致) */
function key(p: string): string {
  return p.replace(/[\\/]+$/, '').toLowerCase();
}

/** /Users/x/AI/Mevrel → ~/AI/MK; 只留父目录, 名字已经在上一行 */
function shortParent(p: string): string {
  const parts = p.replace(/[\\/]+$/, '').split(/[\\/]/);
  parts.pop();
  let s = parts.join('/');
  s = s.replace(/^\/Users\/[^/]+/, '~').replace(/^\/home\/[^/]+/, '~').replace(/^[A-Za-z]:\/Users\/[^/]+/i, '~');
  return s || '/';
}

/** 系统临时目录 —— 跑脚本 / 测试留下的, 不是用户的项目 */
export function isTempPath(p: string): boolean {
  const s = p.replace(/\\/g, '/');
  return /^\/(private\/)?tmp\//.test(s)
    || /^\/(private\/)?var\/folders\//.test(s)
    || /\/AppData\/Local\/Temp\//i.test(s);
}

const SearchGlyph = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" aria-hidden="true">
    <circle cx="7" cy="7" r="4.5" /><path d="m10.5 10.5 3 3" />
  </svg>
);

const FolderLine: React.FC<{ filled?: boolean }> = ({ filled }) => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.45} strokeLinejoin="round" aria-hidden="true">
    <path
      d="M2 4.6c0-.7.55-1.25 1.25-1.25h2.7c.4 0 .78.18 1.03.5l.62.78c.22.28.55.44.9.44h4.25c.69 0 1.25.56 1.25 1.25v5.68c0 .69-.56 1.25-1.25 1.25H3.25C2.56 13.25 2 12.69 2 12V4.6z"
      fill={filled ? 'currentColor' : 'none'}
      fillOpacity={filled ? 0.12 : 0}
    />
  </svg>
);

const Chevron: React.FC<{ open: boolean }> = ({ open }) => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round"
    aria-hidden="true" style={{ transform: open ? 'rotate(90deg)' : undefined }}>
    <path d="m6 4 4 4-4 4" />
  </svg>
);

type Item =
  | { kind: 'project'; path: string; name: string; temp: boolean }
  | { kind: 'temp-toggle' }
  | { kind: 'open' };

export const ProjectPicker: React.FC<{
  /** 锚点矩形 (触发元素 getBoundingClientRect) —— 弹层贴它下沿, 左对齐 */
  anchor: DOMRect;
  /** 弹层宽度跟锚点一样宽 (侧栏那一行); 不传就用固定宽 */
  matchWidth?: boolean;
  title: string;
  projects: ProjectChoice[];
  currentPath?: string | null;
  isZh: boolean;
  onPick: (path: string) => void;
  onOpenFolder?: () => void;
  onClose: () => void;
  /** 可选：触发元素 DOM，用于点击同一按钮时平滑收起而不被 mousedown+click 反复弹出 */
  triggerEl?: HTMLElement | null;
}> = ({ anchor, matchWidth, title, projects, currentPath, isZh, onPick, onOpenFolder, onClose, triggerEl }) => {
  const ref = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const cur = currentPath ? key(currentPath) : '';
  const [q, setQ] = useState('');
  const [tempOpen, setTempOpen] = useState(false);

  /* 去重; 当前项目始终放第一项 (即使是临时目录也可见) */
  const all = useMemo(() => {
    const seen = new Set<string>();
    const list = projects.filter((p) => {
      if (!p?.path) return false;
      const k = key(p.path);
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    }).map((p) => ({
      path: p.path,
      name: displayWorkspaceName(p.path, p.name ?? null, isZh),
      temp: isTempPath(p.path) && key(p.path) !== cur,
    }));
    if (!cur) return list;
    const curIdx = list.findIndex((p) => key(p.path) === cur);
    if (curIdx > 0) return [list[curIdx], ...list.slice(0, curIdx), ...list.slice(curIdx + 1)];
    return list;
  }, [projects, isZh, cur]);

  const query = q.trim().toLowerCase();
  const items: Item[] = useMemo(() => {
    if (query) {
      return [
        ...all.filter((p) => p.name.toLowerCase().includes(query) || p.path.toLowerCase().includes(query))
          .slice(0, 12).map((p) => ({ kind: 'project' as const, ...p })),
        ...(onOpenFolder ? [{ kind: 'open' as const }] : []),
      ];
    }
    const real = all.filter((p) => !p.temp).slice(0, 8);
    const temps = all.filter((p) => p.temp);
    return [
      ...real.map((p) => ({ kind: 'project' as const, ...p })),
      ...(temps.length ? [{ kind: 'temp-toggle' as const }] : []),
      ...(tempOpen ? temps.slice(0, 10).map((p) => ({ kind: 'project' as const, ...p })) : []),
      ...(onOpenFolder ? [{ kind: 'open' as const }] : []),
    ];
  }, [all, query, tempOpen, onOpenFolder]);
  const tempCount = useMemo(() => all.filter((p) => p.temp).length, [all]);

  const [active, setActive] = useState(() => Math.max(0, items.findIndex((it) => it.kind === 'project' && key(it.path) === cur)));
  useEffect(() => { setActive((i) => Math.min(i, Math.max(0, items.length - 1))); }, [items.length]);
  useEffect(() => { setActive(0); }, [query]);
  const activeRef = useRef(active);
  activeRef.current = active;

  /* 键盘上下切换时，滚动列表跟随高亮行 */
  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-pp-idx="${active}"]`);
    el?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  /* 宽度对齐锚点（不再截断到 280 导致比宽侧栏短一截），最小 268，最大 320 */
  const width = matchWidth ? Math.max(268, Math.min(320, Math.round(anchor.width))) : 284;
  const [pos, setPos] = useState<{ left: number; top: number; up: boolean }>({ left: anchor.left, top: anchor.bottom + 6, up: false });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const h = el.offsetHeight;
    const vw = window.innerWidth, vh = window.innerHeight;
    const left = Math.max(8, Math.min(anchor.left, vw - width - 8));
    const down = anchor.bottom + 6;
    const up = down + h > vh - 8 && anchor.top - 6 - h > 8;
    setPos({ left, top: up ? anchor.top - 6 - h : down, up });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [anchor, width]);

  useEffect(() => { inputRef.current?.focus(); }, []);

  const activate = (it: Item | undefined) => {
    if (!it) return;
    if (it.kind === 'project') onPick(it.path);
    else if (it.kind === 'temp-toggle') setTempOpen((v) => !v);
    else onOpenFolder?.();
  };

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (ref.current?.contains(target)) return;
      /* 如果点在触发按钮本身，让按钮自己的 click 决定收起，避免 mousedown 关闭后 click 立刻重开 */
      if (triggerEl && triggerEl.contains(target)) return;
      onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      const n = items.length;
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (q) setQ(''); else onClose(); }
      else if (e.key === 'ArrowDown' && n) { e.preventDefault(); setActive((i) => (i + 1) % n); }
      else if (e.key === 'ArrowUp' && n) { e.preventDefault(); setActive((i) => (i - 1 + n) % n); }
      else if (e.key === 'Enter') { e.preventDefault(); activate(items[activeRef.current]); }
      else if ((e.metaKey || e.ctrlKey) && (e.key === 'o' || e.key === 'O') && onOpenFolder) { e.preventDefault(); onOpenFolder(); }
    };
    const onBlur = () => onClose();
    const t = setTimeout(() => window.addEventListener('mousedown', onDown), 0);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('blur', onBlur);
    window.addEventListener('resize', onBlur);
    return () => {
      clearTimeout(t);
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('resize', onBlur);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, q, onPick, onOpenFolder, onClose, triggerEl]);

  const projectCount = items.filter((it) => it.kind === 'project').length;
  const openItemIdx = items.findIndex((it) => it.kind === 'open');
  const openItem = openItemIdx >= 0 ? items[openItemIdx] : null;
  const listItems = openItemIdx >= 0 ? items.slice(0, openItemIdx) : items;

  return createPortal(
    <div
      ref={ref}
      className={`nx-projpick${pos.up ? ' is-up' : ''}`}
      style={{ left: pos.left, top: pos.top, width }}
      role="listbox"
      aria-label={title}
    >
      {/* 顶部融合搜索头：标题语境直接作为占位文案，省去冗余三层堆叠 */}
      <label className="nx-projpick__search">
        <SearchGlyph />
        <input
          ref={inputRef}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={isZh ? `${title} · 搜项目…` : `${title} · Search…`}
          spellCheck={false}
          aria-label={title}
        />
        {q ? (
          <button
            type="button"
            className="nx-projpick__clear"
            onClick={(e) => { e.preventDefault(); setQ(''); inputRef.current?.focus(); }}
            aria-label={isZh ? '清空' : 'Clear'}
          >
            <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true"><path d="M4.5 4.5 11.5 11.5M11.5 4.5 4.5 11.5" /></svg>
          </button>
        ) : (
          <kbd className="nx-projpick__esc" aria-hidden="true">Esc</kbd>
        )}
      </label>

      <div ref={listRef} className="nx-projpick__list">
        {query && projectCount === 0 && (
          <div className="nx-projpick__empty">{isZh ? '没有匹配的项目' : 'No matching projects'}</div>
        )}
        {listItems.map((it, i) => {
          if (it.kind === 'temp-toggle') {
            return (
              <React.Fragment key="__temp">
                <div className="nx-projpick__sep" />
                <button
                  type="button"
                  data-pp-idx={i}
                  className={`nx-projpick__row nx-projpick__row--temp${i === active ? ' is-active' : ''}`}
                  aria-expanded={tempOpen}
                  onMouseEnter={() => setActive(i)}
                  onClick={() => setTempOpen((v) => !v)}
                >
                  <span className="nx-projpick__ico" aria-hidden="true"><FolderLine /></span>
                  <span className="nx-projpick__label">
                    {isZh ? '临时文件夹' : 'Temporary folders'}<em>{tempCount}</em>
                  </span>
                  <span className="nx-projpick__chev"><Chevron open={tempOpen} /></span>
                </button>
              </React.Fragment>
            );
          }
          if (it.kind !== 'project') return null;
          const isCur = key(it.path) === cur;
          return (
            <button
              key={it.path}
              type="button"
              role="option"
              data-pp-idx={i}
              aria-selected={isCur}
              className={`nx-projpick__row${isCur ? ' is-current' : ''}${i === active ? ' is-active' : ''}${it.temp ? ' is-temp' : ''}`}
              onMouseEnter={() => setActive(i)}
              onClick={() => onPick(it.path)}
              title={it.path}
            >
              <span className={`nx-projpick__ico${isCur ? ' is-current' : ''}`} aria-hidden="true">
                <FolderLine filled={isCur} />
              </span>
              <span className="nx-projpick__text">
                <span className="nx-projpick__name">{it.name}</span>
                <span className="nx-projpick__path">{shortParent(it.path)}</span>
              </span>
              {isCur && (
                <span className="nx-projpick__check" aria-hidden="true">
                  <IconCheck size={14} />
                </span>
              )}
            </button>
          );
        })}
      </div>

      {openItem && (
        <div className="nx-projpick__foot">
          <button
            type="button"
            data-pp-idx={openItemIdx}
            className={`nx-projpick__row nx-projpick__row--open${openItemIdx === active ? ' is-active' : ''}`}
            onMouseEnter={() => setActive(openItemIdx)}
            onClick={onOpenFolder}
          >
            <span className="nx-projpick__ico" aria-hidden="true"><IconPlus size={14} /></span>
            <span className="nx-projpick__label">{isZh ? '打开其他文件夹…' : 'Open another folder…'}</span>
            <kbd className="nx-projpick__kbd">{kbd('mod+o')}</kbd>
          </button>
        </div>
      )}
    </div>,
    document.body,
  );
};
