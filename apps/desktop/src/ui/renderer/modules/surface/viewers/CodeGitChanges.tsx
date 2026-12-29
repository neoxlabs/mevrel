import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { diffLines } from 'diff';

type HunkType = 'add' | 'mod' | 'del';
interface Hunk {
  type: HunkType;
  /** 当前文件里的行 (1 起); del 的 start = 删除点之后那一行 (删在文件尾时 = 行数) */
  start: number;
  end: number;
  /** HEAD 里那几行 (add 为空) */
  oldLines: string[];
}

const GUTTER_LINE_DECORATIONS = 4;

function splitLines(s: string): string[] {
  if (!s) return [];
  const l = s.split('\n');
  if (l[l.length - 1] === '') l.pop();
  return l;
}

export function computeHunks(head: string, cur: string): Hunk[] {
  const parts = diffLines(head.replace(/\r\n/g, '\n'), cur.replace(/\r\n/g, '\n'));
  const out: Hunk[] = [];
  let line = 1;
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    const n = p.count ?? splitLines(p.value).length;
    if (!p.added && !p.removed) { line += n; continue; }
    if (p.removed) {
      const next = parts[i + 1];
      if (next?.added) {
        const m = next.count ?? splitLines(next.value).length;
        out.push({ type: 'mod', start: line, end: line + m - 1, oldLines: splitLines(p.value) });
        line += m;
        i++;
      } else {
        out.push({ type: 'del', start: line, end: line, oldLines: splitLines(p.value) });
      }
      continue;
    }
    out.push({ type: 'add', start: line, end: line + n - 1, oldLines: [] });
    line += n;
  }
  return out;
}

