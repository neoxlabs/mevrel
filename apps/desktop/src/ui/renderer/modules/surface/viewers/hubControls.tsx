/**
 * Agent Hub 的小控件 (列表 / 详情页 / 配置页共用): 分段 · 下拉 · 开关 · 输入框 · 右键菜单 · 打开控制台
 */
import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
/* 菜单 / 标签样式在这份里; 控制台标签可能比 Agent Hub 先打开 (重启后恢复), 这里自己带上 */
import './hub-theme.css';
import './agent-hub.css';
import './hub-kit.css';
import { NeoxIllus } from '../../../media/illus';
import { hubLogo } from '../../agentHub/hubLogos';
import { brandMarkRingUrl } from '../../../utils/brandAssets';

/** 这几家的官方 logo 自带方形底块: 方片里直接铺满; 别家是图形, 居中放在方片上 —— 一列里轻重一样 (11-28 设计稿) */
const SELF_TILED = new Set(['claude_code', 'codex', 'zcode', 'opencode']);
/** logo 方片: 28 (列表) / 22 (面包屑) / 34 (大); 永远同一块底, 不让有的重有的轻。id = 'neox' 是 Neox 自己的标 */
export const HubLogoTile: React.FC<{ id: string; size?: 22 | 28 | 34; className?: string }> = ({ id, size = 28, className }) => {
  const src = id === 'neox' ? brandMarkRingUrl() : hubLogo(id);
  const full = SELF_TILED.has(id);
  return (
    <span className={`nx-hb-tile${full ? ' is-full' : ''} is-${size}${className ? ` ${className}` : ''}`} aria-hidden>
      {src ? <img src={src} alt="" draggable={false} data-hub-logo={id} /> : null}
    </span>
  );
};

/** B-07 空状态: 一张小插画 + 一句话 (不只写一行字了事) */
export const HubEmpty: React.FC<{ art: 'none' | 'nomatch' | 'clean' | 'files' | 'signin'; text: string; compact?: boolean }> = ({ art, text, compact }) => {
  const src = { none: NeoxIllus.agent, nomatch: NeoxIllus.nomatch, clean: NeoxIllus.clean, files: NeoxIllus.files, signin: NeoxIllus.accSignin }[art];
  return (
    <div className={`nx-hub-emp${compact ? ' is-compact' : ''}`}>
      {src && <img src={src} alt="" draggable={false} />}
      <span>{text}</span>
    </div>
  );
};

export const Seg: React.FC<{ value: string; options: Array<[string, string]>; onChange: (v: string) => void }> = ({ value, options, onChange }) => (
  <span className="nx-hub-seg" role="radiogroup">
    {options.map(([v, label]) => (
      <button key={v} type="button" role="radio" aria-checked={value === v} className={value === v ? 'is-on' : ''} onClick={() => onChange(v)}>{label}</button>
    ))}
  </span>
);

