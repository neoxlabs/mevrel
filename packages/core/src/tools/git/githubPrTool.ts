
import type { Tool } from '@mevrel/kernel/types/index.js';
import { ToolCategory } from '@mevrel/kernel/types/permissions.js';
import { createContextualResult } from '@mevrel/kernel/core/types/toolResult.js';

type RunCommandResult = {
  exitCode: number;
  stdout: string;
  stderr: string;
  error?: string;
};

type RunCommandFn = (
  command: string,
  args: string[],
  cwd: string,
  options?: { signal?: AbortSignal; timeoutMs?: number },
) => Promise<RunCommandResult>;

type GetGitRepoRootFn = (
  cwd: string,
  signal?: AbortSignal,
) => Promise<{ repoRoot?: string | null; error?: string }>;

export interface CreateGithubPrToolDeps {
  resolveWorkspacePath: (requestedPath?: string) => string;
  getGitRepoRoot: GetGitRepoRootFn;
  runCommand: RunCommandFn;
}

const MAX_LOG_CHARS = 18_000;

function clipTail(s: string, max = MAX_LOG_CHARS): string {
  if (s.length <= max) return s;
  return `… [truncated ${s.length - max} leading chars]\n` + s.slice(s.length - max);
}

export function createGithubPrTool({
  resolveWorkspacePath,
  getGitRepoRoot,
  runCommand,
}: CreateGithubPrToolDeps): Tool {
  return {
    name: 'github_pr',
    description:
      'GitHub Pull Request & CI workflow powered by `gh` CLI. ' +
      'Actions: "status" (PRs for current repo/branch), "view" (PR details), "diff" (PR unified diff), ' +
      '"create" (create PR with title/body/base/draft), "comments" (pull PR review & inline comments), ' +
      '"comment" (post comment on PR), "review" (approve/request-changes/comment review), ' +
      '"merge" (merge PR with squash/rebase/merge), "checks" (CI statuses), "failed_logs" (failing CI logs).',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['status', 'view', 'diff', 'create', 'comments', 'comment', 'review', 'merge', 'checks', 'failed_logs'],
          description: 'GitHub PR / CI action',
        },
        pr: {
          type: 'string',
          description: 'PR number or URL (omit to use current branch PR)',
        },
        title: { type: 'string', description: 'PR title (for create)' },
        body: { type: 'string', description: 'PR description or comment/review body' },
        base: { type: 'string', description: 'Base branch (for create, e.g. main)' },
        draft: { type: 'boolean', description: 'Create as draft PR (for create)' },
        event: {
          type: 'string',
          enum: ['approve', 'request-changes', 'comment'],
          description: 'Review verdict (for review action)',
        },
        method: {
          type: 'string',
          enum: ['squash', 'rebase', 'merge'],
          description: 'Merge strategy (for merge action, default squash)',
        },
        delete_branch: { type: 'boolean', description: 'Delete branch after merge (for merge action)' },
        run_id: { type: 'string', description: 'GitHub Actions run ID (optional for failed_logs)' },
        path: { type: 'string', description: 'Path inside git repo (default workspace root)' },
      },
      required: ['action'],
    },
    permission: {
      category: ToolCategory.EXECUTE,
      allowInAskMode: true,
    },
    async function(args: any) {
      const action = String(args?.action ?? '');
      const cwd = resolveWorkspacePath(args?.path ?? '.');
      const { repoRoot } = await getGitRepoRoot(cwd);
      if (!repoRoot) {
        return JSON.stringify(createContextualResult('github_pr', 'error', 'Not a git repository', `${cwd} is not inside a git repo.`, { error: 'not_a_git_repo', precondition: true }));
      }

      const ghCheck = await runCommand('gh', ['--version'], repoRoot, { timeoutMs: 5_000 });
      if (ghCheck.exitCode !== 0) {
        return JSON.stringify(createContextualResult(
          'github_pr',
          'error',
          'GitHub CLI (gh) not installed',
          'Install GitHub CLI (`brew install gh`) and run `gh auth login` to enable PR & CI automation.',
          { error: 'gh_not_installed', precondition: true },
        ));
      }

      const prRef = args?.pr ? String(args.pr).trim() : '';

      switch (action) {
        case 'status': {
          const r = await runCommand('gh', ['pr', 'status'], repoRoot, { timeoutMs: 20_000 });
          const out = [r.stdout, r.stderr].filter(Boolean).join('\n').trim();
          return JSON.stringify(createContextualResult('github_pr', r.exitCode === 0 ? 'success' : 'error', r.exitCode === 0 ? 'PR status ok' : 'PR status failed', out, r.exitCode === 0 ? undefined : { error: out }));
        }

        case 'view': {
          const cmdArgs = ['pr', 'view', ...(prRef ? [prRef] : []), '--json', 'number,title,state,url,headRefName,baseRefName,author,body,mergeable,reviewDecision,statusCheckRollup'];
          const r = await runCommand('gh', cmdArgs, repoRoot, { timeoutMs: 20_000 });
          const out = [r.stdout, r.stderr].filter(Boolean).join('\n').trim();
          return JSON.stringify(createContextualResult('github_pr', r.exitCode === 0 ? 'success' : 'error', r.exitCode === 0 ? 'PR view ok' : 'PR view failed', clipTail(out), r.exitCode === 0 ? undefined : { error: out }));
        }

        case 'create': {
          if (!args?.title) {
            return JSON.stringify(createContextualResult('github_pr', 'error', 'title is required for create', undefined, { error: 'missing_title', precondition: true }));
          }
          const cmdArgs = ['pr', 'create', '--title', String(args.title), '--body', String(args.body ?? '')];
          if (args.base) cmdArgs.push('--base', String(args.base));
          if (args.draft === true) cmdArgs.push('--draft');
          const r = await runCommand('gh', cmdArgs, repoRoot, { timeoutMs: 30_000 });
          const out = [r.stdout, r.stderr].filter(Boolean).join('\n').trim();
          return JSON.stringify(createContextualResult('github_pr', r.exitCode === 0 ? 'success' : 'error', r.exitCode === 0 ? 'PR created' : 'PR create failed', out, r.exitCode === 0 ? undefined : { error: out }));
        }

        case 'comments': {
          // 拉取 PR 评论 + 行内代码评审意见 (reviews + comments)
          const viewArgs = ['pr', 'view', ...(prRef ? [prRef] : []), '--json', 'number,url,comments,reviews'];
          const r = await runCommand('gh', viewArgs, repoRoot, { timeoutMs: 20_000 });
          if (r.exitCode !== 0) {
            const errText = [r.stdout, r.stderr].filter(Boolean).join('\n').trim();
            return JSON.stringify(createContextualResult('github_pr', 'error', 'Failed to fetch PR comments', errText, { error: errText }));
          }
          let inlineText = '';
          try {
            const meta = JSON.parse(r.stdout) as { number?: number };
            if (meta.number) {
              const inline = await runCommand(
                'gh',
                ['api', `repos/{owner}/{repo}/pulls/${meta.number}/comments`, '--jq', '.[] | "\\(.path):\\(.line // .original_line) [@\\(.user.login)]: \\(.body)"'],
                repoRoot,
                { timeoutMs: 20_000 },
              );
              if (inline.exitCode === 0 && inline.stdout.trim()) {
                inlineText = `\n\n--- Inline Review Comments ---\n${inline.stdout.trim()}`;
              }
            }
          } catch { /* keep summary comments */ }
          return JSON.stringify(createContextualResult('github_pr', 'success', 'PR comments loaded', clipTail(r.stdout.trim() + inlineText)));
        }

        case 'diff': {
          const cmdArgs = ['pr', 'diff', ...(prRef ? [prRef] : [])];
          const r = await runCommand('gh', cmdArgs, repoRoot, { timeoutMs: 25_000 });
          const out = [r.stdout, r.stderr].filter(Boolean).join('\n').trim();
          return JSON.stringify(createContextualResult('github_pr', r.exitCode === 0 ? 'success' : 'error', r.exitCode === 0 ? 'PR diff loaded' : 'PR diff failed', clipTail(out), r.exitCode === 0 ? undefined : { error: out }));
        }

        case 'comment': {
          if (!args?.body) {
            return JSON.stringify(createContextualResult('github_pr', 'error', 'body is required for comment', undefined, { error: 'missing_body', precondition: true }));
          }
          const cmdArgs = ['pr', 'comment', ...(prRef ? [prRef] : []), '--body', String(args.body)];
          const r = await runCommand('gh', cmdArgs, repoRoot, { timeoutMs: 20_000 });
          const out = [r.stdout, r.stderr].filter(Boolean).join('\n').trim();
          return JSON.stringify(createContextualResult('github_pr', r.exitCode === 0 ? 'success' : 'error', r.exitCode === 0 ? 'PR comment posted' : 'PR comment failed', out, r.exitCode === 0 ? undefined : { error: out }));
        }

        case 'review': {
          const ev = String(args?.event ?? 'comment');
          const flag = ev === 'approve' ? '--approve' : ev === 'request-changes' ? '--request-changes' : '--comment';
          const cmdArgs = ['pr', 'review', ...(prRef ? [prRef] : []), flag];
          if (args?.body) cmdArgs.push('--body', String(args.body));
          const r = await runCommand('gh', cmdArgs, repoRoot, { timeoutMs: 20_000 });
          const out = [r.stdout, r.stderr].filter(Boolean).join('\n').trim();
          return JSON.stringify(createContextualResult('github_pr', r.exitCode === 0 ? 'success' : 'error', r.exitCode === 0 ? `PR review submitted (${ev})` : 'PR review failed', out, r.exitCode === 0 ? undefined : { error: out }));
        }

        case 'merge': {
          const method = String(args?.method ?? 'squash');
          const mFlag = method === 'rebase' ? '--rebase' : method === 'merge' ? '--merge' : '--squash';
          const cmdArgs = ['pr', 'merge', ...(prRef ? [prRef] : []), mFlag];
          if (args?.delete_branch === true) cmdArgs.push('--delete-branch');
          const r = await runCommand('gh', cmdArgs, repoRoot, { timeoutMs: 30_000 });
          const out = [r.stdout, r.stderr].filter(Boolean).join('\n').trim();
          return JSON.stringify(createContextualResult('github_pr', r.exitCode === 0 ? 'success' : 'error', r.exitCode === 0 ? `PR merged (${method})` : 'PR merge failed', out, r.exitCode === 0 ? undefined : { error: out }));
        }

        case 'checks': {
          const cmdArgs = ['pr', 'checks', ...(prRef ? [prRef] : [])];
          const r = await runCommand('gh', cmdArgs, repoRoot, { timeoutMs: 20_000 });
          const out = [r.stdout, r.stderr].filter(Boolean).join('\n').trim();
          // gh pr checks returns exit code 8 when checks are failing — still valid diagnostic output!
          const ok = r.exitCode === 0 || r.exitCode === 8;
          return JSON.stringify(createContextualResult('github_pr', ok ? 'success' : 'error', r.exitCode === 8 ? 'CI checks contain failures' : 'CI checks loaded', clipTail(out), ok ? undefined : { error: out }));
        }

        case 'failed_logs': {
          let runId = args?.run_id ? String(args.run_id).trim() : '';
          if (!runId) {
            const list = await runCommand('gh', ['run', 'list', '--status', 'failure', '--limit', '1', '--json', 'databaseId,name,headBranch,conclusion'], repoRoot, { timeoutMs: 20_000 });
            if (list.exitCode === 0) {
              try {
                const arr = JSON.parse(list.stdout) as Array<{ databaseId?: number }>;
                if (arr[0]?.databaseId) runId = String(arr[0].databaseId);
              } catch { /* ignore */ }
            }
          }
          if (!runId) {
            return JSON.stringify(createContextualResult('github_pr', 'success', 'No failed CI runs found', 'No recent failed GitHub Actions runs found for this repository.'));
          }
          const logRes = await runCommand('gh', ['run', 'view', runId, '--log-failed'], repoRoot, { timeoutMs: 30_000 });
          const out = [logRes.stdout, logRes.stderr].filter(Boolean).join('\n').trim();
          return JSON.stringify(createContextualResult(
            'github_pr',
            logRes.exitCode === 0 ? 'success' : 'error',
            `CI failed logs (run ${runId})`,
            clipTail(out),
            logRes.exitCode === 0 ? undefined : { error: out },
          ));
        }

        default:
          return JSON.stringify(createContextualResult('github_pr', 'error', `Unknown action "${action}"`, undefined, { error: 'unknown_action', precondition: true }));
      }
    },
  };
}