export const CodeGitChanges: React.FC<{
  editorRef: React.MutableRefObject<any>;
  editorReady: boolean;
  absPath: string;
  isZh: boolean;
}> = ({ editorRef, editorReady, absPath, isZh }) => {
  const headRef = useRef<string | null>(null);
  const hunksRef = useRef<Hunk[]>([]);
  const decoRef = useRef<string[]>([]);
  const [pop, setPop] = useState<{ x: number; y: number; above: boolean; hunk: Hunk; newLines: string[] } | null>(null);
  /* 选中要回退的行: o{i} = 恢复 HEAD 里第 i 行, n{i} = 撤掉当前第 i 行; 默认全选 */
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const popRef = useRef<HTMLDivElement | null>(null);

  const repaint = useCallback(() => {
    const ed = editorRef.current;
    const model = ed?.getModel?.();
    if (!ed || !model || headRef.current === null) return;
    const hunks = computeHunks(headRef.current, model.getValue());
    hunksRef.current = hunks;
    const last = model.getLineCount();
    const decos = hunks.map((h) => {
      const s = Math.min(Math.max(1, h.start), last);
      const e = Math.min(Math.max(s, h.end), last);
      return {
        range: { startLineNumber: s, startColumn: 1, endLineNumber: e, endColumn: 1 },
        options: {
          isWholeLine: true,
          linesDecorationsClassName: `nx-gd nx-gd--${h.type}${h.type === 'del' && h.start > last ? ' is-eof' : ''}`,
          overviewRuler: { color: h.type === 'add' ? '#3fa36b' : h.type === 'mod' ? '#4c8dff' : '#d2553f', position: 1 },
        },
      };
    });
    decoRef.current = ed.deltaDecorations(decoRef.current, decos);
  }, [editorRef]);

  /* 读 HEAD 里的内容; 编辑器重建 / 换文件时重读 */
  useEffect(() => {
    if (!editorReady) return;
    let alive = true;
    headRef.current = null;
    const api = (window as { neox?: { gitFileHead?: (p: string) => Promise<{ ok: boolean; content?: string }> } }).neox;
    void api?.gitFileHead?.(absPath).then((r) => {
      if (!alive || !r?.ok || typeof r.content !== 'string') return;
      headRef.current = r.content;
      repaint();
    }).catch(() => { /* 不在仓库就不画 */ });
    return () => { alive = false; };
  }, [editorReady, absPath, repaint]);

  /* 边改边重算 (停 250ms); 点标记弹原内容 */
  useEffect(() => {
    const ed = editorRef.current;
    if (!editorReady || !ed?.onDidChangeModelContent) return;
    let t: number | undefined;
    const sub1 = ed.onDidChangeModelContent(() => { window.clearTimeout(t); t = window.setTimeout(repaint, 250); });
    const sub2 = ed.onMouseDown((e: any) => {
      if (e?.target?.type !== GUTTER_LINE_DECORATIONS) return;
      const line = e?.target?.position?.lineNumber;
      const last = ed.getModel?.()?.getLineCount?.() ?? 0;
      const h = hunksRef.current.find((x) => line >= x.start && line <= Math.max(x.end, x.start) || (x.type === 'del' && x.start > last && line === last));
      if (!h) return;
      /* 弹窗贴在这段改动下面、跟代码左边对齐 (不跟着鼠标, 不盖住正在对比的那几行); 下面放不下就放上面 */
      const dom: HTMLElement | undefined = ed.getDomNode?.();
      const rect = dom?.getBoundingClientRect();
      const layout = ed.getLayoutInfo?.();
      const endLine = Math.min(Math.max(h.end, h.start), last);
      const below = ed.getScrolledVisiblePosition?.({ lineNumber: endLine, column: 1 });
      const above = ed.getScrolledVisiblePosition?.({ lineNumber: Math.min(h.start, last), column: 1 });
      const x = (rect?.left ?? e.event.posx) + (layout?.contentLeft ?? 40);
      const yBelow = (rect?.top ?? 0) + (below ? below.top + below.height + 2 : e.event.posy);
      const yAbove = (rect?.top ?? 0) + (above ? above.top - 2 : e.event.posy);
      const placeAbove = yBelow + 300 > window.innerHeight && yAbove > 320;
      setPicked(new Set([...h.oldLines.map((_, i) => `o${i}`), ...Array.from({ length: h.type === 'del' ? 0 : h.end - h.start + 1 }, (_, i) => `n${i}`)]));
      setPop({ x, y: placeAbove ? yAbove : yBelow, above: placeAbove, hunk: h, newLines: h.type === 'del' ? [] : (ed.getModel?.()?.getLinesContent?.() ?? []).slice(h.start - 1, h.end) });
    });
    return () => { window.clearTimeout(t); sub1?.dispose?.(); sub2?.dispose?.(); };
  }, [editorReady, editorRef, repaint]);

  useEffect(() => () => { try { decoRef.current = editorRef.current?.deltaDecorations?.(decoRef.current, []) ?? []; } catch { /* 编辑器已销毁 */ } }, [absPath, editorRef]);

  useEffect(() => {
    if (!pop) return;
    const down = (e: MouseEvent) => { if (!popRef.current?.contains(e.target as Node)) setPop(null); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setPop(null); };
    window.addEventListener('mousedown', down, true);
    window.addEventListener('keydown', key);
    return () => { window.removeEventListener('mousedown', down, true); window.removeEventListener('keydown', key); };
  }, [pop]);

  const readOnly = !!editorRef.current?.getRawOptions?.()?.readOnly;

  /* 回退所选: 这段改动换成「勾了的原行 + 没勾的新行」(走编辑器编辑, ⌘Z 可撤销, 不直接写盘) */
  const revert = () => {
    if (!pop) return;
    const h = pop.hunk;
    const ed = editorRef.current;
    const model = ed?.getModel?.();
    if (!model) return;
    const eol = model.getEOL?.() ?? '\n';
    const lines: string[] = model.getLinesContent();
    /* 按位置一对一对地合: 第 i 行要么换回原行 (勾了 −), 要么留新行 (没勾 +) —— 不能先堆原行再堆新行, 顺序会乱 */
    const merged: string[] = [];
    for (let i = 0; i < Math.max(h.oldLines.length, pop.newLines.length); i++) {
      if (i < h.oldLines.length && picked.has(`o${i}`)) merged.push(h.oldLines[i]);
      if (i < pop.newLines.length && !picked.has(`n${i}`)) merged.push(pop.newLines[i]);
    }
    const remove = h.type === 'del' ? 0 : h.end - h.start + 1;
    lines.splice(h.start - 1, remove, ...merged);
    ed.pushUndoStop?.();
    ed.executeEdits('neox-git-revert', [{ range: model.getFullModelRange(), text: lines.join(eol) }]);
    ed.pushUndoStop?.();
    setPop(null);
    ed.focus?.();
  };

  if (!pop) return null;
  const h = pop.hunk;
  const newCount = pop.newLines.length;
  const title = h.type === 'add' ? (isZh ? `新增 ${newCount} 行` : `${newCount} lines added`)
    : h.type === 'mod' ? (isZh ? `修改 ${newCount} 行` : `${newCount} lines changed`)
      : (isZh ? `删除 ${h.oldLines.length} 行` : `${h.oldLines.length} lines deleted`);
  const total = h.oldLines.length + newCount;
  const toggle = (k: string) => setPicked((s) => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  const allOn = picked.size === total;
  const row = (key: string, sign: '-' | '+', text: string, lineNo?: number) => (
    <label key={key} className={`sfc-change-pop__row is-${sign === '-' ? 'old' : 'new'}${picked.has(key) ? ' is-picked' : ''}`}>
      {!readOnly && <input type="checkbox" checked={picked.has(key)} onChange={() => toggle(key)} />}
      <span className="sfc-change-pop__ln">{lineNo ?? ''}</span>
      <span className="sfc-change-pop__sign">{sign === '-' ? '−' : '+'}</span>
      <span className="sfc-change-pop__code">{text || ' '}</span>
    </label>
  );
  return createPortal(
    <div ref={popRef} className={`sfc-change-pop${pop.above ? ' is-above' : ''}`} style={{ left: pop.x, top: pop.y }} role="dialog" aria-label={title}>
      <div className="sfc-change-pop__head">
        <span className={`sfc-change-pop__dot is-${h.type}`} />
        <span>{title}</span>
        <span className="sfc-change-pop__sub">{isZh ? '对比上次提交' : 'vs. last commit'}</span>
        {!readOnly && total > 1 && (
          <button type="button" className="sfc-change-pop__link" onClick={() => setPicked(allOn ? new Set() : new Set([...h.oldLines.map((_, i) => `o${i}`), ...pop.newLines.map((_, i) => `n${i}`)]))}>
            {allOn ? (isZh ? '全不选' : 'Select none') : (isZh ? '全选' : 'Select all')}
          </button>
        )}
      </div>
      <div className="sfc-change-pop__diff">
        {h.oldLines.map((t, i) => row(`o${i}`, '-', t))}
        {pop.newLines.map((t, i) => row(`n${i}`, '+', t, h.start + i))}
      </div>
      <div className="sfc-change-pop__foot">
        {readOnly ? (
          <>
            <span className="sfc-change-pop__note">{isZh ? '只读文件，不能回退' : 'Read-only file'}</span>
            <button type="button" className="sfc-change-pop__btn" onClick={() => setPop(null)}>{isZh ? '关闭' : 'Close'}</button>
          </>
        ) : (
          <>
            <span className="sfc-change-pop__note">
              {isZh ? `已选 ${picked.size} / ${total} 行` : `${picked.size} / ${total} selected`}
            </span>
            <button type="button" className="sfc-change-pop__btn" onClick={() => setPop(null)}>{isZh ? '取消' : 'Cancel'}</button>
            <button type="button" className="sfc-change-pop__btn is-primary" disabled={picked.size === 0} onClick={revert}>
              {isZh ? '回退所选' : 'Rollback Selected'}
            </button>
          </>
        )}
      </div>
    </div>,
    document.body,
  );
};
