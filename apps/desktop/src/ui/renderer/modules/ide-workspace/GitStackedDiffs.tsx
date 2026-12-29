/**
 * 连续看改动 (Codex Desktop Parity):
 *   · 4-Scope 切换: 全部未提交 (All) / 已暂存 (Staged) / 未暂存 (Unstaged) / 对比主干 (vs Base)
 *   · Hunk 快捷键跳转 ([ / ] 或工具栏按钮)
 *   · Diff 行内评审批注 (+ 按钮留评 → 一键汇总发给 Agent 逐条修复)
 *   · 一键发起结构化 AI 审查 (/review)
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { pickFileIcon } from '../../components/FileTypeIcons';
import { shortDir } from './gitPathFormat';
import { DiffBody } from './DiffLines';
import { computeCommitDiff, type CommitDiff } from './commitLineDiff';
import {
  buildDesktopReviewPrompt,
  dispatchComposerReviewPrompt,
  formatInlineReviewPrompt,
  type DiffScope,
  type InlineDiffComment,
} from './inlineDiffReview';
import './inline-diff-review.css';

/** 改动页看法记在本机的键 / 切换事件 (detail = 'stacked' | 'list') */
export const GIT_VIEW_KEY = 'neox:git-changes-view';
export const GIT_VIEW_EVENT = 'neox:git-changes-view';

export interface StackedFile {
  path: string;
  area: 'staged' | 'unstaged' | 'untracked' | 'conflict';
  indexStatus?: string;
  worktreeStatus?: string;
}

/** 两侧加起来超过这么大就不在连续页里铺 (单独打开看) */
const MAX_BYTES = 400_000;

type Loaded = { diff: CommitDiff } | { tooBig: true };

async function loadFile(
  workspacePath: string,
  f: StackedFile,
  toAbs: (p: string) => string,
  scope: DiffScope,
): Promise<Loaded> {
  const api = (window as any).neox;
  let orig = '';
  let cur = '';
  if (scope === 'base') {
    for (const ref of ['origin/main', 'main', 'origin/master', 'master', 'HEAD~1']) {
      try {
        const content = await api.gitFileAtCommit(workspacePath, ref, f.path);
        if (typeof content === 'string') { orig = content; break; }
      } catch { /* try next base ref */ }
    }
  } else if (scope === 'unstaged') {
    // Index (staged) vs working tree
    if (f.area !== 'untracked') {
      try { orig = (await api.gitFileAtCommit(workspacePath, ':0', f.path)) ?? ''; } catch {
        try { orig = (await api.gitFileAtCommit(workspacePath, 'HEAD', f.path)) ?? ''; } catch { orig = ''; }
      }
    }
  } else if (f.area !== 'untracked') {
    try { orig = (await api.gitFileAtCommit(workspacePath, 'HEAD', f.path)) ?? ''; } catch { orig = ''; }
  }

  if (scope === 'staged') {
    try { cur = (await api.gitFileAtCommit(workspacePath, ':0', f.path)) ?? ''; } catch {
      try {
        const r = await api.readFile(toAbs(f.path));
        cur = typeof r === 'string' ? r : (r?.content ?? '');
      } catch { cur = ''; }
    }
  } else {
    try {
      const r = await api.readFile(toAbs(f.path));
      cur = typeof r === 'string' ? r : (r?.content ?? '');
    } catch { cur = ''; }
  }
  if (orig.length + cur.length > MAX_BYTES) return { tooBig: true };
  return { diff: computeCommitDiff(orig.replace(/^\uFEFF/, ''), cur.replace(/^\uFEFF/, '')) };
}

