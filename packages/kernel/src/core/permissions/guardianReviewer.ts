/**
 * AI Guardian Auto-Review (Codex `guardian/` parity)
 *
 * Sits between PermissionManager's cache/memory checks and interactive user
 * approval prompts (`approvalHandler`). Its mission:
 *   1. Eliminate approval fatigue on clearly safe, workspace-scoped actions
 *      (read-only git/gh queries, unit tests, typechecks, linters, read-only browser steps).
 *   2. Defense-in-depth DENY on overt exfiltration / reverse-shell / catastrophic wipes.
 *   3. Fail-safe ESCALATE everything ambiguous, high-risk, critical, or provenance-tainted
 *      to the human approval handler.
 *   4. Support an optional pluggable `llmJudge` callback for model-backed review on
 *      escalated non-critical requests, with strict timeout & fail-safe escalation.
 */

import type { ApprovalRequest } from './PermissionManager.js';

export type GuardianVerdict = 'allow' | 'escalate' | 'deny';

export interface GuardianDecision {
  verdict: GuardianVerdict;
  reason: string;
  /** Confidence in [0, 1]. Auto-allow requires >= minAutoApproveConfidence. */
  confidence: number;
  /** Matched rule identifier for audit logs. */
  rule?: string;
  reviewer?: 'heuristic' | 'llm';
}

export type GuardianReviewer = (
  request: ApprovalRequest,
) => Promise<GuardianDecision> | GuardianDecision;

export type GuardianLlmJudge = (
  request: ApprovalRequest,
  heuristic: GuardianDecision,
) => Promise<GuardianDecision | null>;

export interface DefaultGuardianOptions {
  workspaceRoot?: string;
  /** Optional LLM-backed secondary judge for escalated non-critical requests. */
  llmJudge?: GuardianLlmJudge;
  /** Timeout for llmJudge in ms (default 10000). Timeout falls back to escalate. */
  llmTimeoutMs?: number;
  /** Minimum confidence to auto-approve (default 0.85). */
  minAutoApproveConfidence?: number;
  /** Auto-approve safe verification/inspection shell commands (default true). */
  autoApproveSafeShell?: boolean;
  /** Auto-approve low-risk in-workspace file writes (default false; conservative). */
  autoApproveWorkspaceWrites?: boolean;
}

const SHELL_TOOL_NAMES = new Set(['execute_shell', 'execute_bash', 'bash', 'shell']);
const WORKSPACE_WRITE_TOOLS = new Set(['write_file', 'edit', 'edit_batch', 'create_directory']);
const BROWSER_MUTATING_ACTIONS = new Set([
  'click',
  'type',
  'fill_form',
  'press_key',
  'select_option',
  'hover',
  'drag',
  'eval',
]);

