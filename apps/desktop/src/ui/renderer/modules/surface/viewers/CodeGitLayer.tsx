import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { dispatchHint } from '../../../components/notifyEvents';
import { ingestSurfaceEvent } from '../../../state/surfaceStore';

interface BlameLine { hash: string; author: string; time: number; summary: string }
interface FileCommit { hash: string; author: string; time: number; subject: string; added?: number; deleted?: number }

const UNCOMMITTED = /^0+$/;
const GUTTER_LINE_NUMBERS = 3;

export function agoShort(t: number, zh: boolean): string {
  const s = Math.max(0, (Date.now() - t) / 1000);
  const d = Math.floor(s / 86400);
  if (s < 3600) return zh ? `${Math.max(1, Math.floor(s / 60))} 分钟前` : `${Math.max(1, Math.floor(s / 60))}m ago`;
  if (s < 86400) return zh ? `${Math.floor(s / 3600)} 小时前` : `${Math.floor(s / 3600)}h ago`;
  if (d < 30) return zh ? `${d} 天前` : `${d}d ago`;
  if (d < 365) return zh ? `${Math.floor(d / 30)} 个月前` : `${Math.floor(d / 30)}mo ago`;
  return zh ? `${Math.floor(d / 365)} 年前` : `${Math.floor(d / 365)}y ago`;
}

function annoDate(t: number): string {
  const d = new Date(t);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return d.getFullYear() === new Date().getFullYear() ? `${mm}-${dd}` : `${String(d.getFullYear()).slice(2)}-${mm}-${dd}`;
}
const shortName = (s: string) => (/[㐀-鿿]/.test(s) ? s.slice(0, 3) : s.slice(0, 6));

const sameFile = (a: string, b: string) => a.replace(/\\/g, '/').toLowerCase() === b.replace(/\\/g, '/').toLowerCase();

async function openCommitDiff(absPath: string, hash: string, subject: string, sessionId: string, zh: boolean): Promise<void> {
  const api = (window as { neox?: { gitFileCommitDiff?: (p: string, h: string) => Promise<string> } }).neox;
  const text = await api?.gitFileCommitDiff?.(absPath, hash).catch(() => '');
  if (!text) { dispatchHint(zh ? '这次提交没有改动这个文件' : 'This commit has no changes to this file', 'info'); return; }
  const name = absPath.split(/[\\/]/).pop() || absPath;
  ingestSurfaceEvent(sessionId, {
    action: 'open',
    surface: {
      id: `sfc-commit-${hash.slice(0, 8)}-${name}`,
      kind: 'diff',
      source: { type: 'inline', content: text },
      title: `${hash.slice(0, 7)} · ${name}`,
      pinned: false,
      metadata: { subject },
      createdAt: Date.now(),
      updatedAt: Date.now(),
    },
  }, { reveal: true });
}

/** 提交列表里的一行 (抽屉和所选行弹窗共用) */
const CommitRow: React.FC<{ c: FileCommit; zh: boolean; onOpen: () => void }> = ({ c, zh, onOpen }) => (
  <button type="button" className="sfc-git-history__item" onClick={onOpen}
    title={`${c.subject}\n${c.author} · ${new Date(c.time).toLocaleString(zh ? 'zh-CN' : 'en-US')}\n${c.hash}`}>
    <span className="sfc-git-history__subject">{c.subject}</span>
    <span className="sfc-git-history__meta">
      <span>{c.author} · {agoShort(c.time, zh)} · <code>{c.hash.slice(0, 7)}</code></span>
      {(c.added !== undefined || c.deleted !== undefined) && (
        <span className="sfc-git-history__stat">
          {!!c.added && <span className="is-add">+{c.added}</span>}
          {!!c.deleted && <span className="is-del">−{c.deleted}</span>}
        </span>
      )}
    </span>
  </button>
);