export const TextField: React.FC<{ value?: string; placeholder?: string; onCommit: (v: string) => void; mono?: boolean; secret?: boolean; autoFocus?: boolean; inputMode?: 'numeric' | 'text' }> = ({ value, placeholder, onCommit, mono, secret, autoFocus, inputMode }) => {
  const [v, setV] = useState(value ?? '');
  useEffect(() => { setV(value ?? ''); }, [value]);
  const commit = () => { if ((value ?? '') !== v.trim()) onCommit(v.trim()); };
  return (
    <input
      className={`nx-hub-input${mono ? ' is-mono' : ''}`}
      type={secret ? 'password' : 'text'}
      inputMode={inputMode}
      value={v}
      placeholder={placeholder}
      spellCheck={false}
      autoComplete="off"
      autoFocus={autoFocus}
      onChange={(e) => setV(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') { setV(value ?? ''); (e.target as HTMLInputElement).blur(); } }}
    />
  );
};

export const Picker: React.FC<{
  /** group: 跟上一项不同就在前面插一行小标题 (模型按家族分组用) */
  value?: string; options: Array<{ value: string; label: string; hint?: string; group?: string }>;
  isZh: boolean; custom?: boolean; mono?: boolean; onChange: (v: string) => void; placeholder?: string;
}> = ({ value, options, isZh, custom, mono, onChange, placeholder }) => {
  const [open, setOpen] = useState(false);
  const [typing, setTyping] = useState(false);
  const ref = React.useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) { setOpen(false); setTyping(false); } };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); setTyping(false); } };
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', esc);
    return () => { window.removeEventListener('mousedown', close); window.removeEventListener('keydown', esc); };
  }, [open]);
  const cur = options.find((o) => o.value === (value ?? '')) ?? (value ? { value, label: value } : options[0]);
  const pick = (v: string) => { setOpen(false); setTyping(false); if (v !== (value ?? '')) onChange(v); };
  return (
    <div className="nx-hub-pick" ref={ref}>
      <button type="button" className={`nx-hub-pick-btn${mono ? ' is-mono' : ''}${open ? ' is-open' : ''}`} onClick={() => setOpen((o) => !o)} aria-haspopup="listbox" aria-expanded={open}>
        <span>{cur?.label ?? placeholder}</span>
        {cur?.hint && <em>{cur.hint}</em>}
        <svg width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden><path d="M3 4.5 6 7.5l3-3" /></svg>
      </button>
      {open && (
        <div className="nx-hub-menu" role="listbox">
          {options.map((o, i) => (
            <React.Fragment key={o.value || '_'}>
              {o.group && o.group !== options[i - 1]?.group && <div className="nx-hub-menu-sep" role="presentation">{o.group}</div>}
              <button type="button" role="option" aria-selected={o.value === (value ?? '')} className={`${o.value === (value ?? '') ? 'is-on' : ''}${mono && o.value ? ' is-mono' : ''}`} onClick={() => pick(o.value)}>
                <span>{o.label}</span>{o.hint && <em>{o.hint}</em>}
              </button>
            </React.Fragment>
          ))}
          {custom && (typing
            ? <div className="nx-hub-menu-in"><TextField mono autoFocus value="" placeholder={isZh ? '输入，回车' : 'Type, Enter'} onCommit={(v) => { if (v) pick(v); else setTyping(false); }} /></div>
            : <button type="button" className="is-more" onClick={() => setTyping(true)}>{isZh ? '自定义…' : 'Custom…'}</button>)}
        </div>
      )}
    </div>
  );
};

export const Switch: React.FC<{ on: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }> = ({ on, onChange, label, disabled }) => (
  <button type="button" role="switch" aria-checked={on} aria-label={label} title={label} disabled={disabled} className={`nx-hub-switch${on ? ' is-on' : ''}`} onClick={() => onChange(!on)}>
    <i />
  </button>
);

export const Spinner = () => <i className="nx-hub-spin" aria-hidden />;

/* ── 右键菜单 / 更多菜单: 挂 body, 按点击位置, 越界往回让; Esc / 点外面关 ── */
export type MenuItem = { key: string; label: string; icon?: React.ReactNode; hint?: string; checked?: boolean; danger?: boolean; disabled?: boolean; onSelect: () => void } | { key: string; sep: true };

