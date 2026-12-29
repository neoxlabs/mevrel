/**
 * 模式权益提示与发送拦截守卫 (V-4 演进):
 *
 *   · 所有模式入口始终保留可见，不再强行把用户踢出当前模式、也不隐藏历史记录 (用户随时可回 Code 翻看或迁移旧会话)
 *   · 权限控制下沉到「发送 / 模型层」:
 *       - 套餐不含某模式时，历史记录完整保留、可自由浏览/复制/迁出
 *       - 编码模式 (code) 即使未包含在当前订阅内，仍允许用户使用自定义接口 (BYOK / 本机模型) 继续对话；仅拦截云端订阅模型发送
 *       - 其他未开通的模式，拦截发送并提示开通
 *   · 若用户订阅了单一产品线套餐 (如编码版 neox-code) 且正停留在无会话的空首页，会在空闲帧平滑切到该主模式 (不阻塞登录)
 *   · 只有在「确定」拿到云端权限表 (settled = true) 时才生效；启动中、断网、未登录均不误拦
 */
import React, { useContext, useEffect, useRef, useState } from 'react';
import { getEditionHook, useEditionMembership, useModeEntitlementState } from './editionHooks';
import { getModeModule } from './modeRegistry';
import { getSessionActiveContext } from '../../../state/sessionStore';
import { useI18n } from '../../hooks/useI18n';
import './capability-gate.css';

const BUILTIN_FALLBACK = ['work', 'code'] as const;

/** 套餐产品线优先对应的主模式 (如编码版 neox-code 优先 Code，办公版 neox-office 优先 Work) */
export function preferredModeForPlan(
  planProduct: string | null | undefined,
  modes: Record<string, boolean>,
): string | null {
  const p = (planProduct ?? '').trim().toLowerCase();
  if (p === 'neox-code' && modes.code !== false) return 'code';
  if ((p === 'neox-office' || p === 'neox-work') && modes.work !== false) return 'work';
  return null;
}

/** 纯函数 (单测测这个): 在未开通的模式里 → 推荐切去哪个已开通模式 (优先产品线主模式，其次办公/编码)；无可切 → null */
export function lockedModeFallback(
  mode: string | null | undefined,
  modes: Record<string, boolean>,
  settled: boolean,
  planProduct?: string | null,
): string | null {
  if (!settled || !mode) return null;
  if (modes[mode] !== false) return null;
  const preferred = preferredModeForPlan(planProduct, modes);
  if (preferred && preferred !== mode && modes[preferred] !== false) return preferred;
  for (const m of BUILTIN_FALLBACK) if (modes[m] !== false && m !== mode) return m;
  return null;
}

/** 纯函数: 这个模式是否未包含在当前套餐中 (不考虑 BYOK 例外) */
export function isModeLocked(mode: string | null | undefined, modes: Record<string, boolean>, settled: boolean): boolean {
  return !!settled && !!mode && modes[mode] === false;
}

/**
 * 纯函数: 当前在输入框点击发送是否应被模式权益拦截。
 * - BYOK (自定义接口 / 本地模型) 在编码模式 (code) 下放行，不因未订编码套餐阻断用户自带 Key
 * - 云端订阅模型或其他未开通模式照常拦截，历史只读
 */
export function isModeSendBlocked(
  mode: string | null | undefined,
  modes: Record<string, boolean>,
  settled: boolean,
  usesByokModel = false,
): boolean {
  if (!isModeLocked(mode, modes, settled)) return false;
  if (mode === 'code' && usesByokModel) return false;
  return true;
}

export function modeDisplayName(mode: string, zh: boolean): string {
  if (mode === 'work') return zh ? '办公' : 'Work';
  if (mode === 'code') return zh ? '编码' : 'Code';
  if (mode === 'pilot') return 'Pilot';
  return getModeModule(mode)?.label(zh) ?? mode;
}

