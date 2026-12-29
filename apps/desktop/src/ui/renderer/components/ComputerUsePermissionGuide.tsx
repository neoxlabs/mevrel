/**
 * ComputerUsePermissionGuide — 按需 macOS 桌面操控权限引导弹窗
 *
 * 绝不在应用启动时强弹系统设置：
 *   · 仅当用户主动点击「控制电脑 (Skydive)」、设置页「权限引导」或首次运行 computer_* 工具缺权时出现；
 *   · 明确区分「日常聊天/写代码/浏览器操控不需要此权限」与「桌面操控需要辅助功能 + 屏幕录制」；
 *   · 专门识别 macOS 更新重签名后的「授权半失效 (degraded)」状态，给出 `-` 删除重勾指引；
 *   · 窗口回到前台 / 打开期间自动静默复检，授权完成后即时亮绿并一键继续。
 */
import React, { useCallback, useEffect, useState } from 'react';
import { useI18n } from '../hooks/useI18n';
import './computer-use-permission-guide.css';

export interface ComputerUseAccessStateView {
  trusted: boolean;
  screenRecording: boolean;
  usable: boolean;
  degraded: boolean;
  platform: string;
  appName: string;
  detail: string;
}

export interface ComputerUsePermissionGuidePayload {
  source: 'skydive' | 'tool' | 'settings';
  reason?: string;
  startListening?: boolean;
  state: ComputerUseAccessStateView;
}

const ShieldLockIcon = () => (
  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 2.8 4.5 5.8v5.7c0 4.9 3.2 9.1 7.5 10.5 4.3-1.4 7.5-5.6 7.5-10.5V5.8L12 2.8Z" />
    <rect x="9.5" y="10.8" width="5" height="4.2" rx="1.1" stroke="#3b82f6" strokeWidth="1.6" />
    <path d="M10.5 10.8V9.4a1.5 1.5 0 0 1 3 0v1.4" stroke="#3b82f6" strokeWidth="1.6" />
  </svg>
);

const AccessibilityCursorIcon = () => (
  <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="3" y="4" width="18" height="14" rx="2.5" />
    <path d="M11 10.5 17.5 15l-3.1.65-1.5 2.85L11 10.5Z" />
  </svg>
);

const ScreenCaptureIcon = () => (
  <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="3" y="4.5" width="18" height="12.5" rx="2.5" />
    <path d="M8.5 20h7M12 17v3" />
    <circle cx="12" cy="10.8" r="2.2" />
  </svg>
);

const CheckIcon = () => (
  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="m3.2 8.4 3.1 3.1 6.5-7" />
  </svg>
);

const RefreshIcon = () => (
  <svg width="14" height="14" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M16 10a6 6 0 1 1-1.8-4.3M16.2 3.5v3.7h-3.7" />
  </svg>
);

const CloseIcon = () => (
  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" aria-hidden="true">
    <path d="M4.2 4.2 11.8 11.8M11.8 4.2 4.2 11.8" />
  </svg>
);

