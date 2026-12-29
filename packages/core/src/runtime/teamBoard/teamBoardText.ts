
import * as path from 'path';
import type { MemberView, TeamView } from './teamLedger.js';

const MAX_FILES_IN_LINE = 3;
const MAX_MEMBERS_IN_SUMMARY = 12;

function ago(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}min`;
  return `${(m / 60).toFixed(1)}h`;
}

function shortPath(p: string, workDir?: string): string {
  if (workDir) {
    const rel = path.relative(workDir, p);
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) return rel;
  }
  return p;
}

function filesOf(m: MemberView, workDir?: string, max = MAX_FILES_IN_LINE): string {
  const list = [...m.files.entries()].sort((a, b) => b[1].lastAt - a[1].lastAt).map(([p]) => shortPath(p, workDir));
  if (list.length === 0) return '';
  return list.slice(0, max).join(', ') + (list.length > max ? ` +${list.length - max}` : '');
}

function who(m: MemberView): string {
  if (m.isLead) return 'you (lead)';
  const role = m.role ? `${m.role} · ` : '';
  return `${m.memberId} [${role}${m.model ?? 'inherited model'}]`;
}

function statusWord(m: MemberView, now: number): string {
  switch (m.status) {
    case 'running': return m.waitingSlot
      ? `queued ${ago(now - m.lastActivityAt)} for a free slot (${m.waitingSlot}; the user's concurrency limit) — not stuck, starts automatically when one frees; do not re-dispatch`
      : `running ${ago(now - m.startedAt)}, last activity ${ago(now - m.lastActivityAt)} ago`;
    case 'stalled': return `NO ACTIVITY for ${ago(now - m.lastActivityAt)} (may be stuck — decide: wait, stop, or re-dispatch)`;
    case 'completed': return 'delivered';
    case 'failed': return 'failed';
    case 'aborted': return 'stopped';
    case 'interrupted': return 'interrupted (app restarted while it was running)';
    case 'paused': return `paused — ${m.pauseReason === 'rate_limit' ? 'rate limited' : m.pauseReason === 'upstream' ? 'model service briefly unavailable' : 'network dropped'}, not a failure; its work so far is kept. send_message it to continue`;
  }
}

function checkPart(m: MemberView): string {
  if (!m.lastCheck) return m.canExec === false ? 'cannot run commands — its work is unverified' : '';
  const c = m.lastCheck;
  return `last real check: \`${c.command}\` → ${c.ok ? 'ok' : 'FAILED'}${c.tail ? ` (${c.tail})` : ''}`;
}

export function memberLine(m: MemberView, now: number, workDir?: string): string {
  const parts = [`${who(m)}: ${statusWord(m, now)}`];
  const files = filesOf(m, workDir);
  if (files) parts.push(`${m.status === 'running' ? 'editing' : 'wrote'} ${files}`);
  const check = checkPart(m);
  if (check) parts.push(check);
  return `- ${parts.join(' · ')}`;
}

/** 注入给统筹的摘要。没有成员也没有分工时返回空串。 */
export function renderTeamSummary(view: TeamView, now: number, workDir?: string): string {
  const members = [...view.members.values()].filter((m) => !m.isLead);
  if (members.length === 0 && view.roles.length === 0 && view.queued.size === 0) return '';
  const running = members.filter((m) => m.status === 'running' || m.status === 'stalled');
  /* 摘要只放「现在」: 在跑 / 卡住的全部 + 最近收尾的几个 */
  const recent = members
    .filter((m) => m.status !== 'running' && m.status !== 'stalled')
    .sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0))
    .slice(0, Math.max(0, MAX_MEMBERS_IN_SUMMARY - running.length));
  const lines: string[] = ['<team-board>'];
  if (view.roles.length > 0) {
    lines.push(`Roles: ${view.roles.map((r) => `${r.role} → ${r.model}`).join(' | ')}`);
  }
  for (const m of [...running, ...recent]) lines.push(memberLine(m, now, workDir));
  if (view.queued.size > 0) {
    const q = [...view.queued.values()].map((x) => `${x.role ? `${x.role}: ` : ''}${x.description}`);
    lines.push(`Queued ${q.length} (start automatically when a slot frees — do not re-dispatch): ${q.slice(0, 5).join('; ')}${q.length > 5 ? ' …' : ''}`);
  }
  if (running.length > 0) {
    lines.push('Deliveries (<agent-completion>) reach you automatically — mid-turn if you are working, or by waking you after your turn ends. Keep working on other things; when everything left depends on them, end your turn with one short line on who is doing what — do not sleep, poll or block to wait (the user may want to talk to you meanwhile). Avoid files they are editing (their delivery may overwrite yours). To have a finished member fix or extend its work, send_message it — it resumes with its full context instead of starting cold.');
  }
  lines.push('Details: team_status. Your final report must match the real checks above, not what members claimed.');
  lines.push('</team-board>');
  return lines.join('\n');
}

/** team_status 的详细输出 (单个成员或全队) */
export function renderTeamDetail(view: TeamView, now: number, workDir?: string, memberId?: string): string {
  const members = [...view.members.values()];
  const target = memberId ? members.filter((m) => m.memberId === memberId || m.memberId.toLowerCase() === memberId.toLowerCase()) : members;
  if (target.length === 0) {
    return memberId ? `No member "${memberId}". Members: ${members.map((m) => m.memberId).join(', ') || '(none)'}` : 'No team yet.';
  }
  const out: string[] = [];
  if (!memberId && view.roles.length > 0) out.push(`Roles: ${view.roles.map((r) => `${r.role} → ${r.model}`).join(' | ')}`, '');
  for (const m of target) {
    out.push(`## ${who(m)} — ${statusWord(m, now)}`);
    if (m.description) out.push(`Task: ${m.description}`);
    if (m.agentType) out.push(`Type: ${m.agentType}${m.canExec === false ? ' (cannot run commands)' : ''}`);
    const files = [...m.files.entries()].sort((a, b) => b[1].lastAt - a[1].lastAt);
    if (files.length > 0) {
      out.push(`Files written (${files.length}):`);
      for (const [p, f] of files.slice(0, 30)) out.push(`  ${shortPath(p, workDir)}${f.count > 1 ? ` (x${f.count})` : ''} — ${ago(now - f.lastAt)} ago`);
      if (files.length > 30) out.push(`  … ${files.length - 30} more`);
    }
    out.push(m.lastCheck
      ? `Last real check (${m.checkCount} total): \`${m.lastCheck.command}\` → ${m.lastCheck.ok ? 'ok' : 'FAILED'} ${m.lastCheck.tail ? `— ${m.lastCheck.tail}` : ''} (${ago(now - m.lastCheck.at)} ago)`
      : 'No check commands actually run.');
    if (m.claim) out.push(`Its own report (not verified): ${m.claim}`);
    out.push('');
  }
  return out.join('\n').trim();
}

/** 写文件后附的一句: 有在跑的成员也写过这个文件 */
export function renderWriteConflictNote(others: MemberView[], filePath: string, workDir?: string): string {
  const names = others.map((m) => `${m.memberId}${m.role ? ` (${m.role})` : ''}`).join(', ');
  return `[team] Note: ${names} is still running and has been editing ${shortPath(filePath, workDir)}. When it delivers it may overwrite this change — consider leaving this file to it, or coordinate via send_message.`;
}
