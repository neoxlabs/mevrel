/**
 * 首次引导 v3 —— 极简大厂风格（聚焦版心、手绘线稿矢量、单层玻璃质感、零卡通 3D 泥塑）。
 *
 * 两步聚焦视窗：
 *   1 登录 —— 居中 Mevrel 品牌标 + 一句话 + 主操作（登录 / 注册，浏览器 PKCE）+ 次操作（自有 API Key）。
 *   2 工作台 —— 极简三栏模式选择卡（无嵌套套盒、手绘 24×24 线稿图标、精炼文案与能力微标签）+ 低权重迁移条 + 居中开始行动。
 */
import React, { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { useI18n, setGlobalLanguage } from '../../hooks/useI18n';
import { UiSlot } from '../../modules/shell/uiSlots';
import { PPTX_AVAILABLE } from '../../modules/surface/pptxAvailability';
import { getEditionHook, useEditionMembership, useModeEntitlements } from '../../modules/shell/editionHooks';
import { listModeModules } from '../../modules/shell/modeRegistry';
import { EDITION_AGENT_MODES } from '@mevrel/platform/runtime/agentMode.js';
import { BrandMarkImg } from '../../modules/agent-timeline/BrandMarkImg';
import './onboarding-v3.css';

const OnboardingPage = React.lazy(() => import('./OnboardingPage'));

type Step = 'login' | 'modes';
type Mode = string;

/**
 * 登录后首次引导按版本区分 (V-6): 套餐的产品线 (membership.plan.product) → 引导聚焦的模式。
 *   neox-code → 编码 · neox-office → 办公 · neox / One / 没有 → null (列全部开通的模式)
 */
export function onboardingFocus(product: string | null | undefined): Mode | null {
  const p = (product ?? '').trim().toLowerCase();
  if (p === 'neox-code') return 'code';
  if (p === 'neox-office') return 'work';
  return null;
}

/** 本次进程里用户在引导上选定的用途 —— 组件被卸载重挂也不丢 (模块级, 不是 state) */
let pickedModeThisRun: Mode | null = null;

interface MigrateScan {
  skills: Array<{ path: string; alreadyImported: boolean }>;
  mcp: Array<{ id: string; alreadyImported: boolean }>;
}

const Arrow = () => (
  <svg className="obv3-arrow" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M3.25 8h9.5M9.25 4.5 12.75 8l-3.5 3.5" />
  </svg>
);

const Check = ({ size = 11 }: { size?: number }) => (
  <svg viewBox="0 0 16 16" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M3.5 8.4l2.9 2.9 6.1-6.5" />
  </svg>
);

const KeyIcon = () => (
  <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <circle cx="8.5" cy="15.5" r="4.25" />
    <path d="M11.6 12.4 19.5 4.5" />
    <path d="M16.5 7.5 19.2 10.2" />
    <path d="M14.2 9.8 16.4 12" />
  </svg>
);

const ImportIcon = () => (
  <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 4.5v10.25" />
    <path d="M8.5 11.25 12 14.75l3.5-3.5" />
    <path d="M5 16.5v1.75A1.75 1.75 0 0 0 6.75 20h10.5A1.75 1.75 0 0 0 19 18.25V16.5" />
  </svg>
);

const SettingsGearIcon = () => (
  <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <circle cx="12" cy="12" r="3" />
    <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" />
  </svg>
);

/**
 * 模式精绘线稿图标（24×24 光学网格、无背景底框、主墨色线条 + 克制局部强调）
 */
const ModeIcon: React.FC<{ id: string }> = ({ id }) => {
  if (id === 'work') {
    return (
      <svg className="obv3-mode__icon" viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M6.25 3.75h7.6l4.4 4.4v10.6a1.5 1.5 0 0 1-1.5 1.5H6.25a1.5 1.5 0 0 1-1.5-1.5V5.25a1.5 1.5 0 0 1 1.5-1.5Z" />
        <path d="M13.75 3.9v4.1a.5.5 0 0 0 .5.5h4.1" />
        <path d="M8.25 12.25h7.5" />
        <path d="M8.25 15.75h5" />
        <path className="obv3-icon-accent" d="M8.25 8.75h2.75" />
      </svg>
    );
  }
  if (id === 'code') {
    return (
      <svg className="obv3-mode__icon" viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="3.25" y="4.5" width="17.5" height="15" rx="3" />
        <path d="M7.75 10.25 10.25 12.5 7.75 14.75" />
        <path className="obv3-icon-accent" d="M12.5 14.75h3.75" />
      </svg>
    );
  }
  if (id === 'pilot') {
    return (
      <svg className="obv3-mode__icon" viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <circle cx="12" cy="12" r="2.6" />
        <circle cx="18.25" cy="6.25" r="1.75" className="obv3-icon-accent" />
        <circle cx="5.75" cy="7.25" r="1.75" />
        <circle cx="17.25" cy="18.25" r="1.75" />
        <circle cx="6.25" cy="17.5" r="1.75" />
        <path d="M14 10.2 16.9 7.5" />
        <path d="M9.9 10.4 7.2 8.3" />
        <path d="M13.8 14 16 16.8" />
        <path d="M10.1 13.8 7.5 16.2" />
      </svg>
    );
  }
  return (
    <svg className="obv3-mode__icon" viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="4" y="4" width="6.75" height="6.75" rx="1.75" />
      <rect x="13.25" y="4" width="6.75" height="6.75" rx="1.75" className="obv3-icon-accent" />
      <rect x="4" y="13.25" width="6.75" height="6.75" rx="1.75" />
      <rect x="13.25" y="13.25" width="6.75" height="6.75" rx="1.75" />
    </svg>
  );
};

export const OnboardingV3: React.FC<{ onComplete: () => void; onOpenSettings?: () => void }> = ({ onComplete, onOpenSettings }) => {
  const { language } = useI18n();
  const zh = language === 'zh';
  const api = (window as any).neox;

  const hasAccount = getEditionHook('hasAccount') as unknown as boolean;
  const [authed, setAuthed] = useState<boolean>(() => {
    try { return !!(getEditionHook('isAuthenticated') as unknown as () => boolean)?.(); } catch { return false; }
  });
  const steps: Step[] = useMemo(
    () => (hasAccount && !authed ? ['login', 'modes'] : ['modes']) as Step[],
    // 登录成功后不把 login 从列表里抽走 —— 进度条上保留已完成状态
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [hasAccount],
  );
  const [step, setStep] = useState<Step>(steps[0]);
  const idx = steps.indexOf(step);
  const go = (d: 1 | -1) => {
    const n = steps[idx + d];
    if (n) setStep(n);
  };

  /* ── 开通的模式 ── */
  const [pilotOk, setPilotOk] = useState(false);
  useEffect(() => {
    void api?.pilotAvailable?.().then((v: unknown) => setPilotOk(v === true)).catch(() => {});
  }, [api, authed]);
  const entitled = useModeEntitlements();
  const membership = useEditionMembership();
  const ensureDefault = useCallback(async (ids: string[], preferred?: string | null) => {
    const cur = (window as { __neoxDefaultAgentMode?: string }).__neoxDefaultAgentMode;
    if (preferred && ids.includes(preferred)) {
      if (cur === preferred) return;
    } else if (!ids.length || (cur && ids.includes(cur))) return;
    const m = preferred && ids.includes(preferred) ? preferred : ids[0];
    pickedModeThisRun = m;
    try { (window as { __neoxDefaultAgentMode?: string }).__neoxDefaultAgentMode = m; } catch { /* ignore */ }
    await api?.agentModeSetDefault?.(m).catch(() => {});
  }, [api]);

  const [pickedMode, setPickedMode] = useState<Mode | null>(null);
  const finishingRef = React.useRef(false);

  /* ── 模型 & 迁移探测 ── */
  const [connecting, setConnecting] = useState(!hasAccount);
  const [scan, setScan] = useState<MigrateScan | null>(null);
  const [importState, setImportState] = useState<'idle' | 'busy' | { n: number; failed: number }>('idle');
  useEffect(() => {
    if (typeof api?.migrateScan !== 'function') return;
    void api.migrateScan().then((r: MigrateScan | null) => setScan(r)).catch(() => {});
  }, [api]);
  const fresh = useMemo(() => ({
    skills: scan?.skills.filter((x) => !x.alreadyImported) ?? [],
    mcp: scan?.mcp.filter((x) => !x.alreadyImported) ?? [],
  }), [scan]);
  const freshCount = fresh.skills.length + fresh.mcp.length;
  const runImport = async () => {
    if (typeof api?.migrateApply !== 'function') return;
    setImportState('busy');
    try {
      const r = await api.migrateApply({
        skillPaths: fresh.skills.map((x) => x.path),
        mcpIds: fresh.mcp.map((x) => x.id),
        withEnv: false,
        sessions: [],
      });
      setImportState({ n: r?.imported ?? 0, failed: r?.failed ?? 0 });
    } catch {
      setImportState({ n: 0, failed: 1 });
    }
  };
  const finishInfo = React.useRef<{ ids: string[]; focus: string | null }>({ ids: [], focus: null });
  const finish = useCallback(async () => {
    if (finishingRef.current) return;
    finishingRef.current = true;
    try {
      await ensureDefault(finishInfo.current.ids, finishInfo.current.focus);
      onComplete();
    } finally {
      finishingRef.current = false;
    }
  }, [ensureDefault, onComplete]);

  /* 回车 = 主按钮 (登录那步不接管，避免误触弹出浏览器) */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || e.isComposing || connecting) return;
      const el = e.target as HTMLElement | null;
      const tag = el?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'BUTTON' || tag === 'A' || el?.isContentEditable) return;
      if (document.querySelector('[aria-modal="true"], .model-connect-overlay')) return;
      if (Array.from(document.querySelectorAll('.settings-page')).some((n) => n.getClientRects().length > 0)) return;
      if (step === 'modes') void finish();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [connecting, step, finish]);

  const stepName: Record<Step, string> = { login: zh ? '登录' : 'Sign in', modes: zh ? '工作台' : 'Workspace' };

  const modes: Array<{ id: Mode; title: string; tag: string; l1: string; l2: string; meta: string }> = [
    {
      id: 'work',
      title: zh ? '办公' : 'Work',
      tag: zh ? 'Work' : '',
      l1: PPTX_AVAILABLE ? (zh ? '报告、表格与演示稿' : 'Reports, sheets & decks') : (zh ? '报告、表格与文档' : 'Reports, sheets & docs'),
      l2: zh ? '深度调研、整理与配图' : 'Research, synthesis & visuals',
      meta: PPTX_AVAILABLE ? 'Docs · Sheets · Slides' : 'Docs · Sheets · Research',
    },
    {
      id: 'code',
      title: zh ? '编码' : 'Code',
      tag: zh ? 'Code' : '',
      l1: zh ? '仓库理解、开发与重构' : 'Full-repo edits & refactoring',
      l2: zh ? '调试排错、测试与审查' : 'Debugging, tests & review',
      meta: 'Repo · Terminal · MCP',
    },
    ...(pilotOk ? [{
      id: 'pilot',
      title: 'Pilot',
      tag: zh ? 'Autonomous' : '',
      l1: zh ? '多 Agent 协同与派活' : 'Multi-agent delegation',
      l2: zh ? '定时巡检与自主交付' : 'Scheduled runs & handoffs',
      meta: 'Agents · Groups · Cron',
    }] : []),
    ...listModeModules().filter((m) => m.onboarding).map((m) => {
      const [l1, l2] = m.onboarding!.lines(zh);
      return { id: m.id, title: m.label(zh), tag: '', l1, l2, meta: m.id };
    }),
  ].filter((m) => entitled[m.id] !== false
    && !((m.id === 'work' || m.id === 'pilot' || m.id === 'code') && !EDITION_AGENT_MODES.includes(m.id)));

  const focus = onboardingFocus(membership?.plan?.product);
  const focusMode = focus && modes.some((m) => m.id === focus) ? focus : null;
  if (focusMode) modes.sort((a, b) => (a.id === focusMode ? -1 : b.id === focusMode ? 1 : 0));
  const intro = focusMode ? listModeModules().find((m) => m.id === focusMode && m.productIntro)?.productIntro ?? null : null;
  const lineTitle = focusMode === 'code' ? (zh ? 'Mevrel Code 已就绪' : 'Mevrel Code is ready')
    : focusMode === 'work' ? (zh ? 'Mevrel Office 已就绪' : 'Mevrel Office is ready') : null;
  const activePickedMode = pickedMode && modes.some((m) => m.id === pickedMode)
    ? pickedMode
    : (focusMode ?? modes[0]?.id ?? null);
  finishInfo.current = { ids: modes.map((m) => m.id), focus: activePickedMode };

  const openLegal = (e: React.MouseEvent<HTMLAnchorElement>, url: string) => {
    if (typeof api?.openExternal === 'function') {
      e.preventDefault();
      void api.openExternal(url).catch(() => {});
    }
  };

  const migrateParts = [
    fresh.skills.length > 0 ? (zh ? `${fresh.skills.length} 项技能` : `${fresh.skills.length} skill${fresh.skills.length === 1 ? '' : 's'}`) : '',
    fresh.mcp.length > 0 ? (zh ? `${fresh.mcp.length} 个 MCP` : `${fresh.mcp.length} MCP`) : '',
  ].filter(Boolean);

  const importDone = typeof importState === 'object' && importState.failed === 0;

  return (
    <div className="obv3" data-step={step}>
      <header className="obv3-top">
        {steps.length > 1 ? (
          <ol className="obv3-steps" aria-label={zh ? '引导步骤' : 'Onboarding steps'}>
            {steps.map((s, i) => {
              const isOn = i === idx;
              const isDone = i < idx || (s === 'login' && authed && !isOn);
              return (
                <li key={s} className={isOn ? 'is-on' : isDone ? 'is-done' : ''}>
                  <i className="obv3-steps__bar" aria-hidden="true" />
                  <span>{stepName[s]}</span>
                </li>
              );
            })}
          </ol>
        ) : <span />}
        <div className="obv3-lang" role="group" aria-label={zh ? '语言' : 'Language'}>
          <button type="button" className={zh ? 'is-on' : ''} aria-pressed={zh} onClick={() => setGlobalLanguage('zh')}>中</button>
          <span className="obv3-lang__sep">/</span>
          <button type="button" className={!zh ? 'is-on' : ''} aria-pressed={!zh} onClick={() => setGlobalLanguage('en')}>EN</button>
          {/* 未登录也必须可打开设置（网络代理 / 模型配置，见 settingsReachableWhenLoggedOut.test） */}
          <button
            type="button"
            className="obv3-settings"
            title={zh ? '设置' : 'Settings'}
            aria-label={zh ? '设置' : 'Settings'}
            onClick={() => {
              if (onOpenSettings) { onOpenSettings(); return; }
              try { window.dispatchEvent(new CustomEvent('neox:open-settings')); } catch { /* ignore */ }
            }}
          >
            <SettingsGearIcon />
          </button>
        </div>
      </header>

      {step === 'login' && (
        <main className="obv3-page obv3-login-page">
          <section className="obv3-hero">
            <div className="obv3-hero__brand">
              <BrandMarkImg className="obv3-hero__mark-img" size={44} />
            </div>
            <h1>Mevrel</h1>
            <p>{zh ? '你说一句，它做完。' : 'Say it. It gets done.'}</p>
            <UiSlot name="onboarding.login" props={{ onSuccess: () => { setAuthed(true); go(1); } }} />
            <div className="obv3-divider" aria-hidden="true"><span>{zh ? '或' : 'or'}</span></div>
            <button type="button" className="obv3-btn obv3-btn--outline obv3-byok-btn" onClick={() => setConnecting(true)}>
              <KeyIcon />
              <span>{zh ? '使用自有 API Key' : 'Continue with your own API key'}</span>
            </button>
          </section>
          <footer className="obv3-terms">
            {zh ? '继续即表示同意 ' : 'By continuing you agree to our '}
            <a href="https://mevrel.com/terms" target="_blank" rel="noopener noreferrer" onClick={(e) => openLegal(e, 'https://mevrel.com/terms')}>{zh ? '服务条款' : 'Terms'}</a>
            {zh ? ' 与 ' : ' and '}
            <a href="https://mevrel.com/privacy" target="_blank" rel="noopener noreferrer" onClick={(e) => openLegal(e, 'https://mevrel.com/privacy')}>{zh ? '隐私政策' : 'Privacy Policy'}</a>
          </footer>
        </main>
      )}

      {step === 'modes' && (
        <main className="obv3-page obv3-modes-page">
          <div className="obv3-stage">
            <div className="obv3-head">
              <div className="obv3-head__brand" aria-hidden="true">
                <BrandMarkImg className="obv3-head__mark-img" size={26} />
              </div>
              <h1>
                {intro
                  ? intro.title(zh)
                  : lineTitle ?? (modes.length > 1
                    ? (zh ? '选择默认工作台' : 'Choose your workspace')
                    : (zh ? '准备就绪' : 'You’re all set'))}
              </h1>
              <p>
                {intro
                  ? intro.sub(zh)
                  : (modes.length > 1
                    ? (zh ? '随时可在左上角切换模式' : 'Switch modes anytime from the sidebar')
                    : (zh ? '一切已配置妥当，随时可以开始' : 'Everything is ready — jump right in'))}
              </p>
            </div>

            {intro ? (
              <div className="obv3-intro" aria-label={zh ? '能做什么' : 'What it does'}>
                {intro.items(zh).map((it, i) => (
                  <div key={it.title} className="obv3-card obv3-intro__card" style={{ ['--i' as string]: i }}>
                    <span className="obv3-intro__text"><b>{it.title}</b><span>{it.sub}</span></span>
                  </div>
                ))}
              </div>
            ) : null}

            <div className={`obv3-modes obv3-modes--${Math.min(Math.max(modes.length, 1), 4)}`} hidden={!!intro} aria-label={zh ? '开通的模式' : 'Your modes'}>
              {modes.map((m, i) => {
                const selected = modes.length > 1 && activePickedMode === m.id;
                const inner = (
                  <>
                    <div className="obv3-mode__top">
                      <ModeIcon id={m.id} />
                      {modes.length > 1 && (
                        <span className={`obv3-radio${selected ? ' is-on' : ''}`} aria-hidden="true">
                          {selected && <Check size={10} />}
                        </span>
                      )}
                    </div>
                    <div className="obv3-mode__body">
                      <div className="obv3-mode__title">
                        <b>{m.title}</b>
                        {m.tag && <span className="obv3-mode__tag">{m.tag}</span>}
                      </div>
                      <p className="obv3-mode__desc">{m.l1}</p>
                      <p className="obv3-mode__desc">{m.l2}</p>
                    </div>
                    <div className="obv3-mode__meta">{m.meta}</div>
                  </>
                );
                return modes.length > 1 ? (
                  <button
                    key={m.id}
                    type="button"
                    className={`obv3-card obv3-mode${selected ? ' is-on' : ''}`}
                    aria-pressed={selected}
                    style={{ ['--i' as string]: i }}
                    onClick={() => setPickedMode(m.id)}
                  >
                    {inner}
                  </button>
                ) : (
                  <div key={m.id} className="obv3-card obv3-mode" style={{ ['--i' as string]: i }}>
                    {inner}
                  </div>
                );
              })}
            </div>

            {freshCount > 0 && (
              <div className={`obv3-migrate${importDone ? ' is-done' : ''}`}>
                <span className="obv3-migrate__icon" aria-hidden="true">
                  {importDone ? <Check size={14} /> : <ImportIcon />}
                </span>
                <div className="obv3-migrate__text">
                  <b>{zh ? '检测到 Claude Code / Codex' : 'Claude Code / Codex detected'}</b>
                  <span>
                    {importState === 'idle' || importState === 'busy'
                      ? (zh ? `可导入 ${migrateParts.join('、')}` : `Import ${migrateParts.join(' & ')}`)
                      : (zh
                        ? `已导入 ${importState.n} 项${importState.failed ? `（${importState.failed} 项失败）` : ''}`
                        : `Imported ${importState.n}${importState.failed ? ` (${importState.failed} failed)` : ''}`)}
                  </span>
                </div>
                {(importState === 'idle' || importState === 'busy' || importState.failed > 0) && (
                  <button type="button" className="obv3-btn obv3-btn--subtle" disabled={importState === 'busy'} onClick={() => void runImport()}>
                    {importState === 'busy'
                      ? (zh ? '导入中…' : 'Importing…')
                      : (typeof importState === 'object' && importState.failed > 0)
                        ? (zh ? '重试' : 'Retry')
                        : (zh ? '一键导入' : 'Import')}
                  </button>
                )}
              </div>
            )}

            <div className="obv3-actions">
              <button type="button" className="obv3-btn obv3-btn--primary" onClick={() => void finish()}>
                <span>{zh ? '开始使用' : 'Get started'}</span>
                <Arrow />
              </button>
              <span className="obv3-shortcut" aria-hidden="true">
                {zh ? '按 ' : 'Press '}<kbd>↵</kbd>{zh ? ' 开始' : ' to continue'}
              </span>
            </div>
          </div>
        </main>
      )}

      {connecting && (
        <div className="model-connect-overlay">
          <Suspense fallback={<div className="neox-page-loading" role="status" aria-busy="true"><div className="sk-dots"><i /><i /><i /></div></div>}>
            <OnboardingPage connectOnly="byok" onComplete={onComplete} onCancel={hasAccount ? () => setConnecting(false) : undefined} />
          </Suspense>
        </div>
      )}
    </div>
  );
};

export default OnboardingV3;