export interface CodeReviewPromptOptions {
  scope: 'uncommitted' | 'base' | 'commit';
  baseBranch?: string;
  commit?: string;
  focus?: string;
}

export function buildCodeReviewPrompt(opts: CodeReviewPromptOptions): string {
  const target =
    opts.scope === 'commit' && opts.commit
      ? `commit ${opts.commit} (\`git show ${opts.commit}\`)`
      : opts.scope === 'base'
        ? `changes against base branch ${opts.baseBranch || 'main'} (\`git diff ${opts.baseBranch || 'main'}...HEAD\`)`
        : 'all uncommitted changes (`git status` and `git diff` / `git diff --staged`)';

  return [
    `Perform a strict, thorough code review of ${target}.`,
    opts.focus ? `Focus area: ${opts.focus}` : '',
    '',
    'Instructions:',
    '1. Inspect the full diff and read surrounding context in modified files before judging.',
    '2. Prioritize real bugs, regressions, security issues, race conditions, cache/perf regressions, missing edge cases, and broken contracts over style nitpicks.',
    '3. Group findings by severity: [P0 Blocker], [P1 High], [P2 Medium], [P3 Nit].',
    '4. For every finding cite exact `file:line`, explain the concrete failure scenario, and propose a minimal fix.',
    '5. Do NOT modify files unless explicitly asked — deliver a crisp review report and a clear ship/no-ship verdict.',
  ].filter(Boolean).join('\n');
}