const FileSection: React.FC<{
  file: StackedFile;
  data: Loaded | undefined;
  isZh: boolean;
  onOpen: (f: StackedFile) => void;
  comments: InlineDiffComment[];
  onAddComment: (draft: { path: string; side: 'old' | 'new'; lineNo: number; lineText: string; body: string }) => void;
  onDeleteComment: (id: string) => void;
}> = ({ file, data, isZh, onOpen, comments, onAddComment, onDeleteComment }) => {
  const [open, setOpen] = useState(true);
  const name = file.path.split('/').pop() || file.path;
  const dir = shortDir(file.path.split('/').slice(0, -1));
  const diff = data && 'diff' in data ? data.diff : null;
  return (
    <section className={`gsd__file${open ? '' : ' is-folded'}`}>
      <header className="gsd__head" onClick={() => setOpen((v) => !v)}>
        <svg className={`gsd__chev${open ? ' is-open' : ''}`} width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="m9 6 6 6-6 6" />
        </svg>
        <span className="gsd__ficon" aria-hidden>{pickFileIcon(file.path, 14)}</span>
        <span className="gsd__name" title={file.path}>{name}</span>
        {dir && <span className="gsd__dir">{dir}</span>}
        <span className="gsd__stat">
          {diff && diff.add > 0 && <span className="gsd__add">+{diff.add}</span>}
          {diff && diff.del > 0 && <span className="gsd__del">−{diff.del}</span>}
        </span>
        <button type="button" className="gsd__open" onClick={(e) => { e.stopPropagation(); onOpen(file); }}
          title={isZh ? '单独打开这个文件的对比' : 'Open this diff'} aria-label={isZh ? '打开' : 'Open'}>
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M14 4h6v6" /><path d="M20 4 11 13" /><path d="M19 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h5" />
          </svg>
        </button>
      </header>
      {open && (
        <div className="gsd__body">
          {data && 'tooBig' in data
            ? <div className="gcd__diff-hint">{isZh ? '文件太大, 单独打开看' : 'Too large — open it on its own'}</div>
            : <DiffBody
                diff={diff}
                loading={!data}
                path={file.path}
                status={file.area === 'untracked' ? 'A' : (file.area === 'staged' ? file.indexStatus : file.worktreeStatus)}
                comments={comments}
                onAddComment={onAddComment}
                onDeleteComment={onDeleteComment}
              />}
        </div>
      )}
    </section>
  );
};