export const CodeGitLayer: React.FC<{
  editorRef: React.MutableRefObject<any>;
  editorReady: boolean;
  absPath: string;
  sessionId: string;
  isZh: boolean;
}> = ({ editorRef, editorReady, absPath, sessionId, isZh }) => {
  const [blame, setBlame] = useState<BlameLine[] | null>(null);
  const [history, setHistory] = useState<FileCommit[] | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [tip, setTip] = useState<{ x: number; y: number; line: BlameLine } | null>(null);
  const [gutterMenu, setGutterMenu] = useState<{ x: number; y: number } | null>(null);
  const [linePop, setLinePop] = useState<{ x: number; y: number; start: number; end: number; commits: FileCommit[] | null } | null>(null);
  const blameRef = useRef<BlameLine[] | null>(null);
  blameRef.current = blame;
  const popRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const api = (window as { neox?: {
    gitBlame?: (p: string) => Promise<{ ok: boolean; lines?: BlameLine[]; error?: string }>;
    gitFileLog?: (p: string, n?: number) => Promise<{ ok: boolean; commits?: FileCommit[]; error?: string }>;
    gitLineLog?: (p: string, s: number, e: number) => Promise<{ ok: boolean; commits?: FileCommit[]; error?: string }>;
  } }).neox;

  const say = useCallback((err?: string) => {
    dispatchHint(
      err === 'not_repo' ? (isZh ? '此文件不在 Git 仓库中' : 'This file is not in a Git repository')
        : err === 'untracked' ? (isZh ? '此文件尚未提交' : 'This file has not been committed')
          : (isZh ? `Git 读取失败: ${err ?? ''}` : `Git failed: ${err ?? ''}`),
      'warning',
    );
  }, [isZh]);

  /* 注解列: 「提交人 日期」, 同一提交连着的行只标第一行; 行号定宽 */
  const applyGutter = useCallback((lines: BlameLine[] | null) => {
    const ed = editorRef.current;
    if (!ed?.updateOptions) return;
    if (!lines) { ed.updateOptions({ lineNumbers: 'on', lineNumbersMinChars: 4 }); return; }
    const width = Math.max(3, String(lines.length).length);
    ed.updateOptions({
      lineNumbersMinChars: 14 + width,
      lineNumbers: (n: number) => {
        const l = lines[n - 1];
        const num = String(n).padStart(width, ' ');
        if (!l) return num;
        const who = UNCOMMITTED.test(l.hash) ? (isZh ? '未提交' : 'Uncommitted') : `${shortName(l.author)} ${annoDate(l.time)}`;
        return `${who}  ${num}`;
      },
    });
  }, [editorRef, isZh]);

  const toggleBlame = useCallback(async () => {
    if (blameRef.current) { setBlame(null); applyGutter(null); setTip(null); return; }
    const r = await api?.gitBlame?.(absPath);
    if (!r?.ok || !r.lines) { say(r?.error); return; }
    setBlame(r.lines);
    applyGutter(r.lines);
  }, [api, absPath, applyGutter, say]);

  const toggleHistory = useCallback(async () => {
    if (historyOpen) { setHistoryOpen(false); return; }
    const r = await api?.gitFileLog?.(absPath, 80);
    if (!r?.ok) { say(r?.error); return; }
    setHistory(r.commits ?? []);
    setHistoryOpen(true);
  }, [api, absPath, historyOpen, say]);

  /* 所选行历史: 弹窗贴在选区下面 */
  const openLineHistory = useCallback(async (start: number, end: number) => {
    const ed = editorRef.current;
    const dom: HTMLElement | undefined = ed?.getDomNode?.();
    const pos = ed?.getScrolledVisiblePosition?.({ lineNumber: end, column: 1 });
    const rect = dom?.getBoundingClientRect();
    const layout = ed?.getLayoutInfo?.();
    const x = (rect?.left ?? 0) + (layout?.contentLeft ?? 60);
    const y = (rect?.top ?? 0) + (pos ? pos.top + pos.height + 4 : 40);
    setLinePop({ x, y, start, end, commits: null });
    const r = await api?.gitLineLog?.(absPath, start, end);
    if (!r?.ok) { setLinePop(null); say(r?.error); return; }
    setLinePop((p) => (p && p.start === start && p.end === end ? { ...p, commits: r.commits ?? [] } : p));
  }, [api, absPath, editorRef, say]);

  /* 顶栏按钮 → 这里 */
  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent<{ path?: string; action?: string }>).detail;
      if (!d?.path || !sameFile(d.path, absPath)) return;
      if (d.action === 'blame') void toggleBlame();
      if (d.action === 'history') void toggleHistory();
    };
    window.addEventListener('neox:code-git', on);
    return () => window.removeEventListener('neox:code-git', on);
  }, [absPath, toggleBlame, toggleHistory]);

  /* 这里 → 顶栏 (按钮亮不亮) */
  useEffect(() => {
    window.dispatchEvent(new CustomEvent('neox:code-git-state', { detail: { path: absPath, blame: !!blame, history: historyOpen } }));
  }, [absPath, blame, historyOpen]);

  /* 编辑器重建 (切模式) 时补回注解列; 换文件全关 */
  useEffect(() => { if (editorReady && blame) applyGutter(blame); }, [editorReady]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { setBlame(null); setHistoryOpen(false); setLinePop(null); }, [absPath]);

  /* 编辑器右键菜单: Git 一组 */
  const toggleBlameRef = useRef(toggleBlame);
  const toggleHistoryRef = useRef(toggleHistory);
  const openLineHistoryRef = useRef(openLineHistory);
  toggleBlameRef.current = toggleBlame;
  toggleHistoryRef.current = toggleHistory;
  openLineHistoryRef.current = openLineHistory;
  useEffect(() => {
    const ed = editorRef.current;
    if (!editorReady || !ed?.addAction) return;
    const acts = [
      ed.addAction({
        id: 'neox.git.annotate', label: isZh ? 'Git: 按行查看提交人' : 'Git: Annotate with Blame',
        contextMenuGroupId: '8_neox_git', contextMenuOrder: 1, run: () => { void toggleBlameRef.current(); },
      }),
      ed.addAction({
        id: 'neox.git.selectionHistory', label: isZh ? 'Git: 查看所选行历史' : 'Git: Show History for Selection',
        contextMenuGroupId: '8_neox_git', contextMenuOrder: 2,
        run: (editor: any) => {
          const sel = editor.getSelection?.();
          if (!sel) return;
          void openLineHistoryRef.current(sel.startLineNumber, sel.endColumn === 1 && sel.endLineNumber > sel.startLineNumber ? sel.endLineNumber - 1 : sel.endLineNumber);
        },
      }),
      ed.addAction({
        id: 'neox.git.lineDiff', label: isZh ? 'Git: 查看本行提交的差异' : 'Git: Show Diff for Line',
        contextMenuGroupId: '8_neox_git', contextMenuOrder: 3,
        run: async (editor: any) => {
          const line = editor.getPosition()?.lineNumber;
          let lines = blameRef.current;
          if (!lines) {
            const r = await api?.gitBlame?.(absPath);
            if (!r?.ok || !r.lines) { say(r?.error); return; }
            lines = r.lines;
          }
          const l = line ? lines[line - 1] : undefined;
          if (!l || UNCOMMITTED.test(l.hash)) { dispatchHint(isZh ? '此行尚未提交' : 'This line is not committed', 'info'); return; }
          void openCommitDiff(absPath, l.hash, l.summary, sessionId, isZh);
        },
      }),
      ed.addAction({
        id: 'neox.git.fileHistory', label: isZh ? 'Git: 查看历史提交' : 'Git: Show File History',
        contextMenuGroupId: '8_neox_git', contextMenuOrder: 4, run: () => { void toggleHistoryRef.current(); },
      }),
    ];
    return () => { for (const a of acts) a?.dispose?.(); };
  }, [editorReady, editorRef, absPath, sessionId, isZh, api, say]);

  /* 行号区: 右键出小菜单 (按行查看提交人 / 查看历史提交); 注解开着时指到浮出提交、点一下查看差异 */
  useEffect(() => {
    const ed = editorRef.current;
    if (!editorReady || !ed?.onMouseMove) return;
    const subs: Array<{ dispose?: () => void } | undefined> = [];
    subs.push(ed.onContextMenu?.((e: any) => {
      if (e?.target?.type !== GUTTER_LINE_NUMBERS) return;
      e.event?.preventDefault?.();
      e.event?.stopPropagation?.();
      setGutterMenu({ x: e.event.posx, y: e.event.posy });
    }));
    if (blame) {
      subs.push(ed.onMouseMove((e: any) => {
        const line = e?.target?.position?.lineNumber;
        if (e?.target?.type !== GUTTER_LINE_NUMBERS || !line) { setTip(null); return; }
        const l = blameRef.current?.[line - 1];
        setTip(l ? { x: e.event.posx, y: e.event.posy, line: l } : null);
      }));
      subs.push(ed.onMouseLeave?.(() => setTip(null)));
      subs.push(ed.onMouseDown((e: any) => {
        const line = e?.target?.position?.lineNumber;
        if (e?.target?.type !== GUTTER_LINE_NUMBERS || !line || e?.event?.rightButton) return;
        const l = blameRef.current?.[line - 1];
        if (l && !UNCOMMITTED.test(l.hash)) void openCommitDiff(absPath, l.hash, l.summary, sessionId, isZh);
      }));
      /* 注解开着时选中几行 → 自动弹所选行历史 (停 400ms 再弹, 拖选过程中不闪) */
      let timer: number | undefined;
      subs.push(ed.onDidChangeCursorSelection?.((e: any) => {
        window.clearTimeout(timer);
        const sel = e?.selection;
        if (!sel || (sel.startLineNumber === sel.endLineNumber && sel.startColumn === sel.endColumn)) return;
        timer = window.setTimeout(() => {
          const end = sel.endColumn === 1 && sel.endLineNumber > sel.startLineNumber ? sel.endLineNumber - 1 : sel.endLineNumber;
          void openLineHistoryRef.current(sel.startLineNumber, end);
        }, 400);
      }));
      subs.push({ dispose: () => window.clearTimeout(timer) });
    }
    return () => { for (const s of subs) s?.dispose?.(); };
  }, [editorReady, blame, editorRef, absPath, sessionId, isZh]);

  /* 弹窗 / 小菜单: 点外面或 Esc 关 */
  useEffect(() => {
    if (!linePop && !gutterMenu) return;
    const down = (e: MouseEvent) => {
      const t = e.target as Node;
      if (popRef.current?.contains(t) || menuRef.current?.contains(t)) return;
      setLinePop(null); setGutterMenu(null);
    };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { setLinePop(null); setGutterMenu(null); } };
    window.addEventListener('mousedown', down, true);
    window.addEventListener('keydown', key);
    return () => { window.removeEventListener('mousedown', down, true); window.removeEventListener('keydown', key); };
  }, [linePop, gutterMenu]);

  return (
    <>
      {tip && !linePop && createPortal(
        <div className="sfc-blame-tip" style={{ left: tip.x + 14, top: tip.y + 10 }}>
          {UNCOMMITTED.test(tip.line.hash) ? (
            <span className="sfc-blame-tip__subject">{isZh ? '未提交' : 'Not committed'}</span>
          ) : (
            <>
              <span className="sfc-blame-tip__subject">{tip.line.summary}</span>
              <span className="sfc-blame-tip__meta">
                {tip.line.author} · {new Date(tip.line.time).toLocaleString(isZh ? 'zh-CN' : 'en-US', { year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })} · <code>{tip.line.hash.slice(0, 7)}</code>
              </span>
              <span className="sfc-blame-tip__hint">{isZh ? '单击查看差异' : 'Click to show diff'}</span>
            </>
          )}
        </div>,
        document.body,
      )}
      {gutterMenu && createPortal(
        <div ref={menuRef} className="sfc-gutter-menu" style={{ left: gutterMenu.x, top: gutterMenu.y }} role="menu">
          <button type="button" role="menuitemcheckbox" aria-checked={!!blame} onClick={() => { setGutterMenu(null); void toggleBlame(); }}>
            <span className="sfc-gutter-menu__check">{blame ? '✓' : ''}</span>{isZh ? '按行查看提交人' : 'Annotate with Git Blame'}
          </button>
          <button type="button" role="menuitem" onClick={() => { setGutterMenu(null); void toggleHistory(); }}>
            <span className="sfc-gutter-menu__check" />{isZh ? '查看历史提交' : 'Show History'}
          </button>
        </div>,
        document.body,
      )}
      {linePop && createPortal(
        <div ref={popRef} className="sfc-line-history" style={{ left: linePop.x, top: linePop.y }} role="dialog"
          aria-label={isZh ? '所选行历史' : 'History for selection'}>
          <div className="sfc-git-history__head">
            <span>{isZh ? '所选行历史' : 'History for Selection'}</span>
            <span className="sfc-git-history__count">
              {isZh ? `第 ${linePop.start}${linePop.end !== linePop.start ? `–${linePop.end}` : ''} 行` : `Lines ${linePop.start}${linePop.end !== linePop.start ? `–${linePop.end}` : ''}`}
              {linePop.commits ? (isZh ? ` · ${linePop.commits.length} 次提交` : ` · ${linePop.commits.length} commits`) : ''}
            </span>
          </div>
          {!linePop.commits ? (
            <div className="sfc-git-history__empty neox-text-shimmer">{isZh ? '加载中…' : 'Loading…'}</div>
          ) : linePop.commits.length === 0 ? (
            <div className="sfc-git-history__empty">{isZh ? '这些行尚未提交' : 'These lines are not committed'}</div>
          ) : (
            <ol className="sfc-git-history__list">
              {linePop.commits.map((c) => (
                <li key={c.hash}><CommitRow c={c} zh={isZh} onOpen={() => { setLinePop(null); void openCommitDiff(absPath, c.hash, c.subject, sessionId, isZh); }} /></li>
              ))}
            </ol>
          )}
        </div>,
        document.body,
      )}
      {historyOpen && history && (
        <aside className="sfc-git-history nx-page-in" aria-label={isZh ? '历史提交' : 'History'}>
          <div className="sfc-git-history__head">
            <span>{isZh ? '历史提交' : 'History'}</span>
            <span className="sfc-git-history__count">{isZh ? `${history.length} 次提交` : `${history.length} commits`}</span>
            <button type="button" className="sfc-git-history__close" onClick={() => setHistoryOpen(false)} aria-label={isZh ? '关闭' : 'Close'}>
              <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden><path d="M2.5 2.5l7 7M9.5 2.5l-7 7" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /></svg>
            </button>
          </div>
          {history.length === 0 ? (
            <div className="sfc-git-history__empty">{isZh ? '尚无提交' : 'No commits yet'}</div>
          ) : (
            <ol className="sfc-git-history__list">
              {history.map((c) => (
                <li key={c.hash}><CommitRow c={c} zh={isZh} onOpen={() => void openCommitDiff(absPath, c.hash, c.subject, sessionId, isZh)} /></li>
              ))}
            </ol>
          )}
        </aside>
      )}
    </>
  );
};