/** 纯函数: 顶栏提示文案 (不再强切，明确告知可查看历史并给出切往已开通模式的入口) */
export function lockedModeText(from: string, to: string | null, zh: boolean): string {
  const f = modeDisplayName(from, zh);
  if (from === 'code') {
    return zh
      ? '当前套餐不含编码模式，历史记录可随时查看；使用自定义接口 (BYOK) 仍可继续对话'
      : 'Your plan doesn’t include Code mode. History stays viewable, and your own API key (BYOK) still works.';
  }
  if (!to) return zh ? `当前套餐不含${f}模式，历史记录仅可查看` : `Your plan doesn’t include ${f} mode — history is view-only`;
  return zh ? `当前套餐不含${f}模式，历史记录仅可查看` : `Your plan doesn’t include ${f} mode — history is view-only`;
}

/**
 * 纯函数 (守卫每次渲染走一步, 单测按时间线喂):
 * - 不再因为撤权就强行踢出模式 (switchTo 恒为 null，由用户自主点击横幅按钮切换，彻底消除登录后强切工作区造成的卡顿与历史“消失”感)
 * - 仅在当前模式未开通、套餐有产品线主模式且用户正处于无会话的空首页时，可平滑落地到该产品线主模式 (autoLandTo)
 */
export function stepModeGuard(
  handled: string | null,
  ambient: string | null,
  modes: Record<string, boolean>,
  settled: boolean,
  opts?: { planProduct?: string | null; hasActiveSession?: boolean; userPickedMode?: boolean },
): {
  handled: string | null;
  switchTo: string | null;
  autoLandTo: string | null;
  notice: { from: string; to: string | null } | null;
} {
  if (!settled || !ambient) return { handled: null, switchTo: null, autoLandTo: null, notice: null };
  const preferred = preferredModeForPlan(opts?.planProduct, modes);
  /* 当前模式未开通且停在空首页：平滑优先展示该产品线主模式（绝不打断正在看会话或刚手动切模式的人） */
  if (
    preferred
    && ambient !== preferred
    && !opts?.hasActiveSession
    && !opts?.userPickedMode
    && modes[ambient] === false
  ) {
    const landKey = `land:${ambient}->${preferred}`;
    if (handled === landKey) return { handled, switchTo: null, autoLandTo: null, notice: null };
    return { handled: landKey, switchTo: null, autoLandTo: preferred, notice: null };
  }

  if (!isModeLocked(ambient, modes, settled)) return { handled: null, switchTo: null, autoLandTo: null, notice: null };
  const target = lockedModeFallback(ambient, modes, settled, opts?.planProduct);
  const key = `${ambient}->${target ?? ''}`;
  if (handled === key) return { handled, switchTo: null, autoLandTo: null, notice: null };
  return { handled: key, switchTo: null, autoLandTo: null, notice: { from: ambient, to: target } };
}

/** 会话所在模式当前是否禁止发送 (输入框用: 传 usesByokModel 让 Code 下 BYOK 放行) */
export function useModeLocked(mode: string | null | undefined, usesByokModel = false): boolean {
  const { modes, settled } = useModeEntitlementState();
  return isModeSendBlocked(mode, modes, settled, usesByokModel);
}

const openUpgrade = () => getEditionHook('openUpgradeUrl')('pricing');
const openModelPicker = () => {
  try { window.dispatchEvent(new CustomEvent('neox:open-model-picker')); } catch { /* ignore */ }
};

/** 输入框上方那一行 (当前选中的是云端套餐模型但该模式未开通时) */
export const ModeLockedNotice: React.FC<{ mode: string }> = ({ mode }) => {
  const { isZh } = useI18n();
  const isCode = mode === 'code';
  return (
    <div className="nx-capgate is-compact nx-modelock" role="note" data-status="locked">
      <span className="nx-capgate__text">
        {isCode
          ? (isZh ? '当前套餐不含编码模式，历史可随时查看；切换自定义接口 (BYOK) 可继续对话' : 'Your plan doesn’t include Code mode — switch to your own API key (BYOK) to chat, or upgrade')
          : (isZh ? `当前套餐不含${modeDisplayName(mode, true)}模式，历史会话仅可查看` : `Your plan doesn’t include ${modeDisplayName(mode, false)} mode — this chat is read-only`)}
      </span>
      {isCode && (
        <button type="button" className="nx-capgate__btn" onClick={openModelPicker}>
          {isZh ? '切换模型' : 'Switch model'}
        </button>
      )}
      <button type="button" className="nx-capgate__btn" onClick={openUpgrade}>{isZh ? '开通' : 'Upgrade'}</button>
    </div>
  );
};

