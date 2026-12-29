import React, { useCallback, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import { ContextMenu, type ContextMenuItem } from '../../components/ContextMenu';
import { dispatchHint } from '../../components/notifyEvents';

interface MenuState {
  x: number;
  y: number;
  selectedText: string;
  savedRange: Range | null;
  messageText: string;
  messageEl: HTMLElement | null;
  linkHref: string | null;
}

interface HostHandle {
  open: (state: MenuState) => void;
  close: () => void;
}

const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent);

async function copyText(text: string, hint: string): Promise<void> {
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    dispatchHint(hint, 'success');
  } catch {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      dispatchHint(hint, 'success');
    } catch {
      dispatchHint('复制失败', 'warning');
    }
  }
}

function quoteToComposer(raw: string): void {
  const trimmed = raw.trim();
  if (!trimmed) return;
  const clipped = trimmed.length > 600 ? `${trimmed.slice(0, 600)}…` : trimmed;
  const quoted = clipped
    .split(/\r?\n/)
    .map((line) => `> ${line}`)
    .join('\n');
  try {
    window.dispatchEvent(
      new CustomEvent('neox:composer-fill', {
        detail: { text: `${quoted}\n\n`, focus: true },
      }),
    );
  } catch {
    /* ignore */
  }
}

function restoreSelectionRange(range: Range | null): void {
  if (!range) return;
  try {
    if (!range.startContainer.isConnected || !range.endContainer.isConnected) return;
    const sel = window.getSelection();
    if (!sel) return;
    /* 若当前选区已塌缩或内容变空, 立即把快照 Range 恢复出来 */
    if (sel.rangeCount === 0 || sel.isCollapsed) {
      sel.removeAllRanges();
      sel.addRange(range.cloneRange());
    }
  } catch {
    /* ignore detached DOM nodes */
  }
}

const IconCopy = (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="9" y="9" width="11" height="11" rx="2" />
    <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
  </svg>
);

const IconQuote = (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
    <path d="M8 9h8M8 13h5" />
  </svg>
);

const IconSelectAll = (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="4" y="4" width="16" height="16" rx="2" strokeDasharray="3 2.5" />
    <path d="M8 10h8M8 14h6" />
  </svg>
);

const IconLink = (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
    <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
  </svg>
);

const TimelineSelectionMenuHost = React.memo(
  React.forwardRef<HostHandle, { isZh: boolean }>(({ isZh }, ref) => {
    const [menu, setMenu] = useState<MenuState | null>(null);

    useImperativeHandle(ref, () => ({
      open: (next) => setMenu(next),
      close: () => setMenu(null),
    }), []);

    /* 菜单打开后同步 + 下一帧确认选区高亮还在 (macOS Chromium 右键抬起偶发清掉原生选区) */
    useLayoutEffect(() => {
      if (!menu?.savedRange) return;
      restoreSelectionRange(menu.savedRange);
      const raf = window.requestAnimationFrame(() => restoreSelectionRange(menu.savedRange));
      return () => window.cancelAnimationFrame(raf);
    }, [menu]);

    const closeMenu = useCallback(() => setMenu(null), []);

    if (!menu) return null;

    const items: ContextMenuItem[] = [];
    const copyShortcut = IS_MAC ? '⌘C' : 'Ctrl+C';

    if (menu.selectedText) {
      items.push({
        id: 'copy-selection',
        label: isZh ? '复制' : 'Copy',
        shortcut: copyShortcut,
        icon: IconCopy,
        onClick: () => {
          void copyText(menu.selectedText, isZh ? '已复制选中内容' : 'Copied selection');
        },
      });
      items.push({
        id: 'quote-selection',
        label: isZh ? '引用追问' : 'Quote & ask',
        icon: IconQuote,
        onClick: () => quoteToComposer(menu.selectedText),
      });
    }

    if (menu.linkHref) {
      items.push({ separator: true });
      items.push({
        id: 'copy-link',
        label: isZh ? '复制链接地址' : 'Copy link address',
        icon: IconLink,
        onClick: () => {
          void copyText(menu.linkHref!, isZh ? '已复制链接' : 'Link copied');
        },
      });
    }

    if (menu.messageText) {
      items.push({ separator: true });
      items.push({
        id: 'copy-message',
        label: isZh ? '复制整段回复' : 'Copy full message',
        icon: IconCopy,
        onClick: () => {
          void copyText(menu.messageText, isZh ? '已复制整段内容' : 'Message copied');
        },
      });
      if (!menu.selectedText) {
        items.push({
          id: 'quote-message',
          label: isZh ? '引用本段追问' : 'Quote message',
          icon: IconQuote,
          onClick: () => quoteToComposer(menu.messageText),
        });
      }
      if (menu.messageEl) {
        const targetEl = menu.messageEl;
        items.push({
          id: 'select-message',
          label: isZh ? '全选本段' : 'Select message',
          icon: IconSelectAll,
          onClick: () => {
            try {
              const sel = window.getSelection();
              if (!sel) return;
              const range = document.createRange();
              range.selectNodeContents(targetEl);
              sel.removeAllRanges();
              sel.addRange(range);
            } catch {
              /* ignore */
            }
          },
        });
      }
    }

    if (items.length === 0) return null;

    return (
      <ContextMenu
        position={{ x: menu.x, y: menu.y }}
        items={items}
        onClose={closeMenu}
      />
    );
  }),
);

