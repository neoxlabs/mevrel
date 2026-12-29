import { createHash } from 'node:crypto';
import { isMutationTool } from './reasoning/fileHotspotDetector.js';
import { classifyVerificationCommand, isVerifyToolName, readTestSummary } from './verifyReceipt.js';
import type { StopReason } from './runTrackers.js';
import { readShellCommandResult } from './types/toolResult.js';

export type Verification = 'none' | 'stale' | 'passed' | 'failed' | 'skipped' | 'unknown';
export type ToolDisposition = 'succeeded' | 'failed' | 'skipped' | 'blocked' | 'cancelled' | 'unknown';
export type GateKind = 'target' | 'verify' | 'team_spec' | 'unfinished' | 'plan' | 'stop_hook';
export type ContinuationKind = GateKind | 'empty' | 'planner' | 'guard' | 'structured' | 'short' | 'dsml';
export interface TurnOutcome {
  state: 'completed' | 'unverified' | 'blocked' | 'failed' | 'interrupted' | 'waiting';
  reason: string;
  revision: number;
  verification: Verification;
  continuations: number;
  consecutiveBlocks: number;
  progress: number;
  gates?: Partial<Record<ContinuationKind, number>>;
  lastGate?: ContinuationKind;
  retries?: Record<string, number>;
}
export interface ResultFact {
  name: string;
  success: boolean;
  output: string;
  blockedBy?: string;
}
const shell = new Set(['execute_shell', 'bash', 'Bash', 'shell', 'run_command']);
const reads = new Set(['readfile', 'read_file', 'read_files', 'Read', 'read', 'cat']);
const writes = new Set(['apply_patch', 'edit_batch', 'delete_file', 'rename_file', 'copy_file',
  'move_file', 'create_directory', 'mkdir', 'run_format', 'replace_in_file', 'notebook_edit']);
/** Same set the verify gate exempts in core runtimeBuilder. */
const DOC_FILE = /\.(?:mdx?|rst|txt|adoc)$/i;
export function changesFiles(name: string) {
  return isMutationTool(name) || writes.has(name);
}

function object(raw: string) {
  if (!raw.trimStart().startsWith('{')) return {};
  try { return JSON.parse(raw); } catch { return {}; }
}

/** Transport success and the command's business result are independent. */
export function interpretResult(result: ResultFact, argsRaw = '{}') {
  const raw = object(argsRaw);
  const wrapped = result.name === 'call_tool';
  const name = wrapped ? String(raw.name ?? raw.tool_name ?? '') : result.name;
  const args = wrapped ? raw.args ?? raw.arguments ?? {} : raw;
  const isShell = shell.has(name);
  // File contents and command stdout are data, never our result protocol.
  const body = reads.has(name) || isShell ? {} : object(result.output);
  const meta = body.metadata ?? {};
  const command = typeof args.command === 'string' ? args.command.trim() : '';
  // Only inspect an actual command, not descriptions, comments or echoed strings.
  const verifyKind = isShell ? classifyVerificationCommand(command) : undefined;
  const verify = isShell ? !!verifyKind : isVerifyToolName(name);
  // A finished shell command always ends with our exit line. Without it the outcome is unknown.
  const shellRun = isShell ? readShellCommandResult(result.output) : undefined;
  // `npm test | tail` exits with tail's code. Only the test runner's own summary says what happened.
  const summary = verifyKind === 'trimmed' && shellRun ? readTestSummary(result.output) : undefined;
  const commandOk = shellRun && (verifyKind === 'trimmed' ? shellRun.ok && summary !== 'failed' : shellRun.ok);
  const code = shellRun ? shellRun.exitCode : meta.exit_code ?? body.exit_code ?? body.exitCode;
  const replayed = body.status === 'already_done';
  const disposition: ToolDisposition =
    result.blockedBy ? 'blocked' :
    meta.skipped === true || body.status === 'skipped' || replayed
      || (verify && meta.detected_preset === null) ? 'skipped' :
    !result.success || body.status === 'error' || body.status === 'failed' || body.success === false ||
      (shellRun ? !commandOk : code != null && verify && Number(code) !== 0) ? 'failed' :
    verify && (isShell ? !shellRun || (verifyKind === 'trimmed' && summary !== 'passed')
      : code == null || !/^-?\d+$/.test(String(code))) ? 'unknown' : 'succeeded';
  const files: string[] = Array.isArray(meta.changed_files) ? meta.changed_files : shellRun?.changedFiles ?? [];
  const mutation = changesFiles(name) || files.length > 0;
  // Only a live handle confirmed by a built-in wait counts. Repeated status text alone does not.
  const verifiedWait = disposition === 'succeeded' && (
    (name === 'bash_output' && Number(args.pid) > 0 && body.pid === Number(args.pid) &&
      body.status === 'running' && body.wait_outcome === 'timeout' && !body.waiting_for_input &&
      (args.block === true || !!args.wait_for_pattern)) ||
    (name === 'wait_agents' && body.wait_outcome === 'timeout' && body.running_members > 0)
  );
  // Timestamps and uptime in a process snapshot aren't new work.
  const evidence = name === 'bash_output' ? JSON.stringify([body.status, body.exit_code, body.content])
    : name === 'wait_agents' && body.wait_outcome === 'timeout' ? String(body.running_members) : result.output;
  const signature = createHash('sha256').update(evidence).digest('hex');
  const readSignature = reads.has(name) || name === 'bash_output' || name === 'wait_agents' ? signature : undefined;
  // The tool worked and the command reported failure. Bookkeeping says failed, the UI must not say broken.
  const commandFailed = result.success && !!shellRun && !commandOk;
  return { name, disposition, verify, mutation, code, replayed, verifiedWait, signature, readSignature, files, commandFailed, path: args.file_path ?? args.filePath ?? args.path ?? files[0] };
}