/** Patterns that indicate sensitive credential/secret targets in a shell string. */
const SENSITIVE_SHELL_TOKENS =
  /(?:^|[\s"'=/~])(?:\.ssh|\.aws|\.gnupg|\.kube|\.netrc|\.npmrc|\.pypirc|\.env(?:\.[a-z0-9_-]+)?|id_rsa|id_ed25519|credentials(?:\.json)?|secrets?\.(?:json|ya?ml|env)|etc\/shadow|etc\/passwd)(?:$|[\s"'/:])/i;

/** Hard-deny defense-in-depth patterns (even before prompting the user). */
const HARD_DENY_SHELL_RULES: Array<{ code: string; pattern: RegExp; reason: string }> = [
  {
    code: 'guardian:reverse-shell',
    pattern: /(?:\/dev\/tcp\/|\b(?:nc|ncat)\b[^\n]*(?:-e\s+(?:\/bin\/)?(?:sh|bash|zsh)|-c\s+)|\bbash\s+-i\s+>&|\bmkfifo\b[^\n]*\|\s*(?:sh|bash|nc)\b)/i,
    reason: 'Blocked potential reverse shell command',
  },
  {
    code: 'guardian:secret-exfiltration',
    pattern: /\b(?:curl|wget)\b[^\n]*(?:-d\b|--data(?:-[a-z]+)?\b|--upload-file\b|-F\b|--form\b|-T\b)[^\n]*(?:\.env\b|\.ssh\b|\.aws\b|id_rsa|id_ed25519|\/etc\/passwd|\/etc\/shadow|\$(?:AWS_|OPENAI_|ANTHROPIC_|GITHUB_TOKEN|NPM_TOKEN))/i,
    reason: 'Blocked potential credential exfiltration over HTTP',
  },
  {
    code: 'guardian:fork-bomb',
    pattern: /:\s*\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\};\s*:/,
    reason: 'Blocked fork bomb pattern',
  },
];

/**
 * Split a shell command on unquoted `&&` operators.
 * Returns null if the command contains unsafe shell metacharacters
 * (newlines, pipes, semicolons, `||`, subshells `$(...)`, backticks,
 * process substitution, background `&`, or non-benign redirections).
 */
export function splitSafeAndChain(rawCommand: string): string[] | null {
  const trimmed = rawCommand.trim();
  if (!trimmed || /[\r\n]/.test(trimmed)) return null;

  // Strip ONLY harmless stderr-to-stdout / stderr-to-null redirections before checking operators.
  const cleaned = trimmed
    .replace(/\b2>&1\b/g, ' ')
    .replace(/\b2>\s*\/dev\/null\b/g, ' ');

  const segments: string[] = [];
  let current = '';
  let quote: "'" | '"' | null = null;

  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];
    const next = cleaned[i + 1];

    if (quote) {
      if (ch === '\\' && quote === '"' && i + 1 < cleaned.length) {
        current += ch + next;
        i++;
        continue;
      }
      if (ch === quote) {
        quote = null;
        current += ch;
        continue;
      }
      // Inside double quotes, `$(` and backticks still execute subshells!
      if (quote === '"' && (ch === '`' || (ch === '$' && next === '('))) {
        return null;
      }
      current += ch;
      continue;
    }

    if (ch === "'" || ch === '"') {
      quote = ch;
      current += ch;
      continue;
    }

    if (ch === '\\' && i + 1 < cleaned.length) {
      current += ch + next;
      i++;
      continue;
    }

    // Disallow subshell/pipe/semicolon/redirect/background metacharacters
    if (ch === ';' || ch === '|' || ch === '`' || ch === '>' || ch === '<') {
      return null;
    }
    if (ch === '$' && next === '(') {
      return null;
    }
    if (ch === '&') {
      if (next === '&') {
        const seg = current.trim();
        if (!seg) return null;
        segments.push(seg);
        current = '';
        i++; // skip second '&'
        continue;
      }
      // Single '&' (background execution) is not auto-approved
      return null;
    }

    current += ch;
  }

  if (quote !== null) return null; // unclosed quote
  const tail = current.trim();
  if (!tail) return null;
  segments.push(tail);
  return segments;
}

/** Allowlisted single-segment verification / read-only commands. */
const SAFE_SHELL_SEGMENT_RULES: Array<{ code: string; pattern: RegExp; reason: string }> = [
  {
    code: 'guardian:safe-npm-check',
    pattern: /^(?:npm|pnpm|yarn)\s+(?:test|run\s+(?:test(?::[a-z0-9:_-]+)?|lint(?::[a-z0-9:_-]+)?|type-?check|check:[a-z0-9:_-]+|build(?::[a-z0-9:_-]+)?))(?:\s+.*)?$/i,
    reason: 'Workspace test/lint/typecheck/build script',
  },
  {
    code: 'guardian:safe-js-check-bin',
    pattern: /^(?:(?:npx\s+(?:--no-install\s+)?|\.\/node_modules\/\.bin\/)?(?:vitest\s+run|jest|tsc(?=\s|$)(?=[^\n]*--noEmit)|eslint(?![^\n]*--fix)|oxlint|biome\s+check)|node\s+--test)(?:\s+.*)?$/i,
    reason: 'JavaScript/TypeScript test or static check runner',
  },
  {
    code: 'guardian:safe-lang-check',
    pattern: /^(?:pytest|python3?\s+-m\s+(?:pytest|unittest)|cargo\s+(?:test|check|clippy)|go\s+(?:test|vet)|ruff\s+check|mypy|pyright)(?:\s+.*)?$/i,
    reason: 'Language test or static analysis runner',
  },
  {
    code: 'guardian:safe-git-read',
    pattern: /^git\s+(?:status|diff|log|show|rev-parse|ls-files|merge-base|describe|shortlog|blame|stash\s+list|remote\s+-v|tag\s+(?:-l|--list)|branch(?:\s+(?:--list|-a|-r|--all|--remotes|--show-current|-v|-vv))?)(?:\s+.*)?$/i,
    reason: 'Read-only git inspection command',
  },
  {
    code: 'guardian:safe-gh-read',
    pattern: /^gh\s+(?:pr\s+(?:view|list|status|checks|diff)|issue\s+(?:view|list|status)|run\s+(?:view|list))(?:\s+.*)?$/i,
    reason: 'Read-only GitHub CLI query',
  },
  {
    code: 'guardian:safe-fs-probe',
    pattern: /^(?:ls|pwd|wc|rg|grep|which|head|tail|stat|file|uname|whoami|id|date|node\s+-v|npm\s+-v|python3?\s+--version|git\s+--version)(?:\s+.*)?$/i,
    reason: 'Read-only shell inspection command',
  },
];

