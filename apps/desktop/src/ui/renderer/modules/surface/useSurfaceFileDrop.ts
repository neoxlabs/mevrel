import React, { useCallback, useRef, useState } from 'react';
import { openSurfaceFromPath } from '../../state/openSurfaceFromPath';
import { localFileActionPath } from '../../utils/localFileActions';
import { dispatchHint } from '../../components/notifyEvents';

type Api = { getPathForFile?: (f: File) => string | null };

/** 纯函数 (单测测这个): 拖进来的原始路径 → 能交给查看器的绝对路径 (file:// 前缀、URL 编码都处理掉) */
export function droppedFilePath(raw: string | null | undefined): string | undefined {
  let p = String(raw ?? '').trim();
  if (!p) return undefined;
  if (/^file:\/\//i.test(p)) {
    try { p = decodeURIComponent(p.replace(/^file:\/\/(localhost)?/i, '')); } catch { p = p.replace(/^file:\/\//i, ''); }
    /* file:///C:/x → /C:/x → C:/x */
    if (/^\/[a-zA-Z]:[\\/]/.test(p)) p = p.slice(1);
  }
  return localFileActionPath(p);
}

export function useSurfaceFileDrop(sessionId: string, workspacePath: string | undefined, isZh: boolean): {
  dropOver: boolean;
  dropProps: Pick<React.HTMLAttributes<HTMLDivElement>, 'onDragEnter' | 'onDragOver' | 'onDragLeave' | 'onDrop'>;
} {
  const [dropOver, setDropOver] = useState(false);
  const depth = useRef(0);
  const hasFiles = (e: React.DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files');

  const onDrop = useCallback((e: React.DragEvent) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.stopPropagation();
    depth.current = 0;
    setDropOver(false);
    if (!sessionId) { dispatchHint(isZh ? '先开一个会话，再把文件拖进来预览' : 'Open a chat first, then drop files here', 'info'); return; }
    const api = (window as { neox?: Api }).neox;
    const files = Array.from(e.dataTransfer.files ?? []);
    const uriList = (e.dataTransfer.getData('text/uri-list') || '').split(/\r?\n/).filter((l) => l && !l.startsWith('#'));
    const paths = files.length
      ? files.map((f) => droppedFilePath(api?.getPathForFile?.(f) ?? null))
      : uriList.map((u) => droppedFilePath(u));
    const rejected: string[] = [];
    let opened = 0;
    for (const p of paths) {
      if (!p) { rejected.push(isZh ? '（读不到位置）' : '(unknown location)'); continue; }
      if (openSurfaceFromPath({ sessionId, path: p, workspacePath })) opened++;
      else rejected.push(p.split(/[\\/]/).pop() || p);
    }
    if (rejected.length) {
      dispatchHint(isZh
        ? `${rejected.slice(0, 3).join('、')}${rejected.length > 3 ? ` 等 ${rejected.length} 个` : ''} 没法在这里预览，可以拖进对话交给 Agent 处理`
        : `${rejected.slice(0, 3).join(', ')} can't be previewed here — drop it into the chat instead`, opened ? 'info' : 'warning');
    }
  }, [sessionId, workspacePath, isZh]);

  return {
    dropOver,
    dropProps: {
      onDragEnter: (e) => { if (!hasFiles(e)) return; e.preventDefault(); depth.current++; setDropOver(true); },
      onDragOver: (e) => { if (!hasFiles(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; },
      onDragLeave: (e) => { if (!hasFiles(e)) return; depth.current = Math.max(0, depth.current - 1); if (depth.current === 0) setDropOver(false); },
      onDrop,
    },
  };
}
