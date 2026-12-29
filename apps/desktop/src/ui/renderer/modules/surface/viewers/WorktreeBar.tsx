/**
 * WorktreeBar — Codex-grade Git Worktree Switcher, Sync, Diff & Merge Control (Wave 7 · CX-003 ~ CX-012)
 *
 * Connects directly to Wave 3's Electron main worktree IPCs:
 *   worktreeList / worktreeCreate / worktreeSync / worktreeDiff / worktreeApply / worktreeRemove
 */

import React, { useCallback, useEffect, useState } from 'react';
import { dispatchHint, dispatchOpFailed } from '../../../components/notifyEvents';
import { confirmAsync } from '../../../components/confirmEvents';

interface WorktreeItem {
  path: string;
  branch: string;
  head: string;
  isMain?: boolean;
  bare?: boolean;
}

interface Props {
  workspacePath: string;
  zh: boolean;
}

export const WorktreeBar: React.FC<Props> = ({ workspacePath, zh }) => {
  const api = (window as any).neox;
  const [items, setItems] = useState<WorktreeItem[]>([]);
  const [expanded, setExpanded] = useState(false);
  const [creating, setCreating] = useState(false);
  const [branchName, setBranchName] = useState('');
  const [busyPath, setBusyPath] = useState<string | null>(null);
  const [diffPreview, setDiffPreview] = useState<{ branch: string; stat: string; files: string[] } | null>(null);

  const load = useCallback(async () => {
    if (!workspacePath || typeof api?.worktreeList !== 'function') return;
    try {
      const res = await api.worktreeList(workspacePath);
      const list = Array.isArray(res?.worktrees) ? res.worktrees : Array.isArray(res) ? res : [];
      setItems(list);
    } catch { /* non-git repo */ }
  }, [api, workspacePath]);

  useEffect(() => {
    void load();
  }, [load]);

  if (typeof api?.worktreeList !== 'function' || items.length === 0) return null;

  const extraCount = Math.max(0, items.length - 1);

  const handleCreate = async () => {
    const clean = branchName.trim().replace(/\s+/g, '-');
    if (!clean) return;
    setBusyPath('__create__');
    try {
      const res = await api.worktreeCreate(workspacePath, { branch: clean });
      if (res?.ok === false) throw new Error(res.error || 'Create failed');
      setBranchName('');
      setCreating(false);
      dispatchHint(zh ? `已创建隔离 Worktree 分支 ${clean}` : `Created isolated worktree ${clean}`, 'success');
      await load();
    } catch (err: any) {
      dispatchOpFailed({ op: zh ? '创建 Worktree' : 'Create worktree', message: err?.message ?? String(err) });
    } finally {
      setBusyPath(null);
    }
  };

  const handleSync = async (wt: WorktreeItem) => {
    setBusyPath(wt.path);
    try {
      const res = await api.worktreeSync(wt.path);
      if (res?.ok === false) throw new Error(res.error || 'Sync failed');
      dispatchHint(zh ? `已同步主分支最新提交至 ${wt.branch}` : `Synced ${wt.branch} from base`, 'success');
      await load();
    } catch (err: any) {
      dispatchOpFailed({ op: zh ? '同步 Worktree' : 'Sync worktree', message: err?.message ?? String(err) });
    } finally {
      setBusyPath(null);
    }
  };

  const handleDiff = async (wt: WorktreeItem) => {
    setBusyPath(wt.path);
    try {
      const res = await api.worktreeDiff(wt.path);
      const files = Array.isArray(res?.files) ? res.files : [];
      const stat = String(res?.stat || res?.summary || (files.length ? `${files.length} changed file(s)` : zh ? '相对主分支无改动' : 'No diff vs base'));
      setDiffPreview({ branch: wt.branch, stat, files });
    } catch (err: any) {
      dispatchOpFailed({ op: zh ? '查看 Worktree Diff' : 'Diff worktree', message: err?.message ?? String(err) });
    } finally {
      setBusyPath(null);
    }
  };

  const handleApply = async (wt: WorktreeItem) => {
    setBusyPath(wt.path);
    try {
      const res = await api.worktreeApply(wt.path, workspacePath);
      if (res?.ok === false) throw new Error(res.error || 'Apply failed');
      dispatchHint(zh ? `已将 ${wt.branch} 的改动应用回主工作区` : `Applied ${wt.branch} changes to main workspace`, 'success');
      await load();
    } catch (err: any) {
      dispatchOpFailed({ op: zh ? '应用 Worktree 改动' : 'Apply worktree', message: err?.message ?? String(err) });
    } finally {
      setBusyPath(null);
    }
  };

  const handleRemove = async (wt: WorktreeItem) => {
    const ok = await confirmAsync({
      title: zh ? '移除 Worktree' : 'Remove worktree',
      message: zh
        ? `确定要强制移除 Worktree「${wt.branch || wt.path}」吗？未提交的改动将会丢失。`
        : `Force-remove worktree “${wt.branch || wt.path}”? Uncommitted changes inside it will be lost.`,
      confirmLabel: zh ? '确认移除' : 'Remove',
      cancelLabel: zh ? '取消' : 'Cancel',
      variant: 'danger',
    });
    if (!ok) return;
    setBusyPath(wt.path);
    try {
      const res = await api.worktreeRemove(wt.path, { force: true });
      if (res?.ok === false) throw new Error(res.error || 'Remove failed');
      dispatchHint(zh ? `已移除 Worktree ${wt.branch}` : `Removed worktree ${wt.branch}`, 'info');
      if (diffPreview?.branch === wt.branch) setDiffPreview(null);
      await load();
    } catch (err: any) {
      dispatchOpFailed({ op: zh ? '移除 Worktree' : 'Remove worktree', message: err?.message ?? String(err) });
    } finally {
      setBusyPath(null);
    }
  };

  return (
    <div
      className="nx-wt-bar"
      style={{
        flex: '0 0 auto',
        alignSelf: 'stretch',
        padding: '8px 12px',
        borderBottom: '1px solid var(--neox-line-subtle)',
        background: 'color-mix(in srgb, var(--neox-fg-primary) 2.5%, transparent)',
        fontSize: 12,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            border: 0,
            background: 'transparent',
            color: 'var(--neox-fg-primary)',
            fontSize: 12,
            fontWeight: 560,
            cursor: 'pointer',
            padding: 0,
          }}
        >
          <span aria-hidden="true" style={{ display: 'inline-flex', alignItems: 'center', color: 'var(--neox-fg-muted)' }}>
            <svg width="13.5" height="13.5" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="5" cy="3.5" r="1.5" />
              <circle cx="5" cy="12.5" r="1.5" />
              <circle cx="11.5" cy="7.5" r="1.5" />
              <path d="M5 5v6M5 5.2C5 6.8 6.8 7.5 10 7.5" />
            </svg>
          </span>
          <span>
            {zh ? `Worktree 隔离分支 (${items.length})` : `Worktrees (${items.length})`}
          </span>
          {extraCount > 0 && (
            <span
              style={{
                fontSize: 10.5,
                padding: '1px 6px',
                borderRadius: 999,
                background: 'color-mix(in srgb, var(--neox-fg-primary) 8%, transparent)',
                color: 'var(--neox-fg-secondary)',
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              +{extraCount}
            </span>
          )}
          <svg
            width="11"
            height="11"
            viewBox="0 0 12 12"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
            style={{
              opacity: 0.55,
              transform: expanded ? 'rotate(90deg)' : 'rotate(0deg)',
              transition: 'transform 150ms ease',
            }}
          >
            <path d="M4.5 2.75 7.75 6 4.5 9.25" />
          </svg>
        </button>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <button
            type="button"
            className="nx-btn nx-btn--xs"
            onClick={() => { setExpanded(true); setCreating((v) => !v); }}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              height: 24,
              padding: '0 9px',
              borderRadius: 999,
              border: '1px solid var(--neox-line-subtle)',
              background: 'var(--neox-bg-card)',
              color: 'var(--neox-fg-secondary)',
              fontSize: 11.5,
              fontWeight: 500,
              cursor: 'pointer',
            }}
          >
            <svg width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
              <path d="M6 2.25v7.5M2.25 6h7.5" />
            </svg>
            <span>{zh ? '新建 Worktree' : 'New Worktree'}</span>
          </button>
        </div>
      </div>

      {expanded && (
        <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 6 }}>
          {creating && (
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <input
                value={branchName}
                onChange={(e) => setBranchName(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) void handleCreate(); }}
                placeholder={zh ? '输入分支名，例如 feat-fast-search' : 'Branch name, e.g. feat-fast-search'}
                style={{
                  flex: 1,
                  height: 28,
                  padding: '0 10px',
                  borderRadius: 8,
                  border: '1px solid var(--neox-line-subtle)',
                  background: 'var(--neox-bg-card)',
                  color: 'var(--neox-fg-primary)',
                  fontSize: 12,
                }}
              />
              <button
                type="button"
                disabled={busyPath === '__create__' || !branchName.trim()}
                onClick={() => { void handleCreate(); }}
                style={{
                  height: 28,
                  padding: '0 11px',
                  borderRadius: 999,
                  border: 0,
                  background: 'var(--neox-fg-primary)',
                  color: 'var(--neox-bg-card)',
                  fontSize: 11.5,
                  fontWeight: 500,
                  cursor: 'pointer',
                }}
              >
                {zh ? '创建' : 'Create'}
              </button>
            </div>
          )}

          {items.map((wt, idx) => {
            const isMain = wt.isMain || idx === 0;
            const busy = busyPath === wt.path;
            return (
              <div
                key={wt.path}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  padding: '6px 8px',
                  borderRadius: 8,
                  background: 'var(--neox-bg-card)',
                  border: '1px solid var(--neox-line-subtle)',
                }}
              >
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ fontWeight: 560, color: 'var(--neox-fg-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {wt.branch || '(detached)'}
                    {isMain && <span style={{ marginLeft: 6, fontSize: 10.5, opacity: 0.6 }}>{zh ? '主工作区' : 'main'}</span>}
                  </div>
                  <div
                    title={wt.path}
                    style={{ fontSize: 11, color: 'var(--neox-fg-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                  >
                    {wt.path.replace(/^\/Users\/[^/]+/, '~')}
                  </div>
                </div>
                {!isMain && (
                  <div style={{ display: 'flex', gap: 4, flexShrink: 0 }}>
                    <button type="button" disabled={busy} onClick={() => { void handleDiff(wt); }} style={miniBtnStyle}>{zh ? 'Diff' : 'Diff'}</button>
                    <button type="button" disabled={busy} onClick={() => { void handleSync(wt); }} style={miniBtnStyle}>{zh ? '同步' : 'Sync'}</button>
                    <button type="button" disabled={busy} onClick={() => { void handleApply(wt); }} style={{ ...miniBtnStyle, color: 'var(--clay-blue, #2f6bff)' }}>{zh ? '合入' : 'Apply'}</button>
                    <button type="button" disabled={busy} onClick={() => { void handleRemove(wt); }} style={{ ...miniBtnStyle, color: '#dc2626' }}>{zh ? '移除' : 'Remove'}</button>
                  </div>
                )}
              </div>
            );
          })}

          {diffPreview && (
            <div style={{ padding: '6px 8px', borderRadius: 8, background: 'color-mix(in srgb, var(--neox-fg-primary) 4%, transparent)', fontSize: 11.5 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 560 }}>
                <span>{diffPreview.branch} vs Base</span>
                <button type="button" onClick={() => setDiffPreview(null)} style={{ border: 0, background: 'transparent', cursor: 'pointer', color: 'var(--neox-fg-muted)' }}>×</button>
              </div>
              <div style={{ color: 'var(--neox-fg-muted)', marginTop: 2 }}>{diffPreview.stat}</div>
              {diffPreview.files.slice(0, 8).map((f) => (
                <div key={f} style={{ fontFamily: 'ui-monospace, monospace', fontSize: 11, opacity: 0.85 }}>{f}</div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

const miniBtnStyle: React.CSSProperties = {
  height: 22,
  padding: '0 7px',
  borderRadius: 6,
  border: '1px solid var(--neox-line-subtle)',
  background: 'transparent',
  color: 'var(--neox-fg-secondary)',
  fontSize: 11,
  cursor: 'pointer',
};

export default WorktreeBar;
