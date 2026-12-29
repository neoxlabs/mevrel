
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useExclusivePopover } from '../../hooks/useExclusivePopover';
import { createPortal } from 'react-dom';
import { useI18n } from '../../hooks/useI18n';
import { useAppStore } from '../../../state/appStore';
import { rememberCodeWorkspace, takeCodeWorkspace, fallbackCodeWorkspace, normalizeAgentMode } from '../../app/modeWorkspaceBinding';
import { ModeSwitchNotice, nextNoticeKind, type NoticeKind } from './ModeSwitchNotice';
import { getActiveOverlayId, getModeModule, listModeModules, setActiveOverlay, useActiveOverlay } from './modeRegistry';
import { useEditionMembership, useModeEntitlementState } from './editionHooks';
import { preferredModeForPlan } from './ModeEntitlementGuard';

import brandWorkImg from '../../assets/icons/neox-work-coordinated-art-fixed-canvas-RGBA-60.webp?inline';
import brandCodeImg from '../../assets/icons/neox-code-coordinated-art-fixed-canvas-RGBA-60.webp?inline';
import brandWorkWhiteImg from '../../assets/icons/neox-work-wordmark-white-RGBA-60.webp?inline';
import brandCodeWhiteImg from '../../assets/icons/neox-code-wordmark-white-RGBA-60.webp?inline';
import brandPilotImg from '../../assets/icons/neox-pilot-coordinated-art-fixed-canvas-RGBA-60.webp?inline';
import brandPilotWhiteImg from '../../assets/icons/neox-pilot-wordmark-white-RGBA-60.webp?inline';
import brandMarkImg from '../../assets/brand/mark-ring-96.webp?inline';
import { beginShellSwitch, endShellSwitch } from './shellSwitchFade';

type AgentModeValue = 'work' | 'code' | 'pilot';

/** 进程级 mode home 路径缓存: work/pilot 家目录在会话期内不变，避免每次切模式串行 await agentModeEnsureHome */
const modeHomeCache = new Map<string, Promise<{ success?: boolean; path?: string } | null>>();
function ensureModeHomeCached(api: any, m: 'work' | 'pilot'): Promise<{ success?: boolean; path?: string } | null> {
  if (typeof api?.agentModeEnsureHome !== 'function') return Promise.resolve(null);
  const hit = modeHomeCache.get(m);
  if (hit) return hit;
  const p = Promise.resolve(api.agentModeEnsureHome(m))
    .then((res: any) => {
      if (!res?.path) modeHomeCache.delete(m);
      return res ?? null;
    })
    .catch(() => {
      modeHomeCache.delete(m);
      return null;
    });
  modeHomeCache.set(m, p);
  return p;
}

interface ModeOption {
  id: AgentModeValue;
  brandImg: string;
  altText: string;   // 无障碍
  hint: string;      // 描述
}

function getOptions(zh: boolean, dark: boolean): ModeOption[] {
  return [
    {
      id: 'work',
      brandImg: dark ? brandWorkWhiteImg : brandWorkImg,
      altText: 'Mevrel Work',
      hint: zh ? '工作 · 改稿 · 文档 · 调研' : 'Work · revise · docs · research',
    },
    {
      id: 'code',
      brandImg: dark ? brandCodeWhiteImg : brandCodeImg,
      altText: 'Mevrel Code',
      hint: zh ? '编码 · 完整工程能力' : 'Code · full engineering',
    },
    {
      id: 'pilot',
      brandImg: dark ? brandPilotWhiteImg : brandPilotImg,
      altText: 'Mevrel Pilot',
      hint: zh ? '领航 · 带一队助理干活' : 'Pilot · lead a team of assistants',
    },
  ];
}