export function useTimelineContextMenu(opts: { isZh: boolean }) {
  const { isZh } = opts;
  const hostRef = useRef<HostHandle | null>(null);
  /* 右键 mousedown 捕获期快照, 防止 macOS Chromium 在 contextmenu 触发前就把选区塌缩掉 */
  const rightClickSnapRef = useRef<{ ts: number; text: string; range: Range } | null>(null);

  const onMouseDownCapture = useCallback((e: React.MouseEvent<HTMLElement>) => {
    if (e.button !== 2) {
      rightClickSnapRef.current = null;
      return;
    }
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0 && !sel.isCollapsed) {
      const text = sel.toString().trim();
      if (text) {
        try {
          rightClickSnapRef.current = {
            ts: Date.now(),
            text,
            range: sel.getRangeAt(0).cloneRange(),
          };
          /* 阻止浏览器默认右键按下把已有划词选区清掉 */
          e.preventDefault();
          return;
        } catch {
          /* ignore */
        }
      }
    }
    rightClickSnapRef.current = null;
  }, []);

  const onContextMenu = useCallback((e: React.MouseEvent<HTMLElement>) => {
    if (e.defaultPrevented) return;
    const target = e.target as HTMLElement | null;
    if (!target) return;
    if (target.closest('input, textarea, [contenteditable="true"]')) return;

    const sel = window.getSelection();
    let selectedText = sel ? sel.toString().trim() : '';
    let savedRange: Range | null = null;
    if (sel && sel.rangeCount > 0 && !sel.isCollapsed && selectedText) {
      try { savedRange = sel.getRangeAt(0).cloneRange(); } catch { /* ignore */ }
    } else if (rightClickSnapRef.current && Date.now() - rightClickSnapRef.current.ts < 800) {
      /* 浏览器在 mousedown→contextmenu 之间把选区清掉了: 从捕获快照还原 */
      selectedText = rightClickSnapRef.current.text;
      savedRange = rightClickSnapRef.current.range.cloneRange();
      restoreSelectionRange(savedRange);
    }

    const msgEl =
      (target.closest('.atl-msg__text') as HTMLElement | null) ??
      (target.closest('.atl-msg__body')?.querySelector('.atl-msg__text') as HTMLElement | null);
    const messageText = msgEl?.innerText?.trim() ?? '';
    const linkEl = target.closest('a[href]') as HTMLAnchorElement | null;
    const linkHref = linkEl && /^https?:\/\//i.test(linkEl.href) ? linkEl.href : null;

    if (!selectedText && !messageText && !linkHref) return;

    e.preventDefault();
    hostRef.current?.open({
      x: e.clientX,
      y: e.clientY,
      selectedText,
      savedRange,
      messageText,
      messageEl: msgEl,
      linkHref,
    });
  }, []);

  const menuNode = <TimelineSelectionMenuHost ref={hostRef} isZh={isZh} />;

  return { onMouseDownCapture, onContextMenu, menuNode };
}
