/**
 * Codex 式模型菜单 (12-01 从 editions/orch/renderer/ComposerModelSlot.tsx 抽出来, Code 和 Orch 共用一份)
 *   主菜单:  思考强度滑杆 / (快速) / 当前模型 ›
 *   二级:    「选择模型」, 常用在上, 其余收进「较早模型」; 当前项打勾
 * 用户 12-01: Code 的模型选择器照 Codex 那张图做成一样的 —— 不要在旧菜单上改样式, 直接用这一个组件。
 * Code 自己多的东西从插槽塞进来: top (Director 开关) / subTop (订阅 · 按量 · BYOK 页签) / subFoot (设置入口)。
 * 样式在 model-menu.css (.orch-mm / .orch-effort)。
 */
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

export type CodexMenuModel = {
  id: string;
  name: string;
  /** 可选副标签（例如 BYOK 服务商名称，区分多家同名模型） */
  subLabel?: string;
  /** 可选徽标（例如 线路异常 / 自动路由 / 特惠 / 经济） */
  badge?: string;
  badgeTone?: 'warn' | 'info' | 'promo';
  efforts?: string[];
  defaultEffort?: string;
  fastTier?: { id: string; name: string; description?: string } | null;
};
export type CodexMenuModels = { models: CodexMenuModel[]; defaultModel?: string; defaultEffort?: string; defaultFast?: boolean };

