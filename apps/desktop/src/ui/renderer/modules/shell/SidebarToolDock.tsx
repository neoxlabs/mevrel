import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ContextMenu, type ContextMenuItem } from '../../components/ContextMenu';
import { TOOL_ICONS } from './sidebarToolIcons';
import { acceptsDrop, dropHint, handleDrop, loadMcp, loadSkills, mcpBadge, type DockBadge } from './sidebarDockActions';
import { SidebarToolPeek, PEEK_TOOLS } from './SidebarToolPeek';
import { isMac } from '../../utils/keymap';

export interface DockTool {
  id: string;
  label: string;
  title: string;
  onClick?: () => void;
  disabled?: boolean;
  unavailable?: boolean;
}

const KEY = 'neox.sidebar.dock.v1';
const PEEK_DELAY = 450;

interface DockPrefs { order: string[]; hidden: string[] }

function loadPrefs(): DockPrefs {
  try {
    const j = JSON.parse(localStorage.getItem(KEY) || '{}');
    return { order: Array.isArray(j.order) ? j.order : [], hidden: Array.isArray(j.hidden) ? j.hidden : [] };
  } catch {
    return { order: [], hidden: [] };
  }
}

function savePrefs(p: DockPrefs) {
  try { localStorage.setItem(KEY, JSON.stringify(p)); } catch { /* 隐私模式等: 只是不记住 */ }
}

const PINS_KEY = 'neox.rail.pins.v2';
const DEFAULT_PINS = ['automations', 'plugins', 'knowledge', 'image'];
function loadPins(): string[] {
  try {
    const j = JSON.parse(localStorage.getItem(PINS_KEY) || 'null');
    return Array.isArray(j) ? j.filter((x): x is string => typeof x === 'string') : DEFAULT_PINS;
  } catch {
    return DEFAULT_PINS;
  }
}
function savePins(p: string[]) {
  try { localStorage.setItem(PINS_KEY, JSON.stringify(p)); } catch { /* 只是不记住 */ }
}
const PinGlyph: React.FC<{ on: boolean }> = ({ on }) => (
  <svg viewBox="0 0 16 16" width="14" height="14" fill={on ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" strokeLinecap="round" aria-hidden="true">
    <path d="M9.6 2.2 13.8 6.4 12.2 7l-2.4 2.4.2 2.8-1.1 1.1-2.4-2.4L3.4 14l-.1-.1 3.1-3.1L4 8.4l1.1-1.1 2.8.2L10.3 5z" />
  </svg>
);

const IconCheck: React.FC = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12l5 5L20 7" /></svg>
);

interface Props {
  tools: DockTool[];
  active?: string | null;
  zh: boolean;
  /** 会话拖到知识库时先切过去 */
  onSelectSession?: (id: string) => void;
  /** 图片拖到图片工具时开工作台 */
  onOpenImageStudio?: () => void;
  /** 'rail' = 竖排在左边图标轨上 (12-03 侧栏改版): 细线图标、不带字, 名字 / 小面板从右边出 */
  variant?: 'shelf' | 'rail';
}