export const GitStackedDiffs: React.FC<{
  workspacePath: string;
  files: StackedFile[];
  toAbs: (p: string) => string;
  onOpen: (f: StackedFile) => void;
  isZh: boolean;
  /** 改动有变 (git 状态刷新) 时换一个值, 重新读 */
  version?: unknown;
}> = ({ workspacePath, files, toAbs, onOpen, isZh, version }) => {
  const rootRef = useRef<HTMLDivElement>(null);
  const hunkIdxRef = useRef(-1);
  const [scope, setScope] = useState<DiffScope>('uncommitted');
  const [baseFiles, setBaseFiles] = useState<StackedFile[]>([]);
  const [data, setData] = useState<Record<string, Loaded>>({});
  const [comments, setComments] = useState<InlineDiffComment[]>([]);

  /* CX-052: vs Base 视角拉取分支相对基线的全部已提交 + 未提交文件，告别漏掉分支 commit 文件的 Bug */
  useEffect(() => {
    if (scope !== 'base') { setBaseFiles([]); return; }
    let alive = true;
    const api = (window as any).neox;
    if (typeof api?.worktreeDiff !== 'function') return;
    void api.worktreeDiff(workspacePath).then((res: { files?: Array<{ status: string; path: string }> } | null) => {
      if (!alive || !Array.isArray(res?.files)) return;
      setBaseFiles(res.files.map((item) => ({
        path: item.path,
        area: 'staged',
        indexStatus: item.status || 'M',
        worktreeStatus: item.status || 'M',
      })));
    }).catch(() => {});
    return () => { alive = false; };
  }, [scope, workspacePath, version]);

  const scopedFiles = useMemo(() => {
    const source = scope === 'base' && baseFiles.length > 0 ? [...files, ...baseFiles] : files;
    const filtered = source.filter((f) => {
      if (scope === 'staged') return f.area === 'staged';
      if (scope === 'unstaged') return f.area === 'unstaged' || f.area === 'untracked' || f.area === 'conflict';
      return true;
    });
    const seen = new Set<string>();
    return filtered.filter((f) => (seen.has(f.path) ? false : (seen.add(f.path), true)));
  }, [files, baseFiles, scope]);

  const key = scopedFiles.map((f) => f.path).join('\n');
  const load = useCallback(async () => {
    const out: Record<string, Loaded> = {};
    await Promise.all(scopedFiles.map(async (f) => { out[f.path] = await loadFile(workspacePath, f, toAbs, scope); }));
    setData(out);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspacePath, key, toAbs, scope]);
  useEffect(() => { void load(); }, [load, version]);

  const jumpHunk = useCallback((dir: 1 | -1) => {
    const el = rootRef.current;
    if (!el) return;
    const hunks = Array.from(el.querySelectorAll<HTMLElement>('[data-diff-hunk="1"]'));
    if (hunks.length === 0) return;
    const next = (hunkIdxRef.current + dir + hunks.length) % hunks.length;
    hunkIdxRef.current = next;
    hunks[next]?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const root = rootRef.current;
      if (!root || root.offsetParent === null) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || target?.isContentEditable) return;
      if (document.querySelector('[aria-modal="true"]')) return;
      if (!root.contains(document.activeElement) && !root.contains(target)) return;
      if (e.key === ']') { e.preventDefault(); jumpHunk(1); }
      else if (e.key === '[') { e.preventDefault(); jumpHunk(-1); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [jumpHunk]);

  const addComment = useCallback((draft: { path: string; side: 'old' | 'new'; lineNo: number; lineText: string; body: string }) => {
    setComments((prev) => [
      ...prev,
      { ...draft, id: `dc-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, createdAt: Date.now() },
    ]);
  }, []);

  const deleteComment = useCallback((id: string) => {
    setComments((prev) => prev.filter((c) => c.id !== id));
  }, []);

  const sendReviewComments = useCallback((send: boolean) => {
    const prompt = formatInlineReviewPrompt(comments, isZh);
    if (!prompt) return;
    dispatchComposerReviewPrompt(prompt, send);
    if (send) setComments([]);
  }, [comments, isZh]);

  const startAiReview = useCallback(() => {
    dispatchComposerReviewPrompt(buildDesktopReviewPrompt(scope, isZh), true);
  }, [scope, isZh]);

  const scopes: Array<{ id: DiffScope; label: string }> = [
    { id: 'uncommitted', label: isZh ? '未提交' : 'Uncommitted' },
    { id: 'staged', label: isZh ? '已暂存' : 'Staged' },
    { id: 'unstaged', label: isZh ? '工作区' : 'Unstaged' },
    { id: 'base', label: isZh ? '对比主干' : 'vs Base' },
  ];

  return (
    <div className="gsd" ref={rootRef} tabIndex={0} style={{ outline: 'none' }}>
      <div className="gsd__toolbar">
        <div className="gsd__scopes" role="tablist" aria-label={isZh ? '差异范围' : 'Diff scope'}>
          {scopes.map((s) => (
            <button
              key={s.id}
              type="button"
              role="tab"
              aria-selected={scope === s.id}
              className={`gsd__scope-btn${scope === s.id ? ' is-active' : ''}`}
              onClick={() => setScope(s.id)}
            >
              {s.label}
            </button>
          ))}
        </div>
        <div className="gsd__actions">
          <button type="button" className="gsd__act-btn" onClick={() => jumpHunk(-1)} title={isZh ? '上一处改动 ([)' : 'Previous hunk ([)'}>↑</button>
          <button type="button" className="gsd__act-btn" onClick={() => jumpHunk(1)} title={isZh ? '下一处改动 (])' : 'Next hunk (])'}>↓</button>
          <button type="button" className="gsd__act-btn" onClick={startAiReview} title={isZh ? '用 AI 严格审查当前范围改动' : 'Run structured AI code review'}>
            {isZh ? 'AI 审查' : 'AI Review'}
          </button>
        </div>
      </div>

      {scopedFiles.length === 0 ? (
        <div className="gsd__empty">{isZh ? '当前范围没有改动' : 'No changes in this scope'}</div>
      ) : (
        scopedFiles.map((f) => (
          <FileSection
            key={`${scope}:${f.path}`}
            file={f}
            data={data[f.path]}
            isZh={isZh}
            onOpen={onOpen}
            comments={comments.filter((c) => c.path === f.path)}
            onAddComment={addComment}
            onDeleteComment={deleteComment}
          />
        ))
      )}

      {comments.length > 0 && (
        <div className="gsd__review-tray">
          <span>{isZh ? `已添加 ${comments.length} 条行内评审批注` : `${comments.length} inline review comment(s)`}</span>
          <div className="gsd__actions">
            <button type="button" className="gsd__act-btn" onClick={() => setComments([])}>{isZh ? '清空' : 'Clear'}</button>
            <button type="button" className="gsd__act-btn" onClick={() => sendReviewComments(false)}>{isZh ? '填入输入框' : 'Fill prompt'}</button>
            <button type="button" className="gsd__act-btn gsd__act-btn--primary" onClick={() => sendReviewComments(true)}>{isZh ? '发给 Agent 修复' : 'Send to Agent'}</button>
          </div>
        </div>
      )}
    </div>
  );
};