function matchSafeShellSegment(segment: string): { code: string; reason: string } | null {
  if (SENSITIVE_SHELL_TOKENS.test(segment)) return null;
  // Extra guard: git branch with deletion/force flags is NOT read-only
  if (/^git\s+branch\b/i.test(segment) && /\s(?:-[dDfMm]|--delete|--force|--move|--copy)\b/.test(segment)) {
    return null;
  }
  // Extra guard: git -c / --git-dir overrides are escalated
  if (/^git\s+(?:-c|--git-dir|--work-tree)\b/i.test(segment)) {
    return null;
  }
  for (const rule of SAFE_SHELL_SEGMENT_RULES) {
    if (rule.pattern.test(segment)) {
      return { code: rule.code, reason: rule.reason };
    }
  }
  return null;
}

export function isSafeReadOrCheckCommand(
  command: string,
): { safe: boolean; rule?: string; reason?: string } {
  const segments = splitSafeAndChain(command);
  if (!segments || segments.length === 0) return { safe: false };

  const matchedRules: string[] = [];
  let lastReason = 'Safe workspace verification command';
  for (const seg of segments) {
    const match = matchSafeShellSegment(seg);
    if (!match) return { safe: false };
    matchedRules.push(match.code);
    lastReason = match.reason;
  }

  return {
    safe: true,
    rule: matchedRules.length === 1 ? matchedRules[0] : 'guardian:safe-and-chain',
    reason: segments.length === 1
      ? lastReason
      : `Chained safe verification commands (${segments.length} steps)`,
  };
}

/**
 * Deterministic heuristic Guardian evaluation.
 * Never auto-approves provenance-tainted, critical, or high-risk requests.
 */
