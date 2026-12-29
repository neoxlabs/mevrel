import React, { useCallback, useEffect, useRef, useState } from 'react';
import { BrowserLiveOverlay } from './BrowserLiveOverlay';
import './agent-browser.css';

interface Tab { id: string; url: string; title: string; active: boolean; favicon?: string }
interface Frame { tabs: Tab[]; url: string; title: string; image: string; width: number; height: number; canGoBack: boolean; zoom: number; found?: number; seq?: number }
type Action = Record<string, unknown> & { type: string };

const P = { viewBox: '0 0 20 20', width: 18, height: 18, fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true } as const;
const I = {
  back: <svg {...P}><path d="M16 10H4.5M9 5.5 4.5 10 9 14.5" /></svg>,
  fwd: <svg {...P}><path d="M4 10h11.5M11 5.5l4.5 4.5-4.5 4.5" /></svg>,
  reload: <svg {...P}><path d="M16 10a6 6 0 1 1-1.8-4.3M16.2 3.5v3.7h-3.7" /></svg>,
  ext: <svg {...P}><path d="M11.5 4H16v4.5M16 4l-6.5 6.5M14 11.5V15a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h3.5" /></svg>,
  more: <svg {...P}><circle cx="4.5" cy="10" r="1" fill="currentColor" stroke="none" /><circle cx="10" cy="10" r="1" fill="currentColor" stroke="none" /><circle cx="15.5" cy="10" r="1" fill="currentColor" stroke="none" /></svg>,
  plus: <svg {...P}><path d="M10 4.5v11M4.5 10h11" /></svg>,
  x: <svg {...P} width={14} height={14}><path d="M5.5 5.5l9 9M14.5 5.5l-9 9" /></svg>,
  globe: <svg {...P}><circle cx="10" cy="10" r="7" /><path d="M3 10h14M10 3c2 2 3 4.3 3 7s-1 5-3 7M10 3c-2 2-3 4.3-3 7s1 5 3 7" /></svg>,
  find: <svg {...P}><circle cx="8.8" cy="8.8" r="5.3" /><path d="m12.8 12.8 3.7 3.7" /></svg>,
  zoom: <svg {...P}><circle cx="8.8" cy="8.8" r="5.3" /><path d="m12.8 12.8 3.7 3.7M8.8 6.6v4.4M6.6 8.8H11" /></svg>,
  shot: <svg {...P}><circle cx="5.5" cy="14.5" r="2.2" /><circle cx="14.5" cy="14.5" r="2.2" /><path d="M7.3 13.2 14 3.5M12.7 13.2 6 3.5" /></svg>,
  clear: <svg {...P}><path d="M4 6h12M8 6V4.5h4V6M6 6l.8 10h6.4L14 6" /></svg>,
  window: <svg {...P}><rect x="3" y="4" width="14" height="12" rx="2" /><path d="M3 7.5h14" /></svg>,
  dock: <svg {...P}><rect x="3" y="4" width="14" height="12" rx="2" /><path d="M10.5 4v12M8.2 10H5.2m0 0 1.8-1.8M5.2 10l1.8 1.8" /></svg>,
  link: <svg {...P}><path d="M8.5 11.5a3 3 0 0 0 4.2 0l2.6-2.6a3 3 0 0 0-4.2-4.2L10 5.8M11.5 8.5a3 3 0 0 0-4.2 0l-2.6 2.6a3 3 0 0 0 4.2 4.2l1.1-1.1" /></svg>,
  up: <svg {...P} width={14} height={14}><path d="m5 12 5-5 5 5" /></svg>,
  down: <svg {...P} width={14} height={14}><path d="m5 8 5 5 5-5" /></svg>,
};

const KEY_MAP: Record<string, string> = {
  Enter: 'Enter', Backspace: 'Backspace', Tab: 'Tab', Escape: 'Escape', Delete: 'Delete',
  ArrowUp: 'ArrowUp', ArrowDown: 'ArrowDown', ArrowLeft: 'ArrowLeft', ArrowRight: 'ArrowRight',
  Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown',
};
const HIST_KEY = 'neox.agentBrowser.history.v1';
const readHist = (): string[] => { try { const j = JSON.parse(localStorage.getItem(HIST_KEY) || '[]'); return Array.isArray(j) ? j.slice(0, 30) : []; } catch { return []; } };
const pushHist = (u: string) => {
  if (!/^https?:/.test(u)) return;
  try { localStorage.setItem(HIST_KEY, JSON.stringify([u, ...readHist().filter((x) => x !== u)].slice(0, 30))); } catch { /* 存不下就算了 */ }
};
const hostOf = (u: string) => { try { return new URL(u).host; } catch { return u; } };