/* 轨上用细线图标 (跟顶栏图标按钮同一套笔画), 不用陶土图 —— 一竖排彩色陶土太花 */
const S = (d: React.ReactNode) => (
  <svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{d}</svg>
);
const RAIL_ICONS: Record<string, React.ReactNode> = {
  skills: S(<path d="M10 2.8l2 4.3 4.6.5-3.4 3.1 1 4.6L10 13l-4.2 2.3 1-4.6-3.4-3.1 4.6-.5z" />),
  mcp: S(<path d="M7 3v4M13 3v4M5 7h10v3a5 5 0 0 1-10 0zM10 15v2.5" />),
  knowledge: S(<path d="M4 4.5A1.5 1.5 0 0 1 5.5 3H15v12H5.5A1.5 1.5 0 0 0 4 16.5zM4 16.5A1.5 1.5 0 0 0 5.5 18H15v-3" />),
  image: S(<><rect x="3" y="4" width="14" height="12" rx="2" /><circle cx="7.5" cy="8.5" r="1.4" /><path d="m3.5 14 4-3.5 3 2.5 2.5-2 3.5 3" /></>),
  plugins: S(<path d="M8 4.5a2 2 0 1 1 4 0V6h3v3.5h-1.5a2 2 0 1 0 0 4H15V17H5v-3.5h1.5a2 2 0 1 0 0-4H5V6h3z" />),
  library: S(<><rect x="3" y="3.5" width="14" height="4" rx="1.2" /><path d="M4.5 7.5V16h11V7.5M8 11h4" /></>),
  automations: S(<><circle cx="10" cy="10" r="6.5" /><path d="M10 6.5V10l2.5 1.5" /></>),
  team: S(<><circle cx="7.5" cy="7" r="2.5" /><path d="M3 16a4.5 4.5 0 0 1 9 0" /><circle cx="14" cy="8" r="2" /><path d="M13 12.2a3.8 3.8 0 0 1 4.5 3.8" /></>),
};