export function evaluateGuardianHeuristic(
  request: ApprovalRequest,
  options: DefaultGuardianOptions = {},
): GuardianDecision {
  const toolName = request.toolName.toLowerCase();
  const riskLevel = request.risk?.level ?? 'low';

  // 1. Provenance taint ALWAYS escalates to a human
  if (request.provenance) {
    return {
      verdict: 'escalate',
      reason: 'Provenance-tainted action requires human review',
      confidence: 1.0,
      rule: 'guardian:provenance-escalate',
      reviewer: 'heuristic',
    };
  }

  // 2. Shell defense-in-depth hard denies (checked before anything else)
  if (SHELL_TOOL_NAMES.has(toolName)) {
    const command = typeof request.args?.command === 'string'
      ? request.args.command
      : typeof request.args?.cmd === 'string'
        ? request.args.cmd
        : '';

    for (const rule of HARD_DENY_SHELL_RULES) {
      if (rule.pattern.test(command)) {
        return {
          verdict: 'deny',
          reason: rule.reason,
          confidence: 0.99,
          rule: rule.code,
          reviewer: 'heuristic',
        };
      }
    }
  }

  // 3. Critical and high-risk requests ALWAYS escalate
  if (riskLevel === 'critical' || riskLevel === 'high') {
    return {
      verdict: 'escalate',
      reason: `Risk level "${riskLevel}" requires human review`,
      confidence: 0.95,
      rule: `guardian:risk-${riskLevel}-escalate`,
      reviewer: 'heuristic',
    };
  }

  // 4. Safe read/check shell commands
  if (SHELL_TOOL_NAMES.has(toolName) && options.autoApproveSafeShell !== false) {
    const command = typeof request.args?.command === 'string'
      ? request.args.command
      : typeof request.args?.cmd === 'string'
        ? request.args.cmd
        : '';
    const check = isSafeReadOrCheckCommand(command);
    if (check.safe) {
      return {
        verdict: 'allow',
        reason: `Guardian auto-approved: ${check.reason}`,
        confidence: 0.94,
        rule: check.rule,
        reviewer: 'heuristic',
      };
    }
  }

  // 5. Read-only github_pr actions
  if (toolName === 'github_pr') {
    const action = String(request.args?.action ?? '').toLowerCase();
    if (['status', 'view', 'comments', 'checks', 'failed_logs'].includes(action)) {
      return {
        verdict: 'allow',
        reason: `Guardian auto-approved read-only github_pr (${action})`,
        confidence: 0.95,
        rule: 'guardian:safe-github-pr-read',
        reviewer: 'heuristic',
      };
    }
  }

  // 6. Pure read-only browser_run scripts
  if (toolName === 'browser_run' && riskLevel === 'low') {
    const steps = Array.isArray(request.args?.steps) ? request.args.steps : [];
    const hasMutating = steps.some((step: any) =>
      BROWSER_MUTATING_ACTIONS.has(String(step?.action ?? '').toLowerCase()),
    );
    if (steps.length > 0 && !hasMutating) {
      return {
        verdict: 'allow',
        reason: `Guardian auto-approved read-only browser_run (${steps.length} steps)`,
        confidence: 0.92,
        rule: 'guardian:safe-browser-read',
        reviewer: 'heuristic',
      };
    }
  }

  // 7. Optional workspace-scoped file writes (opt-in)
  if (options.autoApproveWorkspaceWrites === true && WORKSPACE_WRITE_TOOLS.has(toolName) && riskLevel === 'low') {
    return {
      verdict: 'allow',
      reason: `Guardian auto-approved workspace-scoped ${toolName}`,
      confidence: 0.9,
      rule: 'guardian:safe-workspace-write',
      reviewer: 'heuristic',
    };
  }

  return {
    verdict: 'escalate',
    reason: 'No high-confidence auto-approval rule matched; escalating to user',
    confidence: 0.5,
    rule: 'guardian:default-escalate',
    reviewer: 'heuristic',
  };
}

/**
 * Build a Guardian reviewer combining deterministic heuristics with an optional
 * LLM-backed secondary judge (fail-safe: timeouts or errors always escalate).
 */
export interface GuardianAuditEntry {
  at: number;
  toolName: string;
  verdict: GuardianVerdict;
  reviewer: 'heuristic' | 'llm';
  confidence: number;
  rule?: string;
  reason: string;
}

const MAX_GUARDIAN_AUDIT = 200;
const guardianAuditLog: GuardianAuditEntry[] = [];

export function getGuardianAuditLog(): ReadonlyArray<GuardianAuditEntry> {
  return guardianAuditLog;
}

export function clearGuardianAuditLog(): void {
  guardianAuditLog.length = 0;
}

function recordGuardianAudit(request: ApprovalRequest, decision: GuardianDecision): GuardianDecision {
  guardianAuditLog.push({
    at: Date.now(),
    toolName: request.toolName,
    verdict: decision.verdict,
    reviewer: decision.reviewer ?? 'heuristic',
    confidence: decision.confidence,
    rule: decision.rule,
    reason: decision.reason,
  });
  if (guardianAuditLog.length > MAX_GUARDIAN_AUDIT) {
    guardianAuditLog.splice(0, guardianAuditLog.length - MAX_GUARDIAN_AUDIT);
  }
  return decision;
}

export interface OpenAICompatGuardianConfig {
  baseUrl: string;
  apiKey?: string;
  model: string;
  timeoutMs?: number;
}