function Favicon({ src }: { src?: string }) {
  const [bad, setBad] = useState(false);
  useEffect(() => setBad(false), [src]);
  if (!src || bad) return <span className="nx-abv__fav">{I.globe}</span>;
  return <img className="nx-abv__fav-img" src={src} alt="" draggable={false} onError={() => setBad(true)} />;
}

export const AgentBrowserView: React.FC<{
  zh: boolean;
  headless: boolean;
  running: boolean;
  onOpenWindow: () => void;
  onDockWindow?: () => void;
  onClose: () => void;
}> = ({ zh, headless, running, onOpenWindow, onDockWindow, onClose }) => {
  const t = (a: string, b: string) => (zh ? a : b);
  const api = (window as any).neox;
  const stageRef = useRef<HTMLDivElement>(null);
  const addrRef = useRef<HTMLInputElement>(null);
  const [frame, setFrame] = useState<Frame | null>(null);
  const [addr, setAddr] = useState('');
  const [editing, setEditing] = useState(false);
  const [menu, setMenu] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [finding, setFinding] = useState<string | null>(null);

  const viewport = () => {
    const r = stageRef.current?.getBoundingClientRect();
    return r ? { width: Math.round(r.width), height: Math.round(r.height) } : undefined;
  };

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const seqRef = useRef(0);
  const frameRef = useRef<Frame | null>(null);
  const lastImg = useRef('');
  const draw = useCallback(async (f: Frame) => {
    const cv = canvasRef.current, st = stageRef.current;
    if (!cv || !st || !f.image || f.image === lastImg.current) return;
    lastImg.current = f.image;
    const im = new Image();
    im.src = f.image;
    try { await im.decode(); } catch { return; }
    if (lastImg.current !== f.image) return; /* 解码期间来了更新的帧 */
    const r = st.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const W = Math.max(1, Math.round(r.width * dpr)), H = Math.max(1, Math.round(r.height * dpr));
    if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
    const ctx = cv.getContext('2d');
    if (!ctx) return;
    const fw = f.width || r.width, fh = f.height || r.height;
    const s = Math.min(r.width / fw, r.height / fh);
    const dw = fw * s * dpr, dh = fh * s * dpr;
    const isDarkTheme = document.documentElement.getAttribute('data-theme') === 'dark';
    ctx.fillStyle = isDarkTheme ? '#18181b' : '#ffffff';
    ctx.fillRect(0, 0, W, H);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(im, (W - dw) / 2, (H - dh) / 2, dw, dh);
  }, []);
  const apply = useCallback((f: Frame | null) => {
    frameRef.current = f;
    if (f?.seq) seqRef.current = f.seq;
    if (f?.image) void draw(f);
    else lastImg.current = '';
    setFrame((prev) => {
      if (!f || !prev) return f;
      const same = prev.url === f.url && prev.title === f.title && prev.zoom === f.zoom && prev.found === f.found
        && prev.canGoBack === f.canGoBack && !!prev.image === !!f.image
        && prev.width === f.width && prev.height === f.height
        && prev.tabs.length === f.tabs.length && prev.tabs.every((t, i) => t.id === f.tabs[i].id && t.title === f.tabs[i].title && t.active === f.tabs[i].active && t.url === f.tabs[i].url);
      return same ? prev : f;
    });
  }, [draw]);

  const act = useCallback(async (action: Action) => {
    if (typeof api?.externalChromeAct !== 'function') return;
    try { await api.externalChromeAct({ viewport: viewport(), action }); } catch { /* 画面不变即可看出 */ }
  }, [api]);

  /* 切换无头内嵌 ⇄ 独立窗口时重置帧序号，立即接上新 Chrome 实例的画面流 */
  useEffect(() => {
    seqRef.current = 0;
    lastImg.current = '';
  }, [headless]);

  useEffect(() => {
    if (!running) { setFrame(null); frameRef.current = null; lastImg.current = ''; seqRef.current = 0; return; }
    if (typeof api?.externalChromeView !== 'function') return;
    let stop = false;
    let timer = 0;
    const loop = async () => {
      if (stop) return;
      if (document.hidden) { timer = window.setTimeout(loop, 500); return; }
      const t0 = performance.now();
      try {
        const r = await api.externalChromeView({ viewport: viewport(), since: seqRef.current || undefined });
        if (!stop && r && 'frame' in r) apply(r.frame ?? null);
      } catch { /* 下一轮再取 */ }
      if (stop) return;
      /* 正常是长等 (没新帧主进程挂着); 秒回说明在兜底截图 / 空白页, 歇一下别空转 */
      const fast = performance.now() - t0 < 30 && !seqRef.current;
      timer = window.setTimeout(loop, fast ? 400 : 0);
    };
    void loop();
    return () => { stop = true; window.clearTimeout(timer); };
  }, [running, api, apply]);

  /* 右栏尺寸变了: 立刻按新尺寸重画当前帧 (新视口的帧随后就到) */
  useEffect(() => {
    const st = stageRef.current;
    if (!st) return;
    let t = 0;
    const ro = new ResizeObserver(() => {
      const f = frameRef.current;
      if (f?.image) { lastImg.current = ''; void draw(f); }
      window.clearTimeout(t);
      t = window.setTimeout(() => {
        if (frameRef.current && typeof api?.externalChromeView === 'function') {
          void api.externalChromeView({ viewport: viewport() }).catch(() => {});
        }
      }, 60);
    });
    ro.observe(st);
    return () => { ro.disconnect(); window.clearTimeout(t); };
  }, [draw, api]);

  useEffect(() => { if (frame?.url) pushHist(frame.url); }, [frame?.url]);
  useEffect(() => { if (!editing) setAddr(frame?.url && frame.url !== 'about:blank' ? frame.url : ''); }, [frame?.url, editing]);
  useEffect(() => {
    if (!menu) return;
    const close = (e: MouseEvent) => { if (!(e.target as HTMLElement).closest('.nx-abv__more')) { setMenu(false); setConfirmClear(false); } };
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setMenu(false);
        setConfirmClear(false);
      }
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc, true);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', esc, true); };
  }, [menu]);

  /* 画面坐标 → 页面坐标 (图按等比放进来: 无头时 1:1, 有窗时按缩放和留边换算) */
  const toPage = (e: { clientX: number; clientY: number }) => {
    const r = stageRef.current!.getBoundingClientRect();
    const f = frameRef.current;
    const fw = f?.width || r.width, fh = f?.height || r.height;
    const s = Math.min(r.width / fw, r.height / fh);
    const ox = (r.width - fw * s) / 2, oy = (r.height - fh * s) / 2;
    return { x: Math.round((e.clientX - r.left - ox) / s), y: Math.round((e.clientY - r.top - oy) / s) };
  };
  /* 鼠标: 按下 / 移动 / 抬起原样打回页面 —— 悬停、拖动 (滑块验证)、框选都靠它。
   * 移动按帧合并: 上一个还没送到就只记最新位置, 不排长队 */
  const moveQ = useRef<{ busy: boolean; next: { x: number; y: number } | null }>({ busy: false, next: null });
  const sendMove = (p: { x: number; y: number }) => {
    const q = moveQ.current;
    if (q.busy) { q.next = p; return; }
    q.busy = true;
    void act({ type: 'move', ...p }).finally(() => {
      q.busy = false;
      const n = q.next; q.next = null;
      if (n) sendMove(n);
    });
  };
  const onMouseDown = (e: React.MouseEvent) => {
    if (!frameRef.current?.image || (e.button !== 0 && e.button !== 2)) return;
    e.preventDefault();
    (e.currentTarget as HTMLDivElement).focus();
    const button = e.button === 2 ? 'right' : 'left';
    const clickCount = Math.min(3, e.detail || 1);
    moveQ.current.next = null;
    void act({ type: 'down', button, clickCount, ...toPage(e) });
    /* 拖到右栏外面也要跟着 / 在外面松手也要抬起 */
    const mv = (ev: MouseEvent) => sendMove(toPage(ev));
    const upH = (ev: MouseEvent) => {
      window.removeEventListener('mousemove', mv);
      window.removeEventListener('mouseup', upH);
      moveQ.current.next = null;
      void act({ type: 'up', button, clickCount, ...toPage(ev) });
    };
    window.addEventListener('mousemove', mv);
    window.addEventListener('mouseup', upH);
  };
  const onHover = (e: React.MouseEvent) => {
    if (e.buttons || !frameRef.current?.image) return;
    sendMove(toPage(e));
  };
  const wheelAcc = useRef<{ dx: number; dy: number; x: number; y: number; t: number | null }>({ dx: 0, dy: 0, x: 0, y: 0, t: null });
  const onWheel = (e: React.WheelEvent) => {
    if (!frameRef.current?.image) return;
    const w = wheelAcc.current; const p = toPage(e);
    w.dx += e.deltaX; w.dy += e.deltaY; w.x = p.x; w.y = p.y;
    if (w.t == null) {
      w.t = window.setTimeout(() => {
        const { dx, dy, x, y } = wheelAcc.current;
        wheelAcc.current = { dx: 0, dy: 0, x: 0, y: 0, t: null };
        void act({ type: 'wheel', dx, dy, x, y });
      }, 16);
    }
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (!frame || e.nativeEvent.isComposing || e.keyCode === 229) return;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') { e.preventDefault(); setFinding(''); return; }
    const mods = [e.metaKey && 'Meta', e.ctrlKey && 'Control', e.altKey && 'Alt'].filter(Boolean) as string[];
    if (KEY_MAP[e.key]) { e.preventDefault(); void act({ type: 'key', key: [...mods, e.shiftKey ? 'Shift' : ''].filter(Boolean).concat(KEY_MAP[e.key]).join('+') }); return; }
    if (e.key.length === 1) {
      e.preventDefault();
      if (mods.length) void act({ type: 'key', key: [...mods, e.key.toUpperCase()].join('+') });
      else void act({ type: 'type', text: e.key });
    }
  };

  const go = (raw: string) => { setEditing(false); addrRef.current?.blur(); if (raw.trim()) void act({ type: 'goto', url: raw }); };
  const suggestions = editing
    ? readHist().filter((u) => !addr.trim() || u.toLowerCase().includes(addr.trim().toLowerCase())).slice(0, 6)
    : [];
  const saveShot = () => {
    const cur = frameRef.current;
    if (!frame || !cur?.image) return;
    const a = document.createElement('a');
    a.href = cur.image;
    a.download = `${(frame.title || hostOf(frame.url) || 'page').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 60)}.jpg`;
    a.click();
  };
  const tabs = frame?.tabs ?? [];
  const zoomPct = Math.round((frame?.zoom ?? 1) * 100);

  return (
    <div className="nx-abv">
      <div className="nx-abv__tabs">
        {tabs.length === 0 && (
          <div className="nx-abv__tab is-active"><span className="nx-abv__fav">{I.globe}</span><span className="nx-abv__tt">{t('新标签页', 'New tab')}</span></div>
        )}
        {tabs.map((tb) => (
          <div key={tb.id} className={`nx-abv__tab${tb.active ? ' is-active' : ''}`} onClick={() => void act({ type: 'selectTab', id: tb.id })} title={tb.url}>
            <Favicon src={tb.favicon} />
            <span className="nx-abv__tt">{tb.title || hostOf(tb.url) || t('新标签页', 'New tab')}</span>
            {tabs.length > 1 && (
              <button type="button" className="nx-abv__tx" aria-label={t('关闭标签', 'Close tab')} onClick={(e) => { e.stopPropagation(); void act({ type: 'closeTab', id: tb.id }); }}>{I.x}</button>
            )}
          </div>
        ))}
        <button type="button" className="nx-abv__ib" title={t('新标签页', 'New tab')} aria-label={t('新标签页', 'New tab')} onClick={() => void act({ type: 'newTab' })}>{I.plus}</button>
        <span className="nx-abv__sp" />
        {running && (
          <span
            className="nx-abv__mode"
            title={headless
              ? t('已内嵌在右侧面板运行，可随时弹出独立窗口', 'Embedded in side pane; pop out anytime')
              : t('当前已在独立 Chrome 窗口打开，可随时收回右侧内嵌', 'Open in external Chrome window; dock back anytime')}
          >
            {headless ? t('右侧内嵌', 'Embedded') : t('独立窗口', 'Window')}
          </span>
        )}
      </div>

      <div className="nx-abv__bar">
        <button type="button" className="nx-abv__ib" disabled={!frame?.canGoBack} aria-label={t('后退', 'Back')} title={t('后退', 'Back')} onClick={() => void act({ type: 'back' })}>{I.back}</button>
        <button type="button" className="nx-abv__ib" disabled={!frame} aria-label={t('前进', 'Forward')} title={t('前进', 'Forward')} onClick={() => void act({ type: 'forward' })}>{I.fwd}</button>
        <div className={`nx-abv__addr-wrap${editing ? ' is-editing' : ''}`}>
          <input
            ref={addrRef}
            className="nx-abv__addr"
            value={addr}
            placeholder={t('输入网址或搜索', 'Search or enter address')}
            spellCheck={false}
            onFocus={(e) => { setEditing(true); const el = e.currentTarget; requestAnimationFrame(() => el.select()); }}
            onBlur={() => window.setTimeout(() => setEditing(false), 120)}
            onChange={(e) => setAddr(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === 'Enter') go(addr);
              if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setEditing(false); addrRef.current?.blur(); }
            }}
          />
          {suggestions.length > 0 && (
            <div className="nx-abv__sugg" role="listbox">
              {suggestions.map((u) => (
                <button key={u} type="button" role="option" aria-selected={false} onMouseDown={(e) => { e.preventDefault(); setAddr(u); go(u); }}>
                  {I.globe}<span>{u}</span>
                </button>
              ))}
            </div>
          )}
        </div>
        <button type="button" className="nx-abv__ib" disabled={!frame} aria-label={t('刷新', 'Reload')} title={t('刷新', 'Reload')} onClick={() => void act({ type: 'reload' })}>{I.reload}</button>
        {running && !headless && onDockWindow && (
          <button
            type="button"
            className="nx-abv__ib is-on"
            title={t('收回右侧内嵌（保留全部标签页与登录态）', 'Dock back into side pane (keeps tabs & sign-ins)')}
            aria-label={t('收回右侧内嵌', 'Dock into side pane')}
            onClick={onDockWindow}
          >
            {I.dock}
          </button>
        )}
        <button type="button" className="nx-abv__ib" disabled={!running}
          title={headless ? t('弹出独立 Chrome 窗口（保留全部标签页与登录态）', 'Pop out to Chrome window (keeps tabs & sign-ins)') : t('切到 Chrome 窗口', 'Focus Chrome window')}
          aria-label={headless ? t('弹出独立 Chrome 窗口', 'Pop out to Chrome') : t('切到 Chrome 窗口', 'Focus Chrome window')} onClick={onOpenWindow}>{I.ext}</button>
        <div className="nx-abv__more">
          <button type="button" className={`nx-abv__ib${menu ? ' is-on' : ''}`} aria-label={t('更多', 'More')} aria-expanded={menu} onClick={() => { setMenu((v) => !v); setConfirmClear(false); }}>{I.more}</button>
          {menu && (
            <div className="nx-abv__menu" role="menu">
              <button type="button" role="menuitem" disabled={!frame} onClick={() => { setMenu(false); setFinding(''); }}>{I.find}<span>{t('在页面中查找', 'Find in page')}</span><kbd>⌘F</kbd></button>
              <div className="nx-abv__mrow">
                {I.zoom}<span>{t('缩放', 'Zoom')}</span>
                <div className="nx-abv__zoom">
                  <button type="button" disabled={!frame} aria-label={t('缩小', 'Zoom out')} onClick={() => void act({ type: 'zoom', factor: (frame?.zoom ?? 1) - 0.1 })}>−</button>
                  <b>{zoomPct}%</b>
                  <button type="button" disabled={!frame} aria-label={t('放大', 'Zoom in')} onClick={() => void act({ type: 'zoom', factor: (frame?.zoom ?? 1) + 0.1 })}>+</button>
                </div>
                <button type="button" className="nx-abv__zreset" disabled={!frame || zoomPct === 100} aria-label={t('恢复 100%', 'Reset zoom')} title={t('恢复 100%', 'Reset zoom')} onClick={() => void act({ type: 'zoom', factor: 1 })}>{I.reload}</button>
              </div>
              <button type="button" role="menuitem" disabled={!frame?.image} onClick={() => { setMenu(false); saveShot(); }}>{I.shot}<span>{t('截图', 'Take screenshot')}</span></button>
              <i className="nx-abv__msep" />
              <button type="button" role="menuitem" className={confirmClear ? 'is-danger' : ''} disabled={!frame}
                onClick={() => { if (!confirmClear) { setConfirmClear(true); return; } setConfirmClear(false); setMenu(false); void act({ type: 'clearData' }); }}>
                {I.clear}<span>{confirmClear ? t('再点一次: 清掉 Cookie 和本站存储 (会退出登录)', 'Click again: clears cookies & site storage') : t('清除浏览数据', 'Clear browsing data')}</span>
              </button>
              <i className="nx-abv__msep" />
              {running && !headless && onDockWindow && (
                <button type="button" role="menuitem" onClick={() => { setMenu(false); onDockWindow(); }}>{I.dock}<span>{t('收回右侧内嵌', 'Dock into side pane')}</span></button>
              )}
              <button type="button" role="menuitem" disabled={!running} onClick={() => { setMenu(false); onOpenWindow(); }}>{I.window}<span>{headless ? t('弹出独立 Chrome 窗口', 'Pop out to Chrome window') : t('切到 Chrome 窗口', 'Focus Chrome window')}</span></button>
              <button type="button" role="menuitem" disabled={!frame?.url} onClick={() => { setMenu(false); if (frame?.url) window.open(frame.url, '_blank'); }}>{I.ext}<span>{t('用默认浏览器打开', 'Open in default browser')}</span></button>
              <button type="button" role="menuitem" disabled={!frame?.url} onClick={() => { setMenu(false); void navigator.clipboard?.writeText(frame?.url ?? ''); }}>{I.link}<span>{t('复制链接', 'Copy link')}</span></button>
              <i className="nx-abv__msep" />
              <button type="button" role="menuitem" disabled={!running} onClick={() => { setMenu(false); onClose(); }}>
                <svg {...P}><circle cx="10" cy="10" r="7" /><path d="m7.5 7.5 5 5M12.5 7.5l-5 5" /></svg><span>{t('关闭浏览器', 'Close browser')}</span>
              </button>
            </div>
          )}
        </div>
      </div>

      {finding !== null && (
        <div className="nx-abv__find">
          {I.find}
          <input
            autoFocus
            value={finding}
            placeholder={t('在页面中查找', 'Find in page')}
            onChange={(e) => setFinding(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void act({ type: 'find', text: finding, backwards: e.shiftKey });
              if (e.key === 'Escape') setFinding(null);
            }}
          />
          {frame?.found !== undefined && <span className="nx-abv__found">{frame.found ? t(`${frame.found} 处`, `${frame.found} found`) : t('没找到', 'No matches')}</span>}
          <button type="button" className="nx-abv__ib" aria-label={t('上一处', 'Previous')} onClick={() => void act({ type: 'find', text: finding, backwards: true })}>{I.up}</button>
          <button type="button" className="nx-abv__ib" aria-label={t('下一处', 'Next')} onClick={() => void act({ type: 'find', text: finding })}>{I.down}</button>
          <button type="button" className="nx-abv__ib" aria-label={t('关闭查找', 'Close find')} onClick={() => setFinding(null)}>{I.x}</button>
        </div>
      )}

      <div
        ref={stageRef}
        className="nx-abv__stage"
        tabIndex={0}
        onKeyDown={onKey}
        onMouseDown={onMouseDown}
        onMouseMove={onHover}
        onContextMenu={(e) => e.preventDefault()}
        onWheel={onWheel}
      >
        <canvas ref={canvasRef} className="nx-abv__canvas" hidden={!frame?.image} aria-label={frame?.title || frame?.url || ''} />
        <BrowserLiveOverlay
          stageRef={stageRef}
          frameWidth={frame?.width ?? 1280}
          frameHeight={frame?.height ?? 800}
          mode="contain"
          zh={zh}
        />
        {!frame?.image && (
          <div className="nx-abv__blank">
            <span>{running && !headless ? I.window : I.globe}</span>
            <p>
              {running && !headless
                ? t('浏览器已在独立 Chrome 窗口中打开，可点击右上角随时收回右侧内嵌', 'Browser is open in an external Chrome window — click dock above to bring it back')
                : t('在上面输入网址; Agent 用浏览器时页面也会显示在这里', 'Enter an address above; pages the agent opens show up here too')}
            </p>
          </div>
        )}
      </div>
    </div>
  );
};