/** Minimal restart data. Check identities are digests, never raw commands. */
export interface TurnEvidence {
  revision: number;
  verification: Verification;
  failedChecks: string[];
}

export class TurnControl {
  revision = 0;
  verification: Verification = 'none';
  consecutive = 0;
  continuations = 0;
  progress = 0;
  readonly countsSinceProgress = new Map<ContinuationKind, number>();
  readonly counts = new Map<ContinuationKind, number>();
  readonly changed = new Set<string>();
  readonly failures = new Set<string>();
  readonly seenEffects = new Set<string>();
  private lastGate?: ContinuationKind;
  private failedChecks = new Set<string>();
  private readonly stalledBatches = new Map<string, number>();
  private batchEvidence: string[] = [];
  private batchAdvanced = false;

  evidence(): TurnEvidence {
    return { revision: this.revision, verification: this.verification, failedChecks: [...this.failedChecks] };
  }

  rehydrate(evidence?: TurnEvidence) {
    if (!evidence) return;
    this.revision = evidence.revision;
    this.verification = evidence.verification;
    this.failedChecks = new Set(evidence.failedChecks);
    if (this.revision) this.changed.add('<unknown>');
  }

  /** Only a repeated, unchanged batch without progress is a loop candidate. */
  repeatedStall() {
    const key = this.batchEvidence.sort().join('|') || 'filtered';
    this.batchEvidence = [];
    if (this.batchAdvanced) {
      this.batchAdvanced = false;
      return false;
    }
    const repeats = (this.stalledBatches.get(key) ?? 0) + 1;
    this.stalledBatches.set(key, repeats);
    return repeats >= 5;
  }

  private clearStall() {
    this.consecutive = 0;
    this.countsSinceProgress.clear();
    this.stalledBatches.clear();
    this.batchAdvanced = true;
  }

  private seenActions = new Map<string, string>();
  private terminal?: TurnOutcome;
  private reminders = new Map<string, number>();
  private reminderChars = 0;
  private iteration = 0;

  observe(fact: ReturnType<typeof interpretResult>, actionKey: string) {
    this.batchEvidence.push(actionKey + ':' + fact.disposition + ':' + fact.signature);
    if (fact.replayed) return;
    if (fact.verifiedWait) {
      this.clearStall();
      return;
    }
    if (fact.disposition === 'failed') this.failures.add(fact.name);
    if (fact.disposition === 'succeeded') {
      if (this.seenActions.get(actionKey) !== fact.signature || (fact.verify && (this.failedChecks.has(actionKey) || this.verification === 'stale'))) {
        this.progress++;
        this.clearStall();
      }
      this.seenActions.set(actionKey, fact.signature);
      if (fact.mutation) {
        this.revision++;
        const paths = fact.files.length ? fact.files : [fact.path];
        for (const p of paths) this.changed.add(typeof p === 'string' && p ? p : '<unknown>');
        if (this.verification !== 'none') this.verification = 'stale';
      }
    }
    if (fact.verify) {
      const status = fact.disposition;
      if (status === 'failed') this.failedChecks.add(actionKey);
      if (status === 'succeeded') this.failedChecks.delete(actionKey);
      // A skipped or inconclusive extra check doesn't revoke a pass on the same revision.
      this.verification = this.failedChecks.size ? 'failed'
        : status === 'succeeded' || this.verification === 'passed' ? 'passed'
        : status === 'failed' || status === 'skipped' ? status : 'unknown';
    }
  }