export const NeoxModePicker: React.FC<{
  currentMode?: AgentModeValue | null;
  disabled?: boolean;
}> = ({ currentMode, disabled }) => {
  const { isZh } = useI18n();
  const { darkMode, workspace } = useAppStore();
  const workspacePath = workspace?.path ?? null;
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  /* Pilot 住在云端, 只有开通了的账号能用 —— 没开通的菜单里不出现 (每次打开菜单问一次, 登录 / 开通后不用重启) */
  const [pilotOk, setPilotOk] = useState(false);
  /* UI 3.0: 分段常驻, 不再有「打开菜单」这个时机 —— 挂载时问一次, 窗口回到前台再问 (登录 / 开通后不用重启) */
  useEffect(() => {
    const api = (window as { neox?: { pilotAvailable?: () => Promise<boolean> } }).neox;
    const check = () => { void api?.pilotAvailable?.().then((v) => setPilotOk(v === true)).catch(() => setPilotOk(false)); };
    check();
    window.addEventListener('focus', check);
    return () => window.removeEventListener('focus', check);
  }, []);
  useEffect(() => {
    if (!open) return;
    const t = window.setTimeout(() => {
      const rows = menuRef.current?.querySelectorAll<HTMLElement>('button:not([disabled])');
      if (!rows || rows.length === 0) return;
      const checked = [...rows].find(el => el.getAttribute('aria-checked') === 'true');
      (checked ?? rows[0]).focus();
    }, 0);
    return () => {
      window.clearTimeout(t);
      if (!document.activeElement || document.activeElement === document.body) {
        btnRef.current?.focus();
      }
    };
  }, [open]);
  useExclusivePopover('mode-picker', open, () => setOpen(false));

  /* 本地"最近手动切换"状态: 用于无 activeSession 场景 (workspace 视图),
   * 点击后 currentMode 不会变 (session 缺席), 用 manualMode 立刻刷新品牌图。
   * 只有当 currentMode 命中 manualMode 时才让位; 否则视为 workspace-switch 的 stale
   * lastSession 恢复 (agentMode ≠ 用户刚选的 mode), 保持 manualMode 防"首次切 auto-revert"。 */
  const [manualMode, setManualMode] = useState<AgentModeValue | null>(null);
  useEffect(() => {
    if (manualMode && currentMode && currentMode === manualMode) setManualMode(null);
  }, [currentMode, manualMode]);

  /* 内置三段 + 注册进来的模式模块; 所有模式入口常驻可见, 未开通的标轻标签, 绝不藏掉历史记录 */
  const options: ModeOption[] = [
    ...getOptions(isZh, darkMode === 'dark'),
    ...listModeModules().map((m) => ({ id: m.id as AgentModeValue, brandImg: darkMode === 'dark' ? m.brand.dark : m.brand.light, altText: m.brand.alt, hint: m.hint(isZh) })),
  ];
  const { modes: entitled, settled: entitlementsSettled } = useModeEntitlementState();
  const membership = useEditionMembership();
  /* 回落链补 window.__neoxDefaultAgentMode (main.tsx 挂载前已 seed) — 无 active
   * session 时 brand 图才能跟 defaultAgentMode 一致, 不再"侧栏 Work 牌子 Code". */
  const windowDefault = ((): AgentModeValue | null => {
    const m = typeof window !== 'undefined'
      ? (window as { __neoxDefaultAgentMode?: string }).__neoxDefaultAgentMode : null;
    return m ? normalizeAgentMode(m) : null;
  })();
  const displayMode: AgentModeValue = manualMode ?? currentMode ?? windowDefault ?? 'code';
  /* 叠加模块 (Orch 等): 底层模式对得上时, 左上显示的是模块 */
  const overlay = useActiveOverlay();
  const displayId = (overlay && overlay.overlay.baseMode === displayMode ? overlay.id : displayMode) as AgentModeValue;
  const active = options.find((o) => o.id === displayId) ?? options[options.length - 1];
  const isWin32 = typeof document !== 'undefined'
    && document.documentElement.getAttribute('data-platform') === 'win32';

  /* 定位 popover — 隐藏的 0×0 副本绝不弹出，且强制避开 macOS 顶部红绿灯安全区 (top >= 44) */
  useEffect(() => {
    if (!open || !btnRef.current) { setPos(null); return; }
    const r = btnRef.current.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) {
      setPos(null);
      setOpen(false);
      return;
    }
    const left = Math.round(Math.max(12, Math.min(r.left, window.innerWidth - 292)));
    const top = Math.round(Math.max(44, r.bottom + 6));
    setPos({ top, left });
  }, [open]);

  /* 外点 / Esc 关闭 + 上下键切换菜单项 */
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      const t = e.target as Node;
      if (btnRef.current?.contains(t) || menuRef.current?.contains(t)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        return;
      }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Home' || e.key === 'End') {
        const rows = menuRef.current?.querySelectorAll<HTMLElement>('button:not([disabled])');
        if (!rows || rows.length === 0) return;
        e.preventDefault();
        const cur = Array.from(rows).indexOf(document.activeElement as HTMLElement);
        const nextIdx = e.key === 'Home' ? 0
          : e.key === 'End' ? rows.length - 1
          : e.key === 'ArrowDown' ? (cur < 0 ? 0 : (cur + 1) % rows.length)
          : (cur <= 0 ? rows.length - 1 : cur - 1);
        rows[nextIdx]?.focus();
      }
    };
    window.addEventListener('mousedown', onDoc);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('mousedown', onDoc);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [open]);

  /* 切模式提示 (ModeSwitchNotice) + 选中段亮一下 */
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [notice, setNotice] = useState<{
    kind: Exclude<NoticeKind, 'none'>; from: AgentModeValue; to: AgentModeValue;
    anchor: { top: number; left: number } | null;
  } | null>(null);
  const [flash, setFlash] = useState<AgentModeValue | null>(null);
  const flashTimer = useRef<number | null>(null);
  const flashSeg = useCallback((m: AgentModeValue) => {
    if (flashTimer.current) window.clearTimeout(flashTimer.current);
    setFlash(m);
    flashTimer.current = window.setTimeout(() => setFlash(null), 950);
  }, []);
  useEffect(() => () => { if (flashTimer.current) window.clearTimeout(flashTimer.current); }, []);

  const switchTo = useCallback(async (mode: AgentModeValue, opts?: { quiet?: boolean }) => {
    setOpen(false);
    if (busy || disabled || mode === active.id) return;
    const prev = active.id;
    setNotice(null);
    const api = (window as any).neox;
    setBusy(true);
    beginShellSwitch();
    try {
      setManualMode(mode);
      try { window.localStorage.removeItem('neox-mode-switch-in-progress'); } catch { /* ignore */ }
      /* 持久化默认模式不阻塞 UI 切换 —— 本地 state 与全局标记立即可用 */
      if (typeof api?.agentModeSetDefault === 'function') {
        void api.agentModeSetDefault(mode).catch(() => {});
      }
      /* 把 window 侧全局也更新, useAgentModeVariant 无 activeSession 时读它 */
      try { (window as { __neoxDefaultAgentMode?: string }).__neoxDefaultAgentMode = mode; } catch { /* ignore */ }
      window.dispatchEvent(new CustomEvent('neox:agent-mode-default-changed', { detail: { defaultAgentMode: mode, userInitiated: !opts?.quiet } }));
      window.dispatchEvent(new CustomEvent('neox:clear-active-session'));
      if (mode === 'code') {
        try {
          /* 复用进程级缓存的 mode homes, 免去每次切回 Code 重新发 2 路 IPC */
          const homes = await Promise.all((['work', 'pilot'] as const).map((m) =>
            ensureModeHomeCached(api, m).then((h) => h?.path ?? null),
          ));
          const restore = (await takeCodeWorkspace(workspacePath, homes))
            ?? (await fallbackCodeWorkspace(workspacePath, homes));
          if (restore) {
            window.dispatchEvent(new CustomEvent('neox:open-workspace', { detail: { path: restore, silent: true } }));
          }
        } catch { /* 还原失败就停在当前工作区, 不阻塞切模式 */ }
      }
      if ((mode === 'work' || mode === 'pilot') && typeof api?.agentModeEnsureHome === 'function') {
        try {
          const [home, ...otherHomes] = await Promise.all([
            ensureModeHomeCached(api, mode),
            ...(['work', 'pilot'] as const).filter((m) => m !== mode)
              .map((m) => ensureModeHomeCached(api, m).then((h) => h?.path ?? null)),
          ]);
          /* 记住原 Code 项目放后台，不阻塞切工作区 */
          void rememberCodeWorkspace(workspacePath, [home?.path, ...otherHomes]).catch(() => {});
          if (home?.success && home.path) {
            try { window.localStorage.setItem('neox-mode-switch-in-progress', mode); } catch { /* ignore */ }
            window.dispatchEvent(new CustomEvent('neox:open-workspace', { detail: { path: home.path, silent: true } }));
          }
        } catch { /* home 建不出来不阻塞切模式 */ }
      }

      if (!opts?.quiet) {
        const kind = nextNoticeKind();
        flashSeg(mode);
        if (kind !== 'none') {
          const r = rootRef.current?.getBoundingClientRect();
          setNotice({ kind, from: prev, to: mode, anchor: r ? { top: r.bottom + 8, left: r.left } : null });
        }
      } else {
        flashSeg(mode);
      }
    } catch (e) {
      console.error('[NeoxModePicker] switch failed:', e);
    } finally {
      setBusy(false);
      endShellSwitch();
    }
  }, [active.id, busy, disabled, workspacePath, flashSeg]);

  /* 别处要切模式 (团队只在 Code 用: Work 里点团队先切 Code) 走同一个 switchTo, 不另起一套 */
  /* 选模式: 叠加模块 = 切到它的底层模式 + 打开模块; 内置模式 = 关掉模块再切 */
  const pick = useCallback(async (id: AgentModeValue) => {
    if (busy || disabled) return;
    const m = getModeModule(id);
    if (m?.overlay) {
      setOpen(false);
      if (id === active.id) return;
      const base = m.overlay.baseMode as AgentModeValue;
      setActiveOverlay(id);
      if (base !== displayMode) await switchTo(base, { quiet: true });
      else window.dispatchEvent(new CustomEvent('neox:clear-active-session'));
      flashSeg(id);
      return;
    }
    if (getActiveOverlayId() && id === displayMode) {
      setOpen(false);
      setActiveOverlay(null);
      window.dispatchEvent(new CustomEvent('neox:clear-active-session'));
      flashSeg(id);
      return;
    }
    setActiveOverlay(null);
    await switchTo(id);
  }, [active.id, busy, disabled, displayMode, switchTo, flashSeg]);
  const switchRef = useRef(switchTo);
  switchRef.current = switchTo;
  useEffect(() => {
    const onSwitch = (e: Event) => {
      const d = (e as CustomEvent<{ mode?: AgentModeValue; quiet?: boolean }>).detail;
      if (d?.mode) void switchRef.current(d.mode, { quiet: d.quiet });
    };
    window.addEventListener('neox:switch-mode', onSwitch);
    return () => window.removeEventListener('neox:switch-mode', onSwitch);
  }, []);

  const closeNotice = useCallback(() => setNotice(null), []);
  /* 所有已注册模式常驻可见 (不隐藏未开通模式，保证用户随时可回看/迁移旧会话)；
   * 订阅了单一产品线套餐时，把该主模式排到下拉列表首位。 */
  const preferredMode = preferredModeForPlan(membership?.plan?.product, entitled);
  const segs = options
    .filter((o) => o.id === displayMode || o.id !== 'pilot' || pilotOk)
    .sort((a, b) => {
      if (preferredMode) {
        if (a.id === preferredMode) return -1;
        if (b.id === preferredMode) return 1;
      }
      const aOk = entitled[a.id] !== false ? 0 : 1;
      const bOk = entitled[b.id] !== false ? 0 : 1;
      return aOk - bOk;
    });
  const modeName = (id: AgentModeValue) => (id === 'work' ? 'Work' : id === 'code' ? 'Code' : id === 'pilot' ? 'Pilot' : (getModeModule(id)?.label(isZh) ?? id));
  return (
    <div ref={rootRef} className={`neox-mode-pick${busy ? ' is-busy' : ''}${flash ? ' is-flash' : ''}`}>
      <button
        ref={btnRef}
        type="button"
        className={`neox-mode-pick__btn${open ? ' is-open' : ''}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={isZh ? `模式: ${modeName(active.id)}` : `Mode: ${modeName(active.id)}`}
        title={isZh ? '切换模式' : 'Switch mode'}
        disabled={disabled || busy}
        onClick={() => setOpen((v) => !v)}
      >
        {isWin32 && <img className="neox-mode-pick__mark" src={brandMarkImg} alt="" aria-hidden draggable={false} />}
        <img className="neox-mode-pick__brand" src={active.brandImg} alt={active.altText} draggable={false} />
        <svg className="neox-mode-pick__chev" viewBox="0 0 12 12" width="10" height="10" aria-hidden><path d="M3 4.5 6 7.5 9 4.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </button>
      {open && pos && createPortal(
        <div ref={menuRef} className="neox-mode-pick__menu" role="menu" style={{ top: pos.top, left: pos.left }}>
          {segs.map((o) => {
            const isActive = o.id === active.id;
            const unentitled = entitlementsSettled && entitled[o.id] === false;
            const tag = unentitled
              ? (o.id === 'code'
                ? (isZh ? '自带 Key 可用' : 'BYOK ok')
                : (isZh ? '仅查看' : 'View only'))
              : null;
            return (
              <button
                key={o.id}
                type="button"
                role="menuitemradio"
                aria-checked={isActive}
                className={`neox-mode-pick__item${isActive ? ' is-on' : ''}${unentitled ? ' is-unentitled' : ''}`}
                onClick={() => { void pick(o.id); }}
              >
                <span className="neox-mode-pick__head">
                  <img src={o.brandImg} alt={o.altText} draggable={false} />
                  {tag && <span className="neox-mode-pick__tag">{tag}</span>}
                </span>
                <span className="neox-mode-pick__hint">{o.hint}</span>
                {isActive && <svg className="neox-mode-pick__check" viewBox="0 0 14 14" width="14" height="14" aria-hidden><path d="M3 7.4 5.8 10 11 4.2" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" /></svg>}
              </button>
            );
          })}
        </div>,
        document.body,
      )}
      {notice && (
        <ModeSwitchNotice
          kind={notice.kind}
          from={notice.from}
          to={notice.to}
          zh={isZh}
          anchor={notice.anchor}
          onUndo={() => { const back = notice.from; setNotice(null); void switchTo(back, { quiet: true }); }}
          onClose={closeNotice}
        />
      )}
    </div>
  );
};

export default NeoxModePicker;
