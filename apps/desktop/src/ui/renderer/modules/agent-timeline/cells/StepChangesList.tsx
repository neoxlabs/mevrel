/**
 * 外部成员这一步改了哪些文件 (E-05): 跟「本轮改动」同一种行 —— 状态点 · 文件名 · +/- · 悬停出「退回」。
 * 退回只动那一个文件, 在它的隔离分支上补提交; 列表以主进程返回的为准 (不乐观删行)。
 */

import React, { useCallback, useEffect, useState } from 'react';
import { useI18n } from '../../../hooks/useI18n';
import './step-changes.css';

type FileChange = { file: string; added: number; removed: number; status: 'added' | 'modified' | 'deleted' | 'binary' };
type Res = { ok: true; files: FileChange[] } | { ok: false; error: string };
type Api = { directorStepChanges?: (r: { worktree: string; revert?: string }) => Promise<Res> };
const api = () => (window as unknown as { neox?: Api }).neox;

export const StepChangesList: React.FC<{ worktree: string }> = ({ worktree }) => {
  const { isZh } = useI18n();
  const [files, setFiles] = useState<FileChange[] | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState('');

  const apply = (r: Res | undefined) => {
    if (!r) return;
    if (r.ok) { setFiles(r.files); setErr(''); } else setErr(r.error);
  };
  useEffect(() => {
    let live = true;
    api()?.directorStepChanges?.({ worktree }).then((r) => { if (live) apply(r); }).catch(() => { if (live) setErr(isZh ? '读不到改动' : 'Could not read changes'); });
    return () => { live = false; };
  }, [worktree, isZh]);

  const revert = useCallback(async (file: string) => {
    setBusy(file);
    try { apply(await api()?.directorStepChanges?.({ worktree, revert: file })); }
    finally { setBusy(''); }
  }, [worktree]);

  if (err) return <div className="atl-stepfiles__err">{err}</div>;
  if (!files) return <div className="atl-stepfiles is-loading" aria-busy="true"><i /><i /></div>;
  if (!files.length) return <div className="atl-stepfiles__empty">{isZh ? '改动都退回了' : 'All changes reverted'}</div>;
  return (
    <ul className="atl-stepfiles">
      {files.map((f, i) => {
        const slash = f.file.lastIndexOf('/');
        return (
          <li key={f.file} className={`atl-stepfiles__row is-${f.status}`} title={f.file} style={{ animationDelay: `${Math.min(i, 12) * 25}ms` }}>
            <i className="atl-stepfiles__dot" aria-hidden />
            <span className="atl-stepfiles__name">{f.file.slice(slash + 1)}</span>
            {slash > 0 && <span className="atl-stepfiles__dir">{f.file.slice(0, slash)}</span>}
            <span className="atl-stepfiles__stat">
              {f.status === 'binary' ? (isZh ? '二进制' : 'binary') : <>{f.added ? <b>+{f.added}</b> : null}{f.removed ? <em>−{f.removed}</em> : null}</>}
            </span>
            <button type="button" className="atl-stepfiles__revert" disabled={!!busy} onClick={() => void revert(f.file)}>
              {busy === f.file ? '…' : (isZh ? '退回' : 'Revert')}
            </button>
          </li>
        );
      })}
    </ul>
  );
};