/** 顶栏上的两颗 Git 按钮 (只给代码文件)。亮不亮听编辑器那边回报 */
export const CodeGitButtons: React.FC<{ path: string; isZh: boolean }> = ({ path, isZh }) => {
  const [state, setState] = useState({ blame: false, history: false });
  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent<{ path?: string; blame?: boolean; history?: boolean }>).detail;
      if (d?.path && sameFile(d.path, path)) setState({ blame: !!d.blame, history: !!d.history });
    };
    window.addEventListener('neox:code-git-state', on);
    return () => window.removeEventListener('neox:code-git-state', on);
  }, [path]);
  const fire = (action: 'blame' | 'history') => window.dispatchEvent(new CustomEvent('neox:code-git', { detail: { path, action } }));
  return (
    <>
      <button type="button" className={`sfc-vhead__icon${state.blame ? ' is-on' : ''}`} onClick={() => fire('blame')}
        title={isZh ? '按行查看提交人' : 'Annotate with Git Blame'} aria-pressed={state.blame}>
        <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" aria-hidden><circle cx="4" cy="4.5" r="1.6" /><path d="M7.5 4.5h6M7.5 8h6M7.5 11.5h6" /><circle cx="4" cy="11.5" r="1.6" /></svg>
      </button>
      <button type="button" className={`sfc-vhead__icon${state.history ? ' is-on' : ''}`} onClick={() => fire('history')}
        title={isZh ? '查看历史提交' : 'Show History'} aria-pressed={state.history}>
        <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M2.5 8a5.5 5.5 0 1 0 1.6-3.9" /><path d="M2.5 2.5v2.4h2.4" /><path d="M8 5v3.2l2 1.3" /></svg>
      </button>
    </>
  );
};