function ambientMode(): string | null {
  try { return (window as { __neoxDefaultAgentMode?: string }).__neoxDefaultAgentMode ?? null; } catch { return null; }
}

/** 外壳顶层挂一个: 权限变更时轻提示不强踢；当前模式未开通时空首页平滑优先落到产品线主模式 */
export const ModeEntitlementGuardHost: React.FC = () => {
  const { isZh } = useI18n();
  const { modes, settled } = useModeEntitlementState();
  const membership = useEditionMembership();
  const activeSession = useContext(getSessionActiveContext()) ?? null;
  const planProduct = membership?.plan?.product ?? null;
  const [ambient, setAmbient] = useState<string | null>(ambientMode);
  const userPickedRef = useRef(false);
  useEffect(() => {
    const on = (e: Event) => {
      if ((e as CustomEvent<{ userInitiated?: boolean }>).detail?.userInitiated) userPickedRef.current = true;
      setAmbient(ambientMode());
    };
    window.addEventListener('neox:agent-mode-default-changed', on);
    return () => window.removeEventListener('neox:agent-mode-default-changed', on);
  }, []);
  const [notice, setNotice] = useState<{ from: string; to: string | null } | null>(null);
  const handled = useRef<string | null>(null);
  const landTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const step = stepModeGuard(handled.current, ambient, modes, settled, {
      planProduct,
      hasActiveSession: !!activeSession,
      userPickedMode: userPickedRef.current,
    });
    handled.current = step.handled;
    if (step.notice) setNotice(step.notice);
    if (step.autoLandTo) {
      /* 延迟到登录后首帧绘制完成再静默落到主模式，避免与登录态/模型列表刷新撞帧卡顿 */
      if (landTimerRef.current) window.clearTimeout(landTimerRef.current);
      const target = step.autoLandTo;
      landTimerRef.current = window.setTimeout(() => {
        landTimerRef.current = null;
        if (userPickedRef.current) return;
        window.dispatchEvent(new CustomEvent('neox:switch-mode', { detail: { mode: target, quiet: true } }));
      }, 120);
    }
  }, [ambient, modes, settled, planProduct, activeSession]);

  useEffect(() => () => {
    if (landTimerRef.current) window.clearTimeout(landTimerRef.current);
  }, []);

  /* 重新开通或用户已切离该模式 → 自动收起提示 */
  useEffect(() => {
    if (notice && (modes[notice.from] !== false || ambient !== notice.from)) setNotice(null);
  }, [modes, notice, ambient]);

  if (!notice) return null;
  return (
    <div className="nx-modelock-banner" role="alert">
      <div className="nx-capgate nx-modelock-banner__card" data-status="locked">
        <span className="nx-capgate__text">{lockedModeText(notice.from, notice.to, isZh)}</span>
        {notice.to && (
          <button
            type="button"
            className="nx-capgate__btn"
            onClick={() => {
              const target = notice.to!;
              setNotice(null);
              window.dispatchEvent(new CustomEvent('neox:switch-mode', { detail: { mode: target } }));
            }}
          >
            {isZh ? `切到${modeDisplayName(notice.to, true)}模式` : `Switch to ${modeDisplayName(notice.to, false)}`}
          </button>
        )}
        <button type="button" className="nx-capgate__btn" onClick={openUpgrade}>{isZh ? '开通' : 'Upgrade'}</button>
        <button type="button" className="nx-modelock-banner__x" aria-label={isZh ? '关闭' : 'Close'} onClick={() => setNotice(null)}>×</button>
      </div>
    </div>
  );
};

export default ModeEntitlementGuardHost;