const EFFORT_ZH: Record<string, string> = { none: '无', minimal: '最低', low: '轻度', medium: '中', high: '高', xhigh: '极高', max: 'Max', ultra: 'Ultra' };
const EFFORT_EN: Record<string, string> = { none: 'None', minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max', ultra: 'Ultra' };
export const effortNameOf = (e: string, zh: boolean) => (zh ? EFFORT_ZH : EFFORT_EN)[e] ?? e;

/** 目录里有的模型只给了 id (gpt-5.6-luna) —— 排成 GPT-5.6 Luna; 本来就有展示名的不动 */
export function prettyName(m: CodexMenuModel): string {
  if (m.name !== m.id || !/^gpt-/i.test(m.id)) return m.name;
  const [head, ...rest] = m.id.replace(/^gpt-/i, 'GPT-').split('-').reduce<string[]>((acc, part, i) => {
    if (i === 0) return [part];
    if (i === 1 && /^\d/.test(part)) { acc[0] = `${acc[0]}-${part}`; return acc; }
    return [...acc, part.charAt(0).toUpperCase() + part.slice(1)];
  }, []);
  return [head, ...rest].join(' ');
}

/** 常用放上面几个, 其余进「较早模型」(目录顺序就是对方推荐的顺序) */
const PRIMARY_COUNT = 4;

const Check = () => (
  <svg className="orch-mm__check" viewBox="0 0 12 12" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="m2.5 6.2 2.3 2.3 4.7-5" /></svg>
);
const Chevron = ({ open }: { open?: boolean }) => (
  <svg className={`orch-mm__chev${open ? ' is-open' : ''}`} viewBox="0 0 12 12" width="10" height="10" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="m4.5 2.5 3 3.5-3 3.5" /></svg>
);
export const Bolt = ({ className }: { className?: string }) => (
  <svg className={className} viewBox="0 0 12 12" width="12" height="12" fill="currentColor" aria-hidden><path d="M6.9 1 2.5 6.9h3l-.6 4.1L9.5 5H6.4L6.9 1Z" /></svg>
);

export const EffortSlider: React.FC<{ levels: string[]; value: string; zh: boolean; onPick: (e: string) => void; labelOf?: (e: string) => string }> = ({ levels, value, zh, onPick, labelOf }) => {
  const effortName = (e: string, z: boolean) => (labelOf ? labelOf(e) : effortNameOf(e, z));
  const railRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<number | null>(null);
  const n = levels.length;
  const cur = Math.max(0, levels.indexOf(value));
  const idx = drag ?? cur;
  const at = n > 1 ? idx / (n - 1) : 1;
  const idxAt = (x: number) => {
    const r = railRef.current?.getBoundingClientRect();
    if (!r) return cur;
    const knob = 24;
    const ratio = Math.min(1, Math.max(0, (x - r.left - knob / 2) / (r.width - knob)));
    return Math.round(ratio * (n - 1));
  };
  const commit = (i: number) => { setDrag(null); if (levels[i] && levels[i] !== value) onPick(levels[i]); };
  /* 轨道像素宽 → --w: 直接写 CSS 变量，避免首次打开菜单时触发额外一次同步重渲染 */
  useLayoutEffect(() => {
    const el = railRef.current;
    if (!el) return;
    const syncW = () => {
      const next = el.clientWidth;
      if (next > 0) el.style.setProperty('--w', `${next}px`);
    };
    syncW();
    const ro = new ResizeObserver(syncW);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return (
    <div className="orch-effort" onClick={(e) => e.stopPropagation()}>
      <div className="orch-effort__head">
        <span className="orch-effort__title">{zh ? '思考强度' : 'Reasoning'}</span>
        <span key={levels[idx] ?? value} className="orch-effort__value">{effortName(levels[idx] ?? value, zh)}</span>
      </div>
      <div
        ref={railRef}
        className={`orch-effort__rail${drag !== null ? ' is-drag' : ''}`}
        role="slider"
        tabIndex={0}
        aria-valuemin={0}
        aria-valuemax={n - 1}
        aria-valuenow={idx}
        aria-valuetext={effortName(levels[idx] ?? value, zh)}
        style={{ ['--at' as string]: String(at) }}
        onPointerDown={(e) => { (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); setDrag(idxAt(e.clientX)); }}
        onPointerMove={(e) => { if (drag !== null) setDrag(idxAt(e.clientX)); }}
        onPointerUp={(e) => commit(idxAt(e.clientX))}
        onPointerCancel={() => setDrag(null)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowRight' || e.key === 'ArrowUp') { e.preventDefault(); commit(Math.min(n - 1, cur + 1)); }
          if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') { e.preventDefault(); commit(Math.max(0, cur - 1)); }
        }}
      >
        <span className="orch-effort__stars orch-effort__stars--a" aria-hidden />
        <span className="orch-effort__stars orch-effort__stars--b" aria-hidden />
        <span className="orch-effort__sheen" aria-hidden />
        <span className="orch-effort__fill" />
        {levels.map((l, i) => <span key={l} className="orch-effort__stop" style={{ ['--p' as string]: String(n > 1 ? i / (n - 1) : 1) }} />)}
        {/* 内层按档位换 key: 每次落到新档, 钮轻轻弹一下 */}
        <span className="orch-effort__knob"><span key={idx} /></span>
      </div>
    </div>
  );
};

export const CodexModelMenu: React.FC<{
  anchor: DOMRect; zh: boolean; data: CodexMenuModels | null; model?: CodexMenuModel; modelName: string; currentModel?: string;
  effort?: string; fastOn: boolean;
  onEffort: (e: string) => void; onFast: (on: boolean) => void; onModel: (id: string) => void; onClose: () => void;
  /** 档位名 / 每行的品牌 logo; 不分「较早模型」时 primaryCount=Infinity */
  labelOf?: (e: string) => string; iconOf?: (id: string) => React.ReactNode; primaryCount?: number;
  /** 插槽 (Code 用): 主菜单最上面 / 思考强度下面 (跟「快速」同一个位置) / 二级标题下面 / 二级最下面 */
  top?: React.ReactNode; mid?: React.ReactNode; subTop?: React.ReactNode; subFoot?: React.ReactNode;
  /** 二级清单为空时的说明 */
  emptyText?: string;
  /** 打开时就展开二级 (Code: 点模型胶囊直接看清单) */
  initialSub?: boolean;
  /** 外点判断时额外算作「菜单里面」的元素 (触发按钮) */
  insideSelector?: string;
  rowDisabled?: (id: string) => boolean;
  /** 二级菜单顶上「选择模型」那行字 (12-10 Code 不要: 来源页签已经说明了这是什么) */
  hideSubHead?: boolean;
  /** 每行右边的 ⓘ: 悬停弹一张卡 (参数 / 供应商)。返回 null 就不画 */
  infoOf?: (id: string) => React.ReactNode;
}> = ({ anchor, zh, data, model, modelName, currentModel, effort, fastOn, onEffort, onFast, onModel, onClose, labelOf, iconOf, primaryCount = PRIMARY_COUNT, top, mid, subTop, subFoot, emptyText, initialSub, insideSelector = '.orch-model-chip', rowDisabled, hideSubHead, infoOf }) => {
  const [info, setInfo] = useState<{ id: string; rect: DOMRect } | null>(null);
  const infoTimer = useRef<number | null>(null);
  const focusTimer = useRef<number | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const subRef = useRef<HTMLDivElement>(null);
  useEffect(() => () => {
    if (infoTimer.current) window.clearTimeout(infoTimer.current);
    if (focusTimer.current) window.clearTimeout(focusTimer.current);
  }, []);
  /* 选模型: 主菜单左侧弹出二级菜单 (底边对齐主菜单; 左边放不下才翻到右边); 较早模型在同一个二级菜单里就地展开。
   * Esc 先关二级, 再关主菜单 */
  const [sub, setSub] = useState(!!initialSub);
  const [older, setOlder] = useState(false);
  const width = 280;
  const subWidth = Math.min(316, Math.max(240, window.innerWidth - 24));
  const left = Math.min(window.innerWidth - width - 12, Math.max(12, anchor.right - width));
  const spaceAbove = anchor.top - 8 - 12;
  const spaceBelow = window.innerHeight - anchor.bottom - 8 - 12;
  /* 跟「+」菜单同一条规矩: 输入框在窗口中间 (首页) 往下弹, 贴底才往上 */
  const below = (anchor.top + anchor.bottom) / 2 < window.innerHeight * 0.6 ? spaceBelow >= 160 : (spaceAbove < 420 && spaceBelow > spaceAbove);
  const bottom = window.innerHeight - anchor.top + 8;
  const vert: React.CSSProperties = below ? { top: anchor.bottom + 8 } : { bottom };
  const maxHeight = Math.max(160, Math.min(560, below ? spaceBelow : spaceAbove));
  const subOnLeft = left - 8 - subWidth >= 12;
  const subLeft = subOnLeft
    ? Math.max(12, left - 8 - subWidth)
    : Math.max(12, Math.min(window.innerWidth - subWidth - 12, left + width + 8));

  useEffect(() => {
    const down = (e: MouseEvent) => {
      const t = e.target as Element;
      if (ref.current?.contains(t) || subRef.current?.contains(t) || t.closest?.(insideSelector)) return;
      /* 菜单里弹出的二层浮层 (Director 悬停面板 / 模型说明卡) 也挂在 body 上 */
      if (t.closest?.('.nx-dp-panel, .atl-model__info-pop, [data-model-info-pop]')) return;
      onClose();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing || e.keyCode === 229) return;
      /* 模型搜索框里有字时先让输入框清搜索词, 不急着把整块二级菜单收掉 */
      const target = e.target as HTMLInputElement | null;
      if (target?.tagName === 'INPUT' && target.value && subRef.current?.contains(target)) return;
      e.preventDefault(); e.stopPropagation();
      if (initialSub) { onClose(); return; }
      if (sub) setSub(false); else onClose();
    };
    document.addEventListener('mousedown', down, true);
    document.addEventListener('keydown', key, true);
    return () => { document.removeEventListener('mousedown', down, true); document.removeEventListener('keydown', key, true); };
  }, [onClose, sub, initialSub, insideSelector]);
  /* ↑↓ 在两个菜单的行之间走 (滑杆自己吃左右键); 二级开着时它的行也算进来; 搜索框内支持 ↓ 直接跳第一行、Enter 直接选中 */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      const t = e.target as HTMLElement | null;
      if (!t || t.closest('[role="slider"]')) return;
      if (t.tagName === 'INPUT' && subRef.current?.contains(t)) {
        if (e.key === 'ArrowDown') {
          const first = subRef.current.querySelector<HTMLButtonElement>('button.orch-mm__row:not(:disabled)');
          if (first) { e.preventDefault(); first.focus(); }
        } else if (e.key === 'Enter') {
          const first = subRef.current.querySelector<HTMLButtonElement>('button.orch-mm__row:not(:disabled)');
          if (first) { e.preventDefault(); first.click(); }
        }
        return;
      }
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      if (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable) return;
      const inMenu = !!ref.current?.contains(t) || !!subRef.current?.contains(t) || !!t.closest?.(insideSelector);
      if (!inMenu) return;
      const inSub = !!subRef.current?.contains(t);
      if (e.key === (subOnLeft ? 'ArrowLeft' : 'ArrowRight') && !inSub && t.closest('.orch-mm__row--model')) {
        e.preventDefault(); setSub(true);
        if (focusTimer.current) window.clearTimeout(focusTimer.current);
        focusTimer.current = window.setTimeout(() => subRef.current?.querySelector<HTMLButtonElement>('.orch-mm__row.is-on, .orch-mm__row')?.focus(), 0);
        return;
      }
      if (e.key === (subOnLeft ? 'ArrowRight' : 'ArrowLeft') && inSub) {
        e.preventDefault(); setSub(false); ref.current?.querySelector<HTMLButtonElement>('.orch-mm__row--model')?.focus();
        return;
      }
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      const host = inSub ? subRef.current : ref.current;
      const rows = [...(host?.querySelectorAll<HTMLButtonElement>('button.orch-mm__row') ?? [])];
      if (!rows.length) return;
      e.preventDefault();
      const i = rows.indexOf(document.activeElement as HTMLButtonElement);
      rows[e.key === 'ArrowDown' ? (i + 1) % rows.length : (i <= 0 ? rows.length - 1 : i - 1)]!.focus();
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [subOnLeft, insideSelector]);

  const models = data?.models ?? [];
  const primary = models.slice(0, primaryCount);
  const rest = models.slice(primaryCount);
  /* BYOK 列表常有 80~300 个模型: 首帧只渲染前 36 条 (+ 确保当前选中项可见),
   * 滚动到底部哨兵再按批补渲, 把打开模型选择器的 55ms 长任务压到 12ms 内 */
  const MODEL_PAGE_SIZE = 36;
  const [visiblePrimaryCount, setVisiblePrimaryCount] = useState(MODEL_PAGE_SIZE);
  const listSentinelRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const curIdx = currentModel ? primary.findIndex((m) => m.id === currentModel) : -1;
    const minNeeded = curIdx >= MODEL_PAGE_SIZE ? Math.min(primary.length, curIdx + 12) : MODEL_PAGE_SIZE;
    setVisiblePrimaryCount(minNeeded);
  }, [data, currentModel]); // eslint-disable-line react-hooks/exhaustive-deps
  const hasMorePrimary = visiblePrimaryCount < primary.length;
  useEffect(() => {
    if (!sub || !hasMorePrimary) return;
    const el = listSentinelRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        React.startTransition(() => setVisiblePrimaryCount((n) => n + 40));
      }
    }, { root: el.parentElement, rootMargin: '160px 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, [sub, hasMorePrimary, visiblePrimaryCount]);
  const visiblePrimary = hasMorePrimary ? primary.slice(0, visiblePrimaryCount) : primary;
  /* 当前选的在「较早模型」里 → 默认展开, 不然看不见勾 (含异步 data 到达后补展) */
  useEffect(() => { if (rest.some((m) => m.id === currentModel)) setOlder(true); }, [currentModel, data]); // eslint-disable-line react-hooks/exhaustive-deps

  const efforts = model?.efforts ?? [];
  const row = (m: CodexMenuModel) => (
    <button key={m.id} type="button" role="menuitemradio" aria-checked={m.id === currentModel} disabled={rowDisabled?.(m.id)}
      className={`orch-mm__row${m.id === currentModel ? ' is-on' : ''}`} onClick={() => onModel(m.id)}>
      {iconOf && <span className="orch-mm__icon" aria-hidden>{iconOf(m.id)}</span>}
      <span className="orch-mm__label">
        <span className="orch-mm__name">{prettyName(m)}</span>
        {m.subLabel && <span className="orch-mm__provider" title={m.subLabel}>{m.subLabel}</span>}
      </span>
      {m.badge && <span className={`orch-mm__badge${m.badgeTone ? ` is-${m.badgeTone}` : ''}`}>{m.badge}</span>}
      {m.id === currentModel && <Check />}
      {infoOf && (
        <span
          className="orch-mm__info"
          aria-label={zh ? '模型信息' : 'Model info'}
          onClick={(e) => e.stopPropagation()}
          onMouseEnter={(e) => {
            const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
            if (infoTimer.current) window.clearTimeout(infoTimer.current);
            infoTimer.current = window.setTimeout(() => setInfo({ id: m.id, rect }), 120);
          }}
          onMouseLeave={() => { if (infoTimer.current) window.clearTimeout(infoTimer.current); infoTimer.current = window.setTimeout(() => setInfo(null), 150); }}
        >
          <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden><circle cx="8" cy="8" r="6" /><path d="M8 7.3v3.6" /><circle cx="8" cy="5" r=".6" fill="currentColor" stroke="none" /></svg>
        </span>
      )}
    </button>
  );
  const infoBody = info && infoOf ? infoOf(info.id) : null;

  return createPortal(
    <>
    <div ref={ref} className={`atl-model__menu orch-mm${below ? ' is-below' : ''}`} role="menu" style={{ left, ...vert, width, maxHeight, overflowY: 'auto' }} onClick={(e) => e.stopPropagation()}>
        {top}
        {efforts.length > 1 && (
          <>
            <EffortSlider levels={efforts} value={effort ?? efforts[efforts.length - 1]!} zh={zh} onPick={onEffort} labelOf={labelOf} />
            <div className="orch-mm__sep" />
          </>
        )}
        {mid && (
          <>
            {mid}
            <div className="orch-mm__sep" />
          </>
        )}
        {model?.fastTier && (
          <>
            <button type="button" role="menuitemcheckbox" aria-checked={fastOn} className="orch-mm__row orch-mm__row--fast" onClick={() => onFast(!fastOn)}>
              <Bolt className="orch-mm__bolt" />
              <span className="orch-mm__label">
                {zh ? '快速' : model.fastTier.name}
                <span className="orch-mm__sub">{zh ? '1.5 倍速度，用量更多' : (model.fastTier.description ?? '')}</span>
              </span>
              <span className={`orch-mm__switch${fastOn ? ' is-on' : ''}`} aria-hidden><span /></span>
            </button>
            <div className="orch-mm__sep" />
          </>
        )}
        <button type="button" aria-haspopup="menu" aria-expanded={sub} className={`orch-mm__row orch-mm__row--model${sub ? ' is-hover' : ''}`} onClick={() => setSub(true)} onMouseEnter={() => setSub(true)}>
          {iconOf && currentModel && <span className="orch-mm__icon" aria-hidden>{iconOf(currentModel)}</span>}
          <span className="orch-mm__label">{modelName}</span>
          <Chevron />
        </button>
    </div>
    {sub && (
      <div ref={subRef} className={`atl-model__menu orch-mm orch-mm--sub${subOnLeft ? ' is-left' : ' is-right'}${below ? ' is-below' : ''}`} role="menu"
        style={{ left: subLeft, ...vert, width: subWidth, maxHeight }} onClick={(e) => e.stopPropagation()}>
        {!hideSubHead && <div className="orch-mm__head">{zh ? '选择模型' : 'Model'}</div>}
        {subTop}
        <div className="orch-mm__list">
          {data === null && <div className="orch-mm__empty neox-text-shimmer">{zh ? '读取中…' : 'Loading…'}</div>}
          {data && !models.length && <div className="orch-mm__empty">{emptyText ?? (zh ? '无法加载模型' : 'Could not load models')}</div>}
          {visiblePrimary.map(row)}
          {hasMorePrimary && <div ref={listSentinelRef} style={{ height: 1 }} aria-hidden="true" />}
          {rest.length > 0 && (
            <>
              <button type="button" className="orch-mm__row orch-mm__row--older" aria-expanded={older} onClick={() => setOlder((v) => !v)}>
                <span className="orch-mm__label">{zh ? '较早模型' : 'Older models'}</span>
                <Chevron open={older} />
              </button>
              {older && <div className="orch-mm__older">{rest.map(row)}</div>}
            </>
          )}
        </div>
        {subFoot}
      </div>
    )}
    {info && infoBody && (
      <div
        className="atl-model__info-pop"
        style={{
          top: Math.min(window.innerHeight - 220, Math.max(12, info.rect.top - 10)),
          ...(subOnLeft ? { right: window.innerWidth - subLeft + 8 } : { left: subLeft + subWidth + 8 }),
        }}
        onMouseEnter={() => { if (infoTimer.current) window.clearTimeout(infoTimer.current); }}
        onMouseLeave={() => setInfo(null)}
      >
        {infoBody}
      </div>
    )}
    </>,
    document.body,
  );
};