export const SidebarToolDock: React.FC<Props> = ({ tools, active, zh, onSelectSession, onOpenImageStudio, variant = 'shelf' }) => {
  const rail = variant === 'rail';
  const [prefs, setPrefs] = useState<DockPrefs>(loadPrefs);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);
  /* 外面拖进来的东西 (会话 / 文件) 正悬在哪个图标上, 以及它的 types */
  const [extOver, setExtOver] = useState<{ id: string; types: string[] } | null>(null);
  const [badges, setBadges] = useState<Record<string, DockBadge | undefined>>({});
  const [peek, setPeek] = useState<{ id: string; rect: DOMRect } | null>(null);
  const peekTimer = useRef<number | null>(null);
  const [tip, setTip] = useState<{ id: string; rect: DOMRect } | null>(null);
  const tipTimer = useRef<number | null>(null);
  const showTip = (id: string, el: HTMLElement) => {
    if (tipTimer.current) window.clearTimeout(tipTimer.current);
    tipTimer.current = window.setTimeout(() => setTip({ id, rect: el.getBoundingClientRect() }), tip ? 0 : 120);
  };
  const hideTip = () => { if (tipTimer.current) window.clearTimeout(tipTimer.current); tipTimer.current = null; setTip(null); };

  /* 已知的按记住的顺序排, 新出现的 (比如切到 Work 多了文件库) 接在后面 */
  const ordered = useMemo(() => {
    const rank = (id: string) => { const i = prefs.order.indexOf(id); return i < 0 ? 1000 + tools.findIndex((t) => t.id === id) : i; };
    return [...tools].sort((a, b) => rank(a.id) - rank(b.id));
  }, [tools, prefs.order]);
  const [pins, setPins] = useState<string[]>(loadPins);
  const togglePin = (id: string) => setPins((cur) => { const next = cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]; savePins(next); return next; });
  const [more, setMore] = useState<DOMRect | null>(null);
  const moreTrigger = useRef<HTMLButtonElement>(null);
  const moreMenu = useRef<HTMLDivElement>(null);
  const shown = rail
    ? ordered.filter((t) => pins.includes(t.id))
    : ordered.filter((t) => !prefs.hidden.includes(t.id));
  /* 开着的页面不在轨上 (没钉): 「⋯」亮起来, 不然轨上一个亮的都没有, 不知道自己在哪 */
  const moreActive = rail && !!active && ordered.some((t) => t.id === active) && !pins.includes(active);
  useEffect(() => {
    if (!more) return;
    const onDown = (e: MouseEvent) => {
      const el = e.target as HTMLElement | null;
      if (!el?.closest('.neox-rail-more, .neox-rail__more')) setMore(null);
    };
    const menu = moreMenu.current;
    menu?.querySelector<HTMLButtonElement>('.neox-rail-more__go:not(:disabled)')?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || e.key === 'Tab') {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); }
        // Tab resumes the normal rail order, not the end of the portal in body.
        moreTrigger.current?.focus();
        setMore(null);
        return;
      }
      if (!menu?.contains(document.activeElement)) return;
      const focused = document.activeElement as HTMLElement;
      const row = focused.closest('.neox-rail-more__row');
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        const target = row?.querySelector<HTMLButtonElement>(e.key === 'ArrowRight' ? '.neox-rail-more__pin' : '.neox-rail-more__go:not(:disabled)');
        if (target) { e.preventDefault(); target.focus(); }
        return;
      }
      if (!['ArrowDown','ArrowUp','Home','End'].includes(e.key)) return;
      const column = focused.matches('.neox-rail-more__pin') ? '.neox-rail-more__pin' : '.neox-rail-more__go:not(:disabled)';
      const items = Array.from(menu.querySelectorAll<HTMLButtonElement>(column));
      if (!items.length) return;
      const i = items.indexOf(focused as HTMLButtonElement);
      const idx = e.key === 'Home' ? 0 : e.key === 'End' ? items.length-1 : (i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      e.preventDefault();
      items[idx].focus();
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => { window.removeEventListener('mousedown', onDown); window.removeEventListener('keydown', onKey); if (document.activeElement === document.body) moreTrigger.current?.focus(); };
  }, [more]);

  const update = (next: DockPrefs) => { setPrefs(next); savePrefs(next); };

  const drop = (targetId: string) => {
    if (!dragId || dragId === targetId) return;
    const ids = ordered.map((t) => t.id).filter((id) => id !== dragId);
    ids.splice(ids.indexOf(targetId), 0, dragId);
    update({ ...prefs, order: ids });
  };

  /* ── 状态角标: 进来读一次, 窗口回到前台再读, 平时每分钟一次 ── */
  const refreshBadges = useCallback(async () => {
    const [m, s] = await Promise.all([loadMcp().catch(() => null), loadSkills().catch(() => null)]);
    const mine = s ? s.filter((x) => !x.builtin).length : 0;
    setBadges({
      mcp: m ? mcpBadge(m.on, m.rows, zh) : undefined,
      skills: mine > 0 ? { count: mine, title: zh ? `${mine} 个我的技能` : `${mine} skills of yours` } : undefined,
    });
  }, [zh]);
  useEffect(() => {
    void refreshBadges();
    const t = window.setInterval(() => { void refreshBadges(); }, 60_000);
    const onFocus = () => { void refreshBadges(); };
    window.addEventListener('focus', onFocus);
    return () => { window.clearInterval(t); window.removeEventListener('focus', onFocus); };
  }, [refreshBadges]);

  /* ── ⌘1 ~ ⌘9: 按托盘里的顺序打开 (快捷键写在悬停提示里; 不再按住 ⌘ 就把名字换成数字 —— 截图时整排变样) ── */
  const shownRef = useRef(shown);
  shownRef.current = shown;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = isMac ? e.metaKey : e.ctrlKey;
      if (!mod || e.shiftKey || e.altKey) return;
      const n = /^[1-9]$/.test(e.key) ? Number(e.key) : 0;
      const t = n ? shownRef.current[n - 1] : undefined;
      if (!t || t.disabled) return;
      e.preventDefault();
      t.onClick?.();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const keyLabel = (i: number) => (isMac ? `⌘${i + 1}` : `Ctrl+${i + 1}`);

  /* ── 放大镜: 离指针越近的图标越大; 直接写 CSS 变量, 不走 state (每帧重渲染整排不值) ── */
  const dockRef = useRef<HTMLDivElement>(null);
  const magnify = (x: number | null) => {
    dockRef.current?.querySelectorAll<HTMLElement>('.neox-sidebar__tool').forEach((b) => {
      if (x == null) { b.style.removeProperty('--mag'); return; }
      const r = b.getBoundingClientRect();
      const d = Math.abs(x - (r.left + r.width / 2)) / r.width;
      b.style.setProperty('--mag', String(1 + 0.2 * Math.max(0, 1 - d / 1.6)));
    });
  };

  /* ── 小面板: 停 450ms 才出, 移到面板上不关, 离开 250ms 后关 ── */
  const clearPeekTimer = () => { if (peekTimer.current) { window.clearTimeout(peekTimer.current); peekTimer.current = null; } };
  /* 点过的图标: 鼠标离开它之前不再浮面板。否则 450ms 内点下去, 计时器照样到点弹出,
   * 页面已经打开了, 面板还盖在会话列表上 (12-03 审计)。 */
  const clickedRef = useRef<string | null>(null);
  const armPeek = (id: string, el: HTMLElement) => {
    clearPeekTimer();
    if (clickedRef.current !== id) clickedRef.current = null;
    if (clickedRef.current === id) return;
    if (!PEEK_TOOLS.has(id)) { peekTimer.current = window.setTimeout(() => setPeek(null), 120); return; }
    peekTimer.current = window.setTimeout(() => { hideTip(); setPeek({ id, rect: el.getBoundingClientRect() }); }, peek ? 80 : PEEK_DELAY);
  };
  const disarmPeek = () => { clearPeekTimer(); peekTimer.current = window.setTimeout(() => setPeek(null), 250); };
  useEffect(() => () => { clearPeekTimer(); if (tipTimer.current) window.clearTimeout(tipTimer.current); }, []);

  const menuItems: ContextMenuItem[] = rail ? [
    ...ordered.map((t) => {
      const on = pins.includes(t.id);
      return {
        id: `p-${t.id}`,
        label: t.label,
        icon: on ? <IconCheck /> : <span style={{ display: 'inline-block', width: 14 }} />,
        onClick: () => togglePin(t.id),
      };
    }),
    { separator: true },
    { id: 'reset', label: zh ? '恢复默认' : 'Reset to default', onClick: () => { setPins(DEFAULT_PINS); savePins(DEFAULT_PINS); } },
  ] : [
    { id: 'head', header: true, label: zh ? '工具架' : 'Tool shelf', subtitle: zh ? '勾选要摆上的; 图标可以拖着换位置' : 'Pick what sits on the shelf; drag icons to reorder' },
    { separator: true },
    ...ordered.map((t) => {
      const on = !prefs.hidden.includes(t.id);
      return {
        id: `t-${t.id}`,
        label: t.label,
        icon: on ? <IconCheck /> : <span style={{ display: 'inline-block', width: 14 }} />,
        /* 至少留一个, 不然台面空了右键都没地方点 */
        disabled: on && shown.length <= 1,
        onClick: () => update({ ...prefs, hidden: on ? [...prefs.hidden, t.id] : prefs.hidden.filter((h) => h !== t.id) }),
      };
    }),
    { separator: true },
    { id: 'reset', label: zh ? '恢复默认' : 'Reset to default', onClick: () => update({ order: [], hidden: [] }) },
  ];

  const peekTool = peek ? shown.find((t) => t.id === peek.id) : undefined;

  return (
    <>
      <div
        ref={dockRef}
        className={`neox-sidebar__dock${rail ? ' neox-sidebar__dock--rail' : ''}`}
        role="toolbar"
        aria-orientation={rail ? 'vertical' : undefined}
        aria-label={zh ? '工具架' : 'Tool shelf'}
        onMouseMove={(e) => { if (!dragId && !rail) magnify(e.clientX); }}
        onMouseLeave={() => { magnify(null); clickedRef.current = null; disarmPeek(); hideTip(); }}
        onContextMenu={(e) => { e.preventDefault(); setPeek(null); hideTip(); setMenu({ x: e.clientX, y: e.clientY }); }}
      >
        {shown.map((t, i) => {
          const badge = badges[t.id];
          const ext = extOver?.id === t.id ? extOver : null;
          const cls = [
            'neox-sidebar__tool',
            active === t.id && 'is-active',
            t.unavailable && 'is-unavailable',
            overId === t.id && dragId && dragId !== t.id && 'is-drop',
            dragId === t.id && 'is-dragging',
            ext && 'is-catching',
            peek?.id === t.id && 'is-peek',
          ].filter(Boolean).join(' ');
          return (
            <button
              key={t.id}
              type="button"
              className={cls}
              onClick={() => { clearPeekTimer(); clickedRef.current = t.id; setPeek(null); hideTip(); t.onClick?.(); }}
              disabled={t.disabled}
              aria-label={t.label}
              draggable
              onMouseEnter={(e) => { if (!peek) showTip(t.id, e.currentTarget); armPeek(t.id, e.currentTarget); }}
              onDragStart={(e) => { magnify(null); setPeek(null); hideTip(); setDragId(t.id); e.dataTransfer.effectAllowed = 'move'; }}
              onDragOver={(e) => {
                if (dragId) { e.preventDefault(); setOverId(t.id); return; }
                const types = Array.from(e.dataTransfer.types);
                if (!acceptsDrop(t.id, types)) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = 'copy';
                if (extOver?.id !== t.id) setExtOver({ id: t.id, types });
              }}
              onDragLeave={() => { setOverId((cur) => (cur === t.id ? null : cur)); setExtOver((cur) => (cur?.id === t.id ? null : cur)); }}
              onDrop={(e) => {
                e.preventDefault();
                if (dragId) { drop(t.id); setDragId(null); setOverId(null); return; }
                setExtOver(null);
                void handleDrop(t.id, e.dataTransfer, { zh, selectSession: onSelectSession, openImageStudio: onOpenImageStudio });
              }}
              onDragEnd={() => { setDragId(null); setOverId(null); }}
            >
              <span className="neox-sidebar__tool-icon">
                {rail && RAIL_ICONS[t.id] ? RAIL_ICONS[t.id] : <img src={TOOL_ICONS[t.id]} alt="" draggable={false} />}
                {badge?.count != null && <span className="neox-sidebar__tool-badge">{badge.count > 99 ? '99+' : badge.count}</span>}
                {badge?.alert && <span className="neox-sidebar__tool-alert" aria-label={badge.title} />}
              </span>
              {!rail && (
                <span className="neox-sidebar__tool-label">
                  {ext ? dropHint(t.id, ext.types, zh) : t.label}
                </span>
              )}
            </button>
          );
        })}
        {rail && (
          <button
            type="button"
            className={`neox-sidebar__tool neox-rail__more${more || moreActive ? ' is-active' : ''}`}
            ref={moreTrigger}
            aria-label={zh ? '更多' : 'More'}
            aria-haspopup="menu"
            aria-expanded={!!more}
            onMouseEnter={hideTip}
            onClick={(e) => { setPeek(null); hideTip(); const r = e.currentTarget.getBoundingClientRect(); setMore((cur) => (cur ? null : r)); }}
          >
            <span className="neox-sidebar__tool-icon">
              <svg viewBox="0 0 20 20" width="18" height="18" fill="currentColor" aria-hidden="true"><circle cx="4.5" cy="10" r="1.5" /><circle cx="10" cy="10" r="1.5" /><circle cx="15.5" cy="10" r="1.5" /></svg>
            </span>
          </button>
        )}
      </div>
      {more && createPortal(
        <div
          className="neox-rail-more"
          ref={moreMenu}
          role="menu" aria-label={zh ? '更多工具' : 'More tools'}
          style={{ left: more.right + 8, top: Math.max(8, Math.min(more.top - 8, window.innerHeight - 8 - (ordered.length * 34 + 12))) }}
        >
          {ordered.map((t) => {
            const on = pins.includes(t.id);
            return (
              <div key={t.id} className={`neox-rail-more__row${active === t.id ? ' is-active' : ''}${t.unavailable ? ' is-unavailable' : ''}`}>
                <button type="button" role="menuitem" tabIndex={-1} className="neox-rail-more__go" disabled={t.disabled}
                  title={t.title}
                  onClick={() => { setMore(null); t.onClick?.(); }}>
                  <span className="neox-rail-more__ic">{RAIL_ICONS[t.id] ?? <img src={TOOL_ICONS[t.id]} alt="" draggable={false} />}</span>
                  <span className="neox-rail-more__name">{t.label}</span>
                </button>
                <button type="button" role="menuitemcheckbox" tabIndex={-1} className={`neox-rail-more__pin${on ? ' is-on' : ''}`}
                  title={on ? (zh ? '从左边取下' : 'Unpin from rail') : (zh ? '钉在左边' : 'Pin to rail')}
                  aria-label={on ? (zh ? `从左边取下${t.label}` : `Unpin ${t.label}`) : (zh ? `把${t.label}钉在左边` : `Pin ${t.label}`)}
                  aria-checked={on}
                  onClick={() => togglePin(t.id)}>
                  <PinGlyph on={on} />
                </button>
              </div>
            );
          })}
        </div>,
        document.body,
      )}
      {tip && !peek && !menu && (() => {
        const i = shown.findIndex((t) => t.id === tip.id);
        const t = shown[i];
        if (!t) return null;
        /* 副标题取 title 里的说明部分: 「知识库 — 长期记忆」取破折号后, 「团队 · Team 集群」取点后,
         * 「图片工作台 (直连出图, 不占对话)」取括号里; 都没有就只显示名字 */
        const m = t.title.match(/ — (.+)$/) ?? t.title.match(/ · (.+)$/) ?? t.title.match(/[(（]([^)）]+)[)）]\s*$/);
        const sub = m ? m[1] : '';
        const badge = badges[t.id];
        /* 轨上: 名字从图标右边出; 拖着东西经过时名字换成「松手会干什么」(底排是写在图标下面的那行字) */
        const ext = rail && extOver?.id === t.id ? extOver : null;
        return createPortal(
          <div
            className={`neox-tooltip${rail ? ' neox-tooltip--right' : ''}`}
            role="tooltip"
            style={rail
              ? { left: tip.rect.right + 8, top: tip.rect.top + tip.rect.height / 2 }
              : { left: tip.rect.left + tip.rect.width / 2, bottom: window.innerHeight - tip.rect.top + 8 }}
          >
            <span>{ext ? dropHint(t.id, ext.types, zh) : t.label}</span>
            {sub && <span className="neox-tooltip__sub">{sub}</span>}
            {badge?.alert && <span className="neox-tooltip__alert">{badge.title}</span>}
            {i < 9 && <kbd className="neox-tooltip__kbd">{keyLabel(i)}</kbd>}
          </div>,
          document.body,
        );
      })()}
      {peek && peekTool && (
        <SidebarToolPeek
          toolId={peek.id}
          title={peekTool.label}
          anchor={peek.rect}
          side={rail ? 'right' : 'top'}
          zh={zh}
          /* 页面已经开着就别再点 —— 托盘按钮是开关, 再点一次会把它关掉 */
          onManage={() => { if (active !== peekTool.id) peekTool.onClick?.(); }}
          onClose={() => setPeek(null)}
          onEnter={clearPeekTimer}
          onLeave={disarmPeek}
          onChanged={() => { void refreshBadges(); }}
        />
      )}
      {menu && <ContextMenu position={menu} items={menuItems} onClose={() => setMenu(null)} />}
    </>
  );
};

export default SidebarToolDock;
