/**
 * D-03 Mac 顶栏额度面板 (主进程 services/quotaPopover.ts 开的小窗, 页面带 ?quotaPopover=1):
 *   只挂一个额度面板 —— 跟 Agent Hub 总览条同一个组件 (HubQuotaStrip standalone), 同一份数据。
 *   语言跟系统 / 正式版设置; 明暗跟系统 (窗口本身是 vibrancy 毛玻璃)。点「在 Neox 打开」→ 主窗口跳到那一家。
 */
import React from 'react';
import { HubQuotaStrip } from './HubQuotaStrip';
import './agent-hub.css';
import './hub-page.css';

export const QuotaPopoverApp: React.FC = () => {
  const zh = (() => { try { const l = localStorage.getItem('neox.language') || document.documentElement.lang || navigator.language; return !l || l.startsWith('zh'); } catch { return true; } })();
  React.useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => { document.documentElement.dataset.theme = mq.matches ? 'dark' : 'light'; };
    apply();
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, []);
  const openAgent = (id: string) => { void (window as unknown as { neox?: { quotaPopoverOpenAgent?: (id: string) => Promise<unknown> } }).neox?.quotaPopoverOpenAgent?.(id); };
  /* 窗口跟着面板内容高 (列表短就矮, 翻到明细变高) */
  const ref = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      const panel = el.querySelector('.nx-qs-panel') as HTMLElement | null;
      if (panel) void (window as unknown as { neox?: { quotaPopoverResize?: (h: number) => unknown } }).neox?.quotaPopoverResize?.(panel.scrollHeight + 2);
    });
    ro.observe(el);
    const mo = new MutationObserver(() => { const p = el.querySelector('.nx-qs-panel'); if (p) ro.observe(p); });
    mo.observe(el, { childList: true, subtree: true });
    return () => { ro.disconnect(); mo.disconnect(); };
  }, []);
  return (
    <div className="nx-qp" ref={ref}>
      <HubQuotaStrip zh={zh} onOpen={openAgent} standalone />
    </div>
  );
};

export default QuotaPopoverApp;