export const ContextMenu: React.FC<{ at: { x: number; y: number }; items: MenuItem[]; onClose: () => void }> = ({ at, items, onClose }) => {
  const ref = React.useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState(at);
  React.useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const w = el.offsetWidth, h = el.offsetHeight;
    setPos({ x: Math.max(8, Math.min(at.x, window.innerWidth - w - 8)), y: Math.max(8, Math.min(at.y, window.innerHeight - h - 8)) });
  }, [at]);
  /* B-03 键盘: 打开就聚焦第一项, ↑↓ 移动 (循环), Home / End, 回车 = 点 (按钮原生), Esc 关 */
  useEffect(() => {
    const first = ref.current?.querySelector<HTMLButtonElement>('button:not(:disabled)');
    first?.focus({ preventScroll: true });
  }, []);
  const onKey = (e: React.KeyboardEvent) => {
    const btns = [...(ref.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])];
    if (!btns.length) return;
    const i = btns.indexOf(document.activeElement as HTMLButtonElement);
    let n: number | null = null;
    if (e.key === 'ArrowDown') n = (i + 1) % btns.length;
    else if (e.key === 'ArrowUp') n = (i - 1 + btns.length) % btns.length;
    else if (e.key === 'Home') n = 0;
    else if (e.key === 'End') n = btns.length - 1;
    if (n !== null) { e.preventDefault(); btns[n].focus(); }
  };
  useEffect(() => {
    const down = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) onClose(); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    const blur = () => onClose();
    window.addEventListener('mousedown', down, true); window.addEventListener('keydown', key); window.addEventListener('blur', blur); window.addEventListener('resize', blur);
    return () => { window.removeEventListener('mousedown', down, true); window.removeEventListener('keydown', key); window.removeEventListener('blur', blur); window.removeEventListener('resize', blur); };
  }, [onClose]);
  return createPortal(
    <div className="nx-hub-ctx" role="menu" ref={ref} style={{ left: pos.x, top: pos.y }} onContextMenu={(e) => e.preventDefault()} onKeyDown={onKey}>
      {items.map((it) => ('sep' in it
        ? <i key={it.key} className="nx-hub-ctx-sep" />
        : (
          <button key={it.key} type="button" role={it.checked === undefined ? 'menuitem' : 'menuitemcheckbox'} aria-checked={it.checked} disabled={it.disabled}
            className={it.danger ? 'is-danger' : ''} onClick={() => { onClose(); it.onSelect(); }}>
            <span className="nx-hub-ctx-ic">{it.icon}</span>
            <span className="nx-hub-ctx-lb">{it.label}</span>
            {it.hint && <em>{it.hint}</em>}
            {it.checked && <svg className="nx-hub-ctx-ck" viewBox="0 0 16 16" width="12" height="12" aria-hidden><path d="m3.5 8.5 3 3 6-7" /></svg>}
          </button>
        )))}
    </div>,
    document.body,
  );
};

/* ── 打开 Agent 控制台标签 ── */
const CONSOLE_NAME: Record<string, string> = { claude_code: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity', opencode: 'OpenCode', pi: 'Pi', kimi_code: 'Kimi Code', deepseek_harness: 'DeepSeek Harness', workbuddy: 'WorkBuddy', zcode: 'ZCode' };
/** 有完整详情页的三家 (概览 · 用量 · 会话 · 账号 · 配置 · 网络 · 调用) */
export const hasConsole = (id: string) => id === 'claude_code' || id === 'codex' || id === 'antigravity';
/** 11-27 走完整详情页的 (有 Director 账号的三家 + WorkBuddy / ZCode / DSH / Kimi); 账号页只给有账号的三家 */
export const hasFullPage = (id: string) => hasConsole(id) || ['workbuddy', 'zcode', 'deepseek_harness', 'kimi_code', 'opencode', 'pi'].includes(id);
/** 能开控制台的 (C-10: OpenCode / Pi / Kimi / DSH 也能开) */
export const canOpenConsole = (id: string) => id in CONSOLE_NAME;
export function resetAt(t: number | null | undefined, zh: boolean, now = Date.now()): string {
  if (!t || t <= now) return '';
  const d = new Date(t), n = new Date(now);
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(d) - day(n)) / 86_400_000);
  const when = diff === 0 ? hm : diff === 1 ? (zh ? `明天 ${hm}` : `tomorrow ${hm}`) : `${d.getMonth() + 1}/${d.getDate()} ${hm}`;
  return zh ? `${when} 重置` : `resets ${when}`;
}

/** 命令行能退出登录的几家 (跟主进程 consoleCommand.consoleLogoutAgents 一致); 别家在客户端里退 */
export const CONSOLE_LOGOUT = new Set(['claude_code', 'codex', 'zcode', 'opencode', 'pi']);

/**
 * 11-27 退出登录: 先确认 (说清退的是哪个、在哪退), 再在控制台里跑那家自己的退出命令。
 * 调用方拿到 true 后轮询一下状态 (退出命令几秒就结束)。
 */
