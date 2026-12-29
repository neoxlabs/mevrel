/**
 * 提交卡 (12-06): Agent 用 shell 跑了 git commit, 时间线原来只有一行「运行 2 条命令」, 提了什么、哈希、改了多少
 * 全埋在回复正文里。从命令输出认出提交 (`[main 33d80e6] 说明` + `3 files changed, 70 insertions(+), 6 deletions(-)`),
 * 在那组步骤下面摆一张卡: 提交说明 · 分支 哈希 · 文件数 +N −M, 右边「查看」(Git 历史) /「推送」。
 * 只认真实输出, 认不出就不出卡 (不猜)。
 */
import React, { useEffect, useState } from 'react';
import type { Row } from '../timelineRows';
import { rowStepLegacyStep } from '../timelineRows';
import { useNeoxRuntimeOptional } from '../../../app/NeoxRuntimeContext';
import { dispatchHint, dispatchOpFailed } from '../../../components/notifyEvents';

export interface CommitInfo {
  branch: string;
  hash: string;
  message: string;
  files?: number;
  add?: number;
  del?: number;
}

const HEAD_RE = /^\[([^\s\]]+)(?: \(root-commit\))? ([0-9a-f]{7,40})\] (.+)$/m;
const STAT_RE = /(\d+) files? changed(?:, (\d+) insertions?\(\+\))?(?:, (\d+) deletions?\(-\))?/;

export function parseCommitOutput(output: string | undefined): CommitInfo | null {
  if (!output) return null;
  const m = HEAD_RE.exec(output);
  if (!m) return null;
  const s = STAT_RE.exec(output);
  return {
    branch: m[1]!,
    hash: m[2]!.slice(0, 7),
    message: m[3]!.trim(),
    files: s ? Number(s[1]) : undefined,
    add: s?.[2] ? Number(s[2]) : 0,
    del: s?.[3] ? Number(s[3]) : 0,
  };
}

/** 这一段活动里成功的提交 (按出现顺序, 同一哈希只算一次) */
export function commitsInActivity(activity: Extract<Row, { kind: 'activity' }>): CommitInfo[] {
  return commitsInRows(activity.rows);
}

/** 一串行里 (整轮折叠时用) 成功的提交 */
export function commitsInRows(rows: Row[]): CommitInfo[] {
  const out: CommitInfo[] = [];
  const seen = new Set<string>();
  const visit = (step: Parameters<typeof rowStepLegacyStep>[0]) => {
    /* 新时间线的步骤是 HistoryCell (命令 / 输出在 cell 和 legacyContent 上), 老的在 legacy step.content 上 */
    type Term = { type?: string; kind?: string; output?: string; exitCode?: number; command?: string };
    const s = step as { legacyContent?: Term; cell?: Term };
    const lc = s.legacyContent ?? (rowStepLegacyStep(step).content as Term | undefined);
    const isShell = lc?.type === 'terminal' || s.cell?.kind === 'exec';
    if (!isShell) return;
    const command = lc?.command ?? s.cell?.command;
    const output = lc?.output || s.cell?.output;
    const exitCode = lc?.exitCode ?? s.cell?.exitCode;
    if (typeof exitCode === 'number' && exitCode !== 0) return;
    if (command && !/\bgit\b[^\n]*\bcommit\b/.test(command)) return;
    const info = parseCommitOutput(output);
    if (info && !seen.has(info.hash)) { seen.add(info.hash); out.push(info); }
  };
  const walk = (rows: Row[]) => {
    for (const r of rows) {
      if (r.kind === 'single') visit(r.step);
      else if (r.kind === 'group' || r.kind === 'cluster') r.items.forEach(visit);
      else if (r.kind === 'activity' || r.kind === 'turn_fold') walk(r.rows);
    }
  };
  walk(rows);
  return out;
}

const CommitGlyph = () => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden>
    <circle cx="12" cy="12" r="3.6" /><line x1="2.5" y1="12" x2="8.4" y2="12" /><line x1="15.6" y1="12" x2="21.5" y2="12" />
  </svg>
);

export const GitCommitCard: React.FC<{ info: CommitInfo; isZh: boolean }> = ({ info, isZh }) => {
  const runtime = useNeoxRuntimeOptional();
  const workspacePath = runtime?.workspacePath;
  const [pushing, setPushing] = useState<'idle' | 'busy' | 'done'>('idle');
  /* 没有远程仓库就不摆「推送」(点了只会报错) */
  const [hasRemote, setHasRemote] = useState(false);
  useEffect(() => {
    if (!workspacePath) return;
    let alive = true;
    void (async () => {
      try {
        const r: unknown = await (window as any).neox?.gitRemoteList?.(workspacePath);
        if (alive) setHasRemote(Array.isArray(r) && r.length > 0);
      } catch {
        /* 后台探测, 不是用户操作: 取不到就当没有远程, 不摆「推送」 */
      }
    })();
    return () => { alive = false; };
  }, [workspacePath]);
  const openHistory = () => {
    window.dispatchEvent(new CustomEvent('neox:open-surface', {
      detail: { kind: 'git', title: isZh ? '改动' : 'Changes', source: { type: 'inline', content: '', mime: 'text/plain' }, metadata: { singleton: true }, byUser: true },
    }));
    /* Git 面板可能刚挂上 —— 等它挂好再告诉它点开哪条 (GitCard 监听); 已经开着的话两次都收到也无妨 */
    const tell = () => window.dispatchEvent(new CustomEvent('neox:git-show-commit', { detail: info.hash }));
    requestAnimationFrame(tell);
    window.setTimeout(tell, 300);
  };
  const push = async () => {
    if (!workspacePath || pushing === 'busy') return;
    setPushing('busy');
    try {
      const r = await (window as any).neox?.gitPush?.(workspacePath);
      if (r && r.success === false) throw new Error(r.error || (isZh ? '推送没成功' : 'Push failed'));
      setPushing('done');
      dispatchHint(isZh ? `已推送到 ${info.branch}` : `Pushed to ${info.branch}`, 'success');
    } catch (e: any) {
      setPushing('idle');
      dispatchOpFailed({ op: isZh ? '推送' : 'Push', message: String(e?.message ?? e) });
    }
  };
  return (
    <div className="atl-commit">
      <span className="atl-commit__ic"><CommitGlyph /></span>
      <span className="atl-commit__msg" title={info.message}>{info.message}</span>
      <span className="atl-commit__meta">
        <span className="atl-commit__hash" title={isZh ? `分支 ${info.branch}` : `Branch ${info.branch}`}>{info.branch} · {info.hash}</span>
        {typeof info.files === 'number' && (
          <span className="atl-commit__stat">
            {isZh ? `${info.files} 个文件` : `${info.files} file${info.files === 1 ? '' : 's'}`}
            {!!info.add && <i className="is-add">+{info.add}</i>}
            {!!info.del && <i className="is-del">−{info.del}</i>}
          </span>
        )}
      </span>
      <span className="atl-commit__acts">
        <button type="button" className="atl-commit__btn" onClick={openHistory}>{isZh ? '查看' : 'View'}</button>
        {hasRemote && (
          <button type="button" className="atl-commit__btn" onClick={() => void push()} disabled={pushing !== 'idle' || !workspacePath}>
            {pushing === 'done' ? (isZh ? '已推送' : 'Pushed') : pushing === 'busy' ? <span className="neox-text-shimmer">{isZh ? '推送中…' : 'Pushing…'}</span> : (isZh ? '推送' : 'Push')}
          </button>
        )}
      </span>
    </div>
  );
};
