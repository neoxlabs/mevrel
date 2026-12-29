/**
 * Inline Diff Review Comments + 4-Scope Diff Helpers (Codex Desktop Parity)
 *
 * 允许用户在任意 diff 行上直接点 `+` 留评审批注 (file:line + 代码行上下文),
 * 汇总后一键填入输入框或直接发给 Agent 按批注逐条修复; 同时支持一键发起结构化 AI 审查。
 */

export type DiffScope = 'uncommitted' | 'staged' | 'unstaged' | 'base';

export interface InlineDiffComment {
  id: string;
  path: string;
  side: 'old' | 'new';
  lineNo: number;
  lineText: string;
  body: string;
  createdAt: number;
}

export function formatInlineReviewPrompt(comments: InlineDiffComment[], isZh: boolean): string {
  if (comments.length === 0) return '';
  const header = isZh
    ? `请按以下 ${comments.length} 条 Diff 行内评审批注逐条修改代码，修完后跑相关检查确认通过：`
    : `Please address these ${comments.length} inline diff review comment(s) and verify with tests/checks:`;
  const items = comments.map((c, idx) => {
    const loc = `${c.path}:${c.lineNo}${c.side === 'old' ? ' (old)' : ''}`;
    const snippet = c.lineText.trim().slice(0, 120);
    return `${idx + 1}. \`${loc}\`${snippet ? `\n   > \`${snippet}\`` : ''}\n   ${c.body.trim()}`;
  });
  return `${header}\n\n${items.join('\n\n')}`;
}

export function buildDesktopReviewPrompt(scope: DiffScope, isZh: boolean, baseBranch = 'main'): string {
  const scopeLabel =
    scope === 'staged'
      ? (isZh ? '已暂存改动 (`git diff --staged`)' : 'staged changes (`git diff --staged`)')
      : scope === 'unstaged'
        ? (isZh ? '未暂存工作区改动 (`git diff`)' : 'unstaged working tree changes (`git diff`)')
        : scope === 'base'
          ? (isZh ? `相对主干分支的改动 (\`git diff ${baseBranch}...HEAD\`)` : `changes vs ${baseBranch} (\`git diff ${baseBranch}...HEAD\`)`)
          : (isZh ? '全部未提交改动 (`git status` 与 `git diff HEAD`)' : 'all uncommitted changes (`git status` and `git diff HEAD`)');

  if (isZh) {
    return [
      `请严格审查当前仓库的${scopeLabel}：`,
      '1. 先阅读改动文件的完整上下文，重点找真实 Bug、回归风险、并发/边界条件、安全与性能退化，忽略琐碎格式细节。',
      '2. 按严重级别分组：[P0 阻塞] / [P1 高危] / [P2 中等] / [P3 建议]，每条给精确 `文件:行号`、触发场景和最小修复方案。',
      '3. 先只输出审查报告与是否可合并结论，不要直接改文件。',
    ].join('\n');
  }
  return [
    `Perform a strict code review of ${scopeLabel}:`,
    '1. Read surrounding context in modified files; focus on real bugs, regressions, edge cases, security and perf issues rather than style nits.',
    '2. Group findings by severity: [P0 Blocker], [P1 High], [P2 Medium], [P3 Nit] with exact `file:line`, failure mode, and minimal fix.',
    '3. Do not modify files yet — report findings and a clear ship/no-ship verdict.',
  ].join('\n');
}

export function dispatchComposerReviewPrompt(text: string, send: boolean): void {
  if (!text.trim() || typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent('neox:show-chat'));
  window.dispatchEvent(new CustomEvent('neox:composer-fill', {
    detail: send ? { text, send: true } : { text, focus: true },
  }));
}