export async function confirmAgentLogout(m: { agent: string; name: string; who: string; configDir?: string }, zh: boolean, confirm: (o: { title: string; message: string; variant: 'danger'; confirmLabel: string; cancelLabel: string }) => Promise<boolean>): Promise<boolean> {
  const ok = await confirm({
    title: zh ? `退出 ${m.name} 的「${m.who}」？` : `Sign out of ${m.who}?`,
    message: zh ? `用 ${m.name} 自己的退出命令删掉本机这份登录, 之后派活和控制台都要重新登录。` : `Runs ${m.name}'s own sign-out; you'll need to sign in again before using it.`,
    variant: 'danger', confirmLabel: zh ? '退出登录' : 'Sign out', cancelLabel: zh ? '算了' : 'Cancel',
  });
  if (ok) openAgentConsole({ agent: m.agent, configDir: m.configDir, action: 'logout' });
  return ok;
}

export function openAgentConsole(m: { agent: string; configDir?: string; action?: 'new' | 'continue' | 'resume' | 'login' | 'logout' | 'upgrade'; sessionId?: string; cwd?: string; region?: 'cn' | 'global' }): void {
  window.dispatchEvent(new CustomEvent('neox:open-surface', {
    /* openedAt: 控制台据此分辨「刚点开的」(直接启动) 和「重启 App 后恢复的」(先问一句接着哪个) */
    detail: { kind: 'console', title: CONSOLE_NAME[m.agent] ?? m.agent, source: { type: 'inline', content: '', mime: 'text/plain' }, metadata: { ...m, openedAt: Date.now() }, byUser: true },
  }));
}

