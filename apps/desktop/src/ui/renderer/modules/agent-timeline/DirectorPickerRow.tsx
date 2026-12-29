/**
 * 模型选择器顶上一行 Director (I-01 / I-02)
 *
 *   一行: 「Director」+ 本机能派的编码 Agent 的官方 logo (叠着) + 一个开关 —— 唯一入口, 别的都在对话里说。
 *   悬停: 旁边弹一块面板, 每家一行 —— logo · 名字 · 状态 (档位 / 额度环 / 没装 / 没登录), 用不了的写一句原因。
 *   只在 Code 模式出现。数据只读本机 (director:overview), 60 秒内复用。
 */

import React from 'react';
import { createPortal } from 'react-dom';
import { hubLogo, HUB_NAME } from '../agentHub/hubLogos';
import { brandMarkRingUrl } from '../../utils/brandAssets';
import { useI18n } from '../../hooks/useI18n';
import { useAgentModeVariant } from '../../hooks/useAgentModeVariant';
import './director-picker.css';

type Overview = Array<{
  vendor: string;
  install: { installed: boolean; version?: string | null };
  accounts: Array<{
    account: { id: string; isDefault: boolean };
    login: { loggedIn: 'yes' | 'no' | 'unknown'; authKind: string; plan?: string };
    rateLimits: { primary: { usedPercent: number } | null; secondary: { usedPercent: number } | null } | null;
    plan: { label: string } | null;
    advice: { role: string; quota: string; reason?: string } | null;
  }>;
}>;
type Api = {
  directorOverview?: () => Promise<Overview>;
  directorSettings?: (patch?: { enabled?: boolean }) => Promise<{ enabled: boolean }>;
};
const api = (): Api => ((window as unknown as { neox?: Api }).neox ?? {});

const VENDOR_HUB: Record<string, string> = { codex: 'codex', claude: 'claude_code', antigravity: 'antigravity', kimi: 'kimi_code', opencode: 'opencode', pi: 'pi' };
/* 面板里只列这几家 (Director 调度的主力); 其余装了才出现 */
const CORE = ['codex', 'claude', 'antigravity'];

let cache: { at: number; data: Overview } | null = null;
async function loadOverview(): Promise<Overview | null> {
  if (cache && Date.now() - cache.at < 60_000) return cache.data;
  const fn = api().directorOverview;
  if (!fn) return null;
  try { const data = await fn(); cache = { at: Date.now(), data }; return data; } catch { return null; }
}

type Row = { vendor: string; name: string; logo?: string; state: 'ready' | 'nologin' | 'missing' | 'limited'; detail: string; pct: number | null };

export function rowsOf(ov: Overview, zh: boolean): Row[] {
  return ov
    /* 只列 Agent Hub 里接好的几家 (cline / droid 没进 Hub, 派不了) */
    .filter((v) => VENDOR_HUB[v.vendor] && (CORE.includes(v.vendor) || v.install.installed))
    .map((v) => {
      const hub = VENDOR_HUB[v.vendor] ?? v.vendor;
      const acc = v.accounts.find((a) => a.account.isDefault) ?? v.accounts[0];
      const name = (HUB_NAME as Record<string, string>)[hub] ?? v.vendor;
      const pct = acc?.rateLimits?.primary?.usedPercent ?? null;
      if (!v.install.installed) return { vendor: v.vendor, name, logo: hubLogo(hub), state: 'missing' as const, detail: zh ? '未安装' : 'Not installed', pct: null };
      if (!acc || acc.login.loggedIn === 'no') return { vendor: v.vendor, name, logo: hubLogo(hub), state: 'nologin' as const, detail: zh ? '未登录' : 'Signed out', pct: null };
      const limited = acc.advice?.quota === 'switch' || acc.advice?.role === 'unavailable';
      const plan = acc.plan?.label ?? acc.login.plan ?? (acc.login.authKind === 'apiKey' ? 'API Key' : '');
      return { vendor: v.vendor, name, logo: hubLogo(hub), state: limited ? 'limited' as const : 'ready' as const, detail: limited ? (acc.advice?.reason ?? (zh ? '额度不足' : 'Quota reached')) : plan, pct };
    });
}

/** 打开 Agent Hub 并切到「调度」页 (Hub 第一次挂载时还没听事件, 晚一拍再发一次) */
export function openDirectorConfig(): void {
  window.dispatchEvent(new CustomEvent('neox:open-surface', { detail: { kind: 'hub', title: 'Agent Hub', source: { type: 'inline', content: '', mime: 'text/plain' }, byUser: true } }));
  const go = () => window.dispatchEvent(new CustomEvent('neox:hub-open-tab', { detail: 'director' }));
  go();
  window.setTimeout(go, 350);
}

const MiniRing: React.FC<{ pct: number }> = ({ pct }) => {
  const r = 6; const p = Math.max(0, Math.min(100, pct));
  return (
    <svg className={`nx-dp-ring${p >= 95 ? ' is-hot' : p >= 80 ? ' is-warn' : ''}`} viewBox="0 0 16 16" width="16" height="16" aria-hidden>
      <circle cx="8" cy="8" r={r} className="bg" />
      {/* pathLength=100: 偏移量 = 没用的百分比, 进场只动 stroke-dashoffset (同用量页的环) */}
      {p > 0 && <circle cx="8" cy="8" r={r} className="fg" pathLength={100} strokeDasharray="100 100" style={{ strokeDashoffset: 100 - p }} transform="rotate(-90 8 8)" />}
    </svg>
  );
};