export const ComputerUsePermissionGuide: React.FC = () => {
  const { language } = useI18n();
  const zh = language === 'zh';
  const [payload, setPayload] = useState<ComputerUsePermissionGuidePayload | null>(null);
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    const api = (window as any).neox;
    const offIpc = typeof api?.onComputerUsePermissionGuide === 'function'
      ? api.onComputerUsePermissionGuide((next: ComputerUsePermissionGuidePayload) => {
          if (next?.state) setPayload(next);
        })
      : undefined;
    const onCustom = (e: Event) => {
      const detail = (e as CustomEvent<ComputerUsePermissionGuidePayload>).detail;
      if (detail?.state) setPayload(detail);
    };
    window.addEventListener('neox:computer-use-permission-guide', onCustom);
    return () => {
      offIpc?.();
      window.removeEventListener('neox:computer-use-permission-guide', onCustom);
    };
  }, []);

  const recheck = useCallback(async () => {
    const api = (window as any).neox;
    if (typeof api?.computerUseCheckAccess !== 'function') return;
    setChecking(true);
    try {
      const nextState = await api.computerUseCheckAccess();
      if (nextState) {
        setPayload((prev) => (prev ? { ...prev, state: nextState } : prev));
      }
    } catch { /* ignore */ } finally {
      setChecking(false);
    }
  }, []);

  /* 打开期间：回切窗口立刻复检 + 每 2s 轻量轮询（关掉弹窗即停，零空闲开销） */
  useEffect(() => {
    if (!payload) return;
    const onFocus = () => { void recheck(); };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setPayload(null);
      }
    };
    window.addEventListener('focus', onFocus);
    window.addEventListener('keydown', onKey);
    const timer = window.setInterval(() => {
      if (!document.hidden) void recheck();
    }, 2000);
    return () => {
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('keydown', onKey);
      window.clearInterval(timer);
    };
  }, [payload !== null, recheck]);

  if (!payload) return null;

  const { state, source, startListening } = payload;
  const allReady = state.usable && state.screenRecording;
  const appName = state.appName || 'Mevrel';

  const openPane = async (pane: 'accessibility' | 'screen') => {
    const api = (window as any).neox;
    try {
      await api?.computerUseOpenPermissionPane?.(pane);
    } catch { /* ignore */ }
  };

  const continueSkydive = async () => {
    const api = (window as any).neox;
    setPayload(null);
    if (source === 'skydive') {
      try {
        await api?.skydiveToggle?.({ startListening: !!startListening, skipPermissionCheck: true });
      } catch { /* ignore */ }
    }
  };

  return (
    <div
      className="nx-cupg-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="nx-cupg-title"
      onMouseDown={(e) => { if (e.target === e.currentTarget) setPayload(null); }}
    >
      <div className="nx-cupg">
        <div className="nx-cupg__head">
          <span className="nx-cupg__hero-icon"><ShieldLockIcon /></span>
          <div className="nx-cupg__titles">
            <h2 id="nx-cupg-title" className="nx-cupg__title">
              {allReady
                ? (zh ? '权限已就绪' : 'Permissions Ready')
                : (zh ? '控制电脑权限' : 'Computer Control')}
            </h2>
            <p className="nx-cupg__sub">
              {zh
                ? '仅操控桌面应用时需要，日常使用无需开启'
                : 'Only needed to control desktop apps'}
            </p>
          </div>
          <button
            type="button"
            className="nx-cupg__close"
            aria-label={zh ? '关闭' : 'Close'}
            onClick={() => setPayload(null)}
          >
            <CloseIcon />
          </button>
        </div>

        <div className="nx-cupg__list">
          <div className="nx-cupg__item">
            <span className="nx-cupg__item-icon"><AccessibilityCursorIcon /></span>
            <div className="nx-cupg__item-body">
              <span className="nx-cupg__item-name">{zh ? '辅助功能' : 'Accessibility'}</span>
              <p className={`nx-cupg__item-desc${state.degraded ? ' is-warn' : ''}`}>
                {state.degraded
                  ? (zh ? `更新后失效 · 先点「-」删除「${appName}」再重勾` : `Stale after update · Remove "${appName}" with "-" then re-add`)
                  : (zh ? `操作其他应用 · 勾选「${appName}」` : `Drive desktop apps · Enable "${appName}"`)}
              </p>
            </div>
            {state.usable ? (
              <span className="nx-cupg__done"><CheckIcon />{zh ? '已开启' : 'On'}</span>
            ) : (
              <button type="button" className="nx-cupg__action" onClick={() => { void openPane('accessibility'); }}>
                {state.degraded ? (zh ? '去修复' : 'Fix') : (zh ? '去开启' : 'Enable')}
              </button>
            )}
          </div>

          <div className="nx-cupg__item">
            <span className="nx-cupg__item-icon"><ScreenCaptureIcon /></span>
            <div className="nx-cupg__item-body">
              <span className="nx-cupg__item-name">{zh ? '屏幕录制' : 'Screen Recording'}</span>
              <p className="nx-cupg__item-desc">
                {zh ? `识别屏幕画面 · 勾选「${appName}」` : `See screen content · Enable "${appName}"`}
              </p>
            </div>
            {state.screenRecording ? (
              <span className="nx-cupg__done"><CheckIcon />{zh ? '已开启' : 'On'}</span>
            ) : (
              <button type="button" className="nx-cupg__action" onClick={() => { void openPane('screen'); }}>
                {zh ? '去开启' : 'Enable'}
              </button>
            )}
          </div>
        </div>

        <div className="nx-cupg__foot">
          <button
            type="button"
            className="nx-cupg__icon-btn"
            disabled={checking}
            title={zh ? '重新检测' : 'Re-check'}
            aria-label={zh ? '重新检测' : 'Re-check'}
            onClick={() => { void recheck(); }}
          >
            <RefreshIcon />
          </button>
          <div className="nx-cupg__foot-right">
            {!allReady && source === 'skydive' && (
              <button
                type="button"
                className="nx-cupg__btn nx-cupg__btn--ghost"
                onClick={() => { void continueSkydive(); }}
              >
                {zh ? '先继续' : 'Continue'}
              </button>
            )}
            {allReady && source === 'skydive' ? (
              <button
                type="button"
                className="nx-cupg__btn nx-cupg__btn--primary"
                onClick={() => { void continueSkydive(); }}
              >
                {zh ? '开始控制' : 'Start'}
              </button>
            ) : (
              <button
                type="button"
                className="nx-cupg__btn nx-cupg__btn--primary"
                onClick={() => setPayload(null)}
              >
                {allReady ? (zh ? '完成' : 'Done') : (zh ? '稍后' : 'Later')}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default ComputerUsePermissionGuide;