  /** Lifetime counts are telemetry only. A retry streak ends on progress or a confirmed wait. */
  admit(kind: ContinuationKind, aborted: boolean): StopReason | undefined {
    if (aborted) return 'interrupted';
    this.lastGate = kind;
    const count = this.counts.get(kind) ?? 0;
    const stalled = this.countsSinceProgress.get(kind) ?? 0;
    if (this.terminal || stalled >= 3) return 'no_progress';
    this.countsSinceProgress.set(kind, stalled + 1);
    this.counts.set(kind, count + 1);
    this.continuations++;
    this.consecutive++;
  }

  limits(maxInputTokens: number | undefined, fixedOverhead: number) {
    const available = Math.max(1, (maxInputTokens ?? 128_000) - Math.max(0, fixedOverhead || 0));
    return {
      reminderChars: Math.min(6000, Math.ceil(available * 0.08)),
      outputChars: Math.ceil(available * 0.6 * 4),
    };
  }

  reminder(text: string, iteration: number, limit: number) {
    if (iteration !== this.iteration) {
      this.iteration = iteration;
      this.reminderChars = 0;
      for (const [key, until] of this.reminders) if (until <= iteration) this.reminders.delete(key);
    }
    if (!text.trim() || this.reminders.has(text) || this.reminderChars >= limit) return;
    const value = text.slice(0, limit - this.reminderChars);
    this.reminderChars += value.length;
    this.reminders.set(text, iteration + 3);
    return value;
  }

  restore(objective?: string, pending?: string) {
    this.reminders.clear();
    this.reminderChars = 0;
    if (this.terminal || (!this.revision && !this.failures.size && !objective && !pending)) return;
    /* 写成能读的几行, 不再是一行 JSON (12-15: 用户的最新指令被转义塞在 "objective" 字段里,
     * 模型没把它当回事)。计划 / 目标 / 团队规划的进度提示 (pending) 原样放, 不截成半句。 */
    const lines = ['[Work state after compaction]'];
    if (objective) lines.push(`Current instruction (the user's latest message, verbatim):\n${objective.slice(0, 4000)}`);
    if (pending) lines.push(`Active plan / target progress:\n${pending.slice(0, 4000)}`);
    if (this.changed.size) lines.push(`Files changed this turn: ${[...this.changed].slice(-8).map(s => s.slice(-150)).join(', ')}`);
    if (this.revision) lines.push(`Verification since the last change: ${this.verification}${this.failedChecks.size ? ` (${this.failedChecks.size} check(s) still failing)` : ''}`);
    if (this.failures.size) lines.push(`Tools that failed this turn: ${[...this.failures].slice(-8).join(', ')}`);
    return lines.join('\n');
  }

  finish(stop: StopReason | null, error: boolean, aborted: boolean, waiting = false, retries?: Record<string, number>): TurnOutcome {
    // Documentation has nothing to run, so an untested doc edit is complete. A failed check still counts.
    const docsOnly = this.changed.size > 0 && this.verification === 'none' && [...this.changed].every(f => DOC_FILE.test(f));
    const state: TurnOutcome['state'] = aborted || stop === 'interrupted' ? 'interrupted'
      : stop === 'tool_blocked' || stop === 'no_progress' ? 'blocked'
      : error || stop ? 'failed' : waiting ? 'waiting'
      : !docsOnly && (this.revision || this.verification !== 'none') && this.verification !== 'passed' ? 'unverified' : 'completed';
    return this.terminal ??= {
      state, reason: aborted ? 'interrupted' : stop ?? state, revision: this.revision,
      verification: this.verification, continuations: this.continuations,
      consecutiveBlocks: this.consecutive, progress: this.progress,
      gates: Object.fromEntries(this.counts), lastGate: this.lastGate, retries,
    };
  }

  resume(byUser = false) {
    this.terminal = undefined;
    if (!byUser) return;
    this.clearStall();
    this.batchAdvanced = false;
    this.batchEvidence = [];
    this.continuations = 0;
    this.lastGate = undefined;
    this.counts.clear();
    this.reminders.clear();
    this.reminderChars = 0;
  }
}

/** Stop waiting immediately even when a custom decision hook ignores the signal. */
export async function cancellableGate<T>(signal: AbortSignal | undefined, check: () => Promise<T>) {
  if (!signal) return check();
  if (signal.aborted) return;
  let abort!: () => void;
  const cancelled = new Promise<undefined>(resolve => {
    abort = () => resolve(undefined);
    signal.addEventListener('abort', abort, { once: true });
  });
  try { return await Promise.race([check(), cancelled]); }
  finally { signal.removeEventListener('abort', abort); }
}