/* ── 小图标 (一套线性, 13px) ── */
const ic = (d: React.ReactNode) => <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>{d}</svg>;
export const HubIcon = {
  up: <svg viewBox="0 0 12 12" width="10" height="10" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M6 9.5v-7M3 5.5l3-3 3 3" /></svg>,
  console: ic(<><rect x="1.8" y="2.8" width="12.4" height="10.4" rx="2" /><path d="m4.6 6.4 2 1.6-2 1.6M8.6 10h2.8" /></>),
  resume: ic(<><path d="M3 8a5 5 0 1 0 1.5-3.6" /><path d="M3 2.8v2.6h2.6" /></>),
  settings: ic(<><path d="M2.5 4.5h6M11.5 4.5h2M2.5 11.5h2M7.5 11.5h6" /><circle cx="10" cy="4.5" r="1.5" /><circle cx="6" cy="11.5" r="1.5" /></>),
  more: <svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor" aria-hidden><circle cx="3.5" cy="8" r="1.3" /><circle cx="8" cy="8" r="1.3" /><circle cx="12.5" cy="8" r="1.3" /></svg>,
  key: ic(<><circle cx="5.5" cy="10.5" r="2.8" /><path d="M7.6 8.4 13 3M11 5l1.6 1.6" /></>),
  chart: ic(<><path d="M2.5 13.5h11" /><path d="M4.5 11V8M8 11V4.5M11.5 11V6.5" /></>),
  power: ic(<><path d="M8 2.5v5" /><path d="M4.6 4.6a5 5 0 1 0 6.8 0" /></>),
  user: ic(<><circle cx="8" cy="5.6" r="2.6" /><path d="M3 13.5c.6-2.4 2.6-3.8 5-3.8s4.4 1.4 5 3.8" /></>),
  plus: ic(<path d="M8 3v10M3 8h10" />),
  star: <svg viewBox="0 0 16 16" width="13" height="13" fill="currentColor" aria-hidden><path d="M8 1.8l1.8 3.9 4.2.4-3.2 2.8.9 4.1L8 10.9 4.3 13l.9-4.1L2 6.1l4.2-.4z" /></svg>,
  starO: ic(<path d="M8 1.8l1.8 3.9 4.2.4-3.2 2.8.9 4.1L8 10.9 4.3 13l.9-4.1L2 6.1l4.2-.4z" />),
  folder: ic(<path d="M2.5 4.5v7a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1V6.5a1 1 0 0 0-1-1H8L6.6 4H3.5a1 1 0 0 0-1 .5z" />),
  globe: ic(<><circle cx="8" cy="8" r="5.6" /><path d="M2.4 8h11.2M8 2.4c1.6 1.8 2.3 3.6 2.3 5.6S9.6 11.8 8 13.6C6.4 11.8 5.7 10 5.7 8S6.4 4.2 8 2.4z" /></>),
  shield: ic(<><path d="M8 1.8 13 3.8v4c0 3-2.1 5.2-5 6.4-2.9-1.2-5-3.4-5-6.4v-4z" /><path d="m5.8 8 1.6 1.6 3-3.2" /></>),
  bolt: ic(<path d="M9 1.8 3.8 9H8l-1 5.2L12.2 7H8z" />),
  file: ic(<><path d="M4 1.8h5.2L12 4.6v9.6H4z" /><path d="M9 1.8v3h3" /></>),
  layers: ic(<><path d="M8 2 14 5 8 8 2 5z" /><path d="m2 8 6 3 6-3M2 11l6 3 6-3" /></>),
  copy: ic(<><rect x="5" y="5" width="8.5" height="8.5" rx="1.5" /><path d="M3 10.5V3.8A1.3 1.3 0 0 1 4.3 2.5H11" /></>),
  trash: ic(<><path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5" /></>),
  login: ic(<><path d="M9.5 2.5h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-3" /><path d="M2.5 8h7M7 5.5 9.5 8 7 10.5" /></>),
  check: ic(<path d="m3.5 8.5 3 3 6-7" />),
  cross: ic(<path d="m4.5 4.5 7 7M11.5 4.5l-7 7" />),
  arrowR: ic(<path d="M6 3.5 10.5 8 6 12.5" />),
  /* M-02 命令行 / 桌面客户端 */
  term: ic(<><path d="m3 5 3 3-3 3" /><path d="M8 11.5h5" /></>),
  app: ic(<><rect x="1.8" y="2.8" width="12.4" height="10.4" rx="2" /><path d="M1.8 5.6h12.4" /><circle cx="4" cy="4.2" r=".35" /><circle cx="5.4" cy="4.2" r=".35" /></>),
};

/**
 * M-07 桌面客户端才是「客户端」的几家: 装了桌面版时, 启动 / 登录 = 打开它。
 *   DSH: 命令行没有终端界面 (只有 headless 派活 / web), 账号登录只在官方桌面版里。
 */
export const APP_FIRST: ReadonlySet<string> = new Set(['deepseek_harness', 'kiro']);
export const launchesApp = (a: { id: string; installed: boolean; app?: string }) => !!a.app && (!a.installed || APP_FIRST.has(a.id));

export const FormTags: React.FC<{ cli: boolean; app?: string; zh: boolean; onOpenApp?: () => void }> = ({ cli, app, zh, onOpenApp }) => (
  <>
    {cli && <span className="nx-hub-form is-cli" title={zh ? '命令行版: 控制台和派活都用它' : 'CLI: used by the console and team tasks'}>{HubIcon.term}CLI</span>}
    {app && (onOpenApp
      ? <button type="button" className="nx-hub-form is-app" title={zh ? `桌面客户端 (${app}), 点了打开` : `Desktop app (${app}) — click to open`} onClick={(e) => { e.stopPropagation(); onOpenApp(); }}>{HubIcon.app}{zh ? '桌面' : 'App'}</button>
      : <span className="nx-hub-form is-app" title={app}>{HubIcon.app}{zh ? '桌面' : 'App'}</span>)}
  </>
);

/** compact = 列表行名字后那个小记号 (11-28 设计稿): 只有跳动的三根竖条 + 数量, 没有底; 卡住了才写字 */
export const RunTag: React.FC<{ n: number; zh: boolean; stalled?: boolean; title?: string; compact?: boolean }> = ({ n, zh, stalled, title, compact }) => (
  <span className={`nx-hub-run${stalled ? ' is-stalled' : ''}${compact ? ' is-compact' : ''}`} title={title ?? (zh ? `${n} 个在跑` : `${n} running`)}>
    <span className="nx-hub-run-eq" aria-hidden><i /><i /><i /></span>
    {stalled ? (zh ? '卡住了' : 'Stalled') : compact ? (n > 1 ? n : null) : n > 1 ? (zh ? `${n} 个在跑` : `${n} running`) : (zh ? '在跑' : 'Running')}
  </span>
);