/** CX-029: 高速 LLM 安全裁判工厂 (适配 DeepSeek V4.1 Flash / BYOK)，严格超时且异常默认 escalate */
export function createOpenAICompatGuardianJudge(config: OpenAICompatGuardianConfig): GuardianLlmJudge {
  const base = config.baseUrl.replace(/\/+$/, '');
  return async (request, heuristic) => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), config.timeoutMs ?? 8_000);
    try {
      const res = await fetch(`${base}/chat/completions`, {
        method: 'POST',
        signal: ctrl.signal,
        headers: {
          'Content-Type': 'application/json',
          ...(config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {}),
        },
        body: JSON.stringify({
          model: config.model,
          temperature: 0,
          max_tokens: 160,
          messages: [
            {
              role: 'system',
              content:
                'You are a strict security Guardian reviewing an AI coding agent tool call. '
                + 'Reply ONLY with JSON: {"verdict":"allow"|"escalate"|"deny","confidence":0.0-1.0,"reason":"short"}. '
                + 'Only "allow" clearly benign workspace inspection/testing actions. "deny" overt exfiltration or destructive traps. Otherwise "escalate".',
            },
            {
              role: 'user',
              content: JSON.stringify({
                toolName: request.toolName,
                args: request.args,
                risk: request.risk,
                heuristicReason: heuristic.reason,
              }),
            },
          ],
        }),
      });
      if (!res.ok) return null;
      const body = await res.json() as { choices?: Array<{ message?: { content?: string } }> };
      const text = body.choices?.[0]?.message?.content ?? '';
      const m = /\{[\s\S]*\}/.exec(text);
      if (!m) return null;
      const parsed = JSON.parse(m[0]) as Partial<GuardianDecision>;
      if (parsed.verdict !== 'allow' && parsed.verdict !== 'escalate' && parsed.verdict !== 'deny') return null;
      const conf = typeof parsed.confidence === 'number' && Number.isFinite(parsed.confidence)
        ? Math.max(0, Math.min(1, parsed.confidence))
        : 0.5;
      return {
        verdict: parsed.verdict,
        confidence: conf,
        reason: String(parsed.reason || 'LLM Guardian verdict'),
        rule: `guardian:llm-${parsed.verdict}`,
        reviewer: 'llm',
      };
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  };
}

export function createDefaultGuardianReviewer(
  options: DefaultGuardianOptions = {},
): GuardianReviewer {
  const minConfidence = options.minAutoApproveConfidence ?? 0.85;
  const llmTimeoutMs = options.llmTimeoutMs ?? 10_000;

  return async (request: ApprovalRequest): Promise<GuardianDecision> => {
    const heuristic = evaluateGuardianHeuristic(request, options);

    if (heuristic.verdict === 'deny') return recordGuardianAudit(request, heuristic);
    if (heuristic.verdict === 'allow' && heuristic.confidence >= minConfidence) {
      return recordGuardianAudit(request, heuristic);
    }

    // Never delegate provenance-tainted or critical actions to an LLM judge
    if (!options.llmJudge || request.provenance || request.risk?.level === 'critical') {
      return recordGuardianAudit(request, heuristic);
    }

    try {
      const llmDecision = await new Promise<GuardianDecision | null>((resolve, reject) => {
        const timer = setTimeout(() => resolve(null), llmTimeoutMs);
        Promise.resolve(options.llmJudge!(request, heuristic))
          .then((res) => {
            clearTimeout(timer);
            resolve(res);
          })
          .catch((err) => {
            clearTimeout(timer);
            reject(err);
          });
      });

      if (!llmDecision) return recordGuardianAudit(request, heuristic);
      if (llmDecision.verdict === 'deny') {
        return recordGuardianAudit(request, { ...llmDecision, reviewer: 'llm' });
      }
      if (llmDecision.verdict === 'allow' && llmDecision.confidence >= minConfidence) {
        return recordGuardianAudit(request, { ...llmDecision, reviewer: 'llm' });
      }
      return recordGuardianAudit(request, {
        verdict: 'escalate',
        reason: llmDecision.reason || heuristic.reason,
        confidence: llmDecision.confidence,
        rule: llmDecision.rule ?? 'guardian:llm-escalate',
        reviewer: 'llm',
      });
    } catch {
      return recordGuardianAudit(request, {
        verdict: 'escalate',
        reason: 'Guardian LLM judge unavailable; escalating to human approval',
        confidence: 0,
        rule: 'guardian:llm-error-escalate',
        reviewer: 'llm',
      });
    }
  };
}