export const DirectorPickerRow: React.FC = () => {
  const { isZh: zh } = useI18n();
  const { mode } = useAgentModeVariant();
  const [rows, setRows] = React.useState<Row[] | null>(null);
  const [enabled, setEnabled] = React.useState<boolean | null>(null);
  const [hover, setHover] = React.useState<DOMRect | null>(null);
  const rowRef = React.useRef<HTMLDivElement>(null);
  const hideTimer = React.useRef<number | null>(null);
  const panelRef = React.useRef<HTMLDivElement>(null);
  /* 悬停面板默认开在行右边; 右边放不下 (模型选择器贴着窗口右缘时) 就翻到左边, 底边也夹回窗口内 */
  const [pos, setPos] = React.useState<{ top: number; left: number; flip: boolean } | null>(null);
  React.useLayoutEffect(() => {
    if (!hover) { setPos(null); return; }
    const w = panelRef.current?.offsetWidth ?? 260;
    const h = panelRef.current?.offsetHeight ?? 200;
    const flip = hover.right + 8 + w > window.innerWidth - 8;
    setPos({
      left: flip ? Math.max(8, hover.left - 8 - w) : hover.right + 8,
      top: Math.max(8, Math.min(hover.top - 6, window.innerHeight - 8 - h)),
      flip,
    });
  }, [hover, rows]);

  React.useEffect(() => {
    let live = true;
    void loadOverview().then((ov) => { if (live && ov) setRows(rowsOf(ov, zh)); });
    void api().directorSettings?.().then((s) => { if (live) setEnabled(!!s?.enabled); }).catch(() => {});
    return () => { live = false; };
  }, [zh]);

  if (!api().directorSettings || mode !== 'code') return null;
  const ready = (rows ?? []).filter((r) => r.state === 'ready' || r.state === 'limited');

  const toggle = async () => {
    const next = !enabled;
    setEnabled(next);
    try { const s = await api().directorSettings!({ enabled: next }); setEnabled(!!s.enabled); } catch { setEnabled(!next); }
  };
  const show = () => { if (hideTimer.current) window.clearTimeout(hideTimer.current); if (rowRef.current) setHover(rowRef.current.getBoundingClientRect()); };
  const hide = () => { hideTimer.current = window.setTimeout(() => setHover(null), 140); };

  return (
    <>
      <div ref={rowRef} className={`nx-dp${enabled ? ' is-on' : ''}`} onMouseEnter={show} onMouseLeave={hide}>
        <span className="nx-dp-name">Director</span>
        <span className="nx-dp-logos" aria-hidden>
          <img className="is-neox" src={brandMarkRingUrl()} alt="" draggable={false} style={{ zIndex: 5 }} />
          {ready.slice(0, 4).map((r, i) => r.logo ? <img key={r.vendor} src={r.logo} alt="" draggable={false} data-hub-logo={VENDOR_HUB[r.vendor]} style={{ zIndex: 4 - i }} /> : null)}
        </span>
        <span className="nx-dp-sp" />
        <button
          type="button" role="switch" aria-checked={!!enabled} aria-label="Director"
          className={`atl-model__switch${enabled ? ' is-on' : ''}`}
          /* 没人能派时不让打开, 但开着的永远能关 (全退登后原来关不掉) */
          disabled={enabled === null || (ready.length === 0 && !enabled)}
          title={ready.length === 0 ? (zh ? '无可用编码 Agent' : 'No coding agent available') : undefined}
          onClick={() => void toggle()}
        >
          <span className="atl-model__switch-knob" aria-hidden />
        </button>
      </div>
      <div className="atl-model__section-divider" aria-hidden />
      {hover && rows && createPortal(
        <div
          ref={panelRef}
          className={`nx-dp-panel${pos?.flip ? ' is-flip' : ''}`} role="tooltip"
          /* 量出尺寸之前先藏着 (visibility), 免得在错的位置闪一下 */
          style={pos ? { top: pos.top, left: pos.left } : { top: hover.top, left: hover.right + 8, visibility: 'hidden' }}
          onMouseEnter={show} onMouseLeave={hide}
        >
          {rows.map((r, i) => (
            <div key={r.vendor} className={`nx-dp-row is-${r.state}`} style={{ animationDelay: `${i * 30}ms` }}>
              {r.logo ? <img src={r.logo} alt="" draggable={false} data-hub-logo={VENDOR_HUB[r.vendor]} /> : <i />}
              <b>{r.name}</b>
              <span className="nx-dp-detail">{r.detail}</span>
              {r.pct != null && <MiniRing pct={r.pct} />}
            </div>
          ))}
          {/* 11-29 清单 9.7: 分工 / 规则在 Agent Hub「调度」页 */}
          <button type="button" className="nx-dp-more" onClick={() => { setHover(null); openDirectorConfig(); }}>
            <span>{zh ? '调度设置' : 'Director settings'}</span>
            <svg viewBox="0 0 12 12" width="10" height="10" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden><path d="M4.5 3 7.5 6l-3 3" /></svg>
          </button>
        </div>,
        document.body,
      )}
    </>
  );
};

export default DirectorPickerRow;
