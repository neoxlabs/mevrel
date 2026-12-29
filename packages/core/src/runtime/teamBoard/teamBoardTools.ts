
import type { Tool } from '@mevrel/kernel/types/index.js';
import { registerTurnReminderSource, currentSessionScopeId, currentSessionWorkspaceRoot } from '@mevrel/kernel';
import { getTeamLedger, LEAD_MEMBER_ID, normalizeTeamPath, type TeamRole, type TeamView } from './teamLedger.js';
import { renderTeamDetail, renderTeamSummary, renderWriteConflictNote } from './teamBoardText.js';
import { currentSubAgentSessionId } from '../agent/subAgentContext.js';
import { getBackgroundTaskNotifier } from '../shell/backgroundTaskNotifier.js';
import { findExternalExecutor } from '../agent/externalAgents.js';

export interface CatalogModel {
  id: string;
  name?: string;
}

const norm = (s: string) => s.toLowerCase().replace(/[\s_]+/g, '-').replace(/[^a-z0-9.\-一-鿿]/g, '');

/**
 * 把用户的说法对到模型 id: 「GLM-5.3 Flash」→ glm-5.3-flash, 「DeepSeek V4.1 Flash 特惠版」→ …-promo。
 * 对不上返回 null (调用方把候选列给模型, 让它自己挑, 不瞎猜)。
 */
export function matchModel(input: string, catalog: CatalogModel[]): string | null {
  const raw = input.trim();
  if (!raw) return null;
  const exact = catalog.find((m) => m.id === raw);
  if (exact) return exact.id;
  const wantPromo = /特惠|促销|promo|限时/i.test(raw);
  const wantEco = /经济|eco\b/i.test(raw);
  const core = norm(raw.replace(/特惠版?|促销|限时|经济版?|\bpromo\b|\beco\b/gi, ''));
  const candidates = catalog.filter((m) => {
    const id = norm(m.id).replace(/-(promo|eco)$/, '');
    const name = m.name ? norm(m.name.replace(/特惠版?|经济版?/g, '')) : '';
    return id === core || name === core || (core.length >= 4 && (id.includes(core) || core.includes(id)));
  });
  if (candidates.length === 0) return null;
  const pick = candidates.find((m) => (wantPromo ? /-promo$/.test(m.id) : wantEco ? /-eco$/.test(m.id) : !/-(promo|eco)$/.test(m.id)));
  return (pick ?? candidates[0]).id;
}

/** 「你自己 / 主代理 / 统筹」这类说法: 指统筹自己的模型 */
const SELF_MODEL_RE = /^(你|你自己|自己|主代理|主\s*agent|主模型|统筹|当前模型|same|self|lead|you|yours|coordinator|current|inherit)$/i;

/** 团队收件箱里的通知: 成员交付 / 失败 / 看门狗。后台 shell 进程的通知不算 */
export function isTeamNotification(n: { kind?: string; command?: string }): boolean {
  return n.kind === 'agent' && (/^task-agent:/.test(n.command ?? '') || /^team-/.test(n.command ?? ''));
}

/** 等待上限: 一次最多等这么久就回来看一眼 (用户可能在说话 / 统筹可能要做别的) */
export const WAIT_MAX_MS = 15 * 60_000;

export function createTeamBoardTools(opts: {
  sessionId?: string;
  workDir?: string;
  listModels: () => CatalogModel[];
  /** 统筹自己的模型 id —— 「统筹用你自己」这种分工记成它 */
  leadModel?: () => string | undefined;
  offerWait?: boolean;
}): Tool[] {
  const assignRoles: Tool = {
    name: 'assign_roles',
    description: `Record who plays which role with which model, when the user says something like "plan with GLM, write code with DeepSeek, you coordinate".
After this, dispatch members with agent(role: "<role>") and the recorded model is used automatically — it survives context compaction and shows on the team board.
Role names are free-form, in the user's words. Call it again to change a role's model. This is lightweight; it is NOT team_run.`,
    parameters: {
      type: 'object',
      properties: {
        roles: {
          type: 'array',
          description: 'One entry per role.',
          items: {
            type: 'object',
            properties: {
              role: { type: 'string', description: 'Role name in the user\'s words, e.g. "规划", "写代码", "reviewer".' },
              model: { type: 'string', description: 'The model the user named for it — an id or the name the user said (e.g. "GLM-5.3 Flash", "DeepSeek V4.1 Flash 特惠版"). Omit it for a role that runs on your own model (e.g. you coordinate).' },
              note: { type: 'string', description: 'Optional: what the user said about this role.' },
            },
            required: ['role'],
          },
        },
      },
      required: ['roles'],
    },
    async function(args: any) {
      if (!opts.sessionId) return '[ERROR] No session — roles cannot be recorded here.';
      const items: Array<{ role?: string; model?: string; note?: string }> = Array.isArray(args?.roles) ? args.roles : [];
      if (items.length === 0) return '[ERROR] roles is empty.';
      const catalog = opts.listModels();
      const resolved: TeamRole[] = [];
      const unknown: string[] = [];
      for (const it of items) {
        const role = String(it.role ?? '').trim();
        if (!role) continue;
        const rawAsked = String(it.model ?? '').trim();
        const asked = !rawAsked || SELF_MODEL_RE.test(rawAsked) ? (opts.leadModel?.() ?? '') : rawAsked;
        if (!asked) continue;
        /* 本机外部 agent (插件登记的 Codex / DeepSeek Harness …): 认出说法就记 (没装的话派发时会明确报错) */
        const ext = findExternalExecutor(asked)?.id;
        const id = ext ?? (catalog.length > 0 ? matchModel(asked, catalog) ?? (asked === opts.leadModel?.() ? asked : null) : asked);
        if (!id) { unknown.push(`${role}: "${asked}"`); continue; }
        resolved.push({ role, model: id, ...(it.note ? { note: String(it.note).slice(0, 200) } : {}) });
      }
      if (unknown.length > 0) {
        const list = catalog.slice(0, 40).map((m) => (m.name ? `${m.id} (${m.name})` : m.id)).join(', ');
        return `[ERROR] Could not match these models: ${unknown.join('; ')}. Nothing was recorded. Available: ${list}. Ask the user or pick the closest by name, then call assign_roles again.`;
      }
      /* 跟已有分工合并: 同名角色覆盖, 其余保留 (「验收换成 MiMo」只改一行) */
      const ledger = getTeamLedger();
      const prev = ledger.view(opts.sessionId).roles.filter((r) => !resolved.some((n) => n.role.toLowerCase() === r.role.toLowerCase()));
      const next = [...prev, ...resolved];
      ledger.setRoles(opts.sessionId, next);
      const extRoles = next.map((r) => ({ r, e: findExternalExecutor(r.model) })).filter((x) => x.e);
      return `Team roles recorded: ${next.map((r) => `${r.role} → ${r.model}`).join(' | ')}.\nDispatch with agent(role: "<role>", …); the model is picked from these roles. You stay the coordinator.`
        + (extRoles.length
          ? `\n${extRoles.map((x) => `"${x.r.role}"`).join(', ')} run on the user's local ${[...new Set(extRoles.map((x) => x.e!.name))].join(' / ')}: `
            + 'dispatch them with agent(role: …) exactly like other members — Mevrel runs them in the background, shows them on the team board and wakes you on delivery; '
            + 'for rework, send_message them. Do NOT run their CLI in the shell yourself, and do not write task files for them — put the whole task in the agent prompt.'
          : '');
    },
  };

  const teamStatus: Tool = {
    name: 'team_status',
    description: `Look up the team board: who is running, which files each member actually wrote, the checks they really ran (command + result), and what they claimed when delivering.
Use it before editing files a member may be working on, and before reporting results to the user (report the real checks, not the claims).`,
    parameters: {
      type: 'object',
      properties: {
        member: { type: 'string', description: 'Optional agentId (e.g. "Agent-2"). Omit for the whole team.' },
      },
    },
    async function(args: any) {
      if (!opts.sessionId) return 'No team.';
      const ledger = getTeamLedger();
      if (!ledger.hasTeam(opts.sessionId)) return 'No team yet — nothing has been dispatched and no roles are recorded.';
      return renderTeamDetail(ledger.view(opts.sessionId), Date.now(), opts.workDir, typeof args?.member === 'string' ? args.member : undefined);
    },
  };

  const waitAgents: Tool = {
    name: 'wait_agents',
    description: `Block until the next team member delivers, fails or gets stuck, then return what arrived (same content as <agent-completion>).
Use it when everything left depends on members' results and you have nothing else useful to do. Never use sleep or polling to wait.
Returns immediately if nothing is running or queued. Waits at most ${Math.round(WAIT_MAX_MS / 60_000)} minutes per call; call again to keep waiting.
Deliveries also reach you on their own while you work, so only wait when you are truly idle.`,
    parameters: {
      type: 'object',
      properties: {
        timeout_minutes: { type: 'number', description: `Optional, default and max ${Math.round(WAIT_MAX_MS / 60_000)}.` },
      },
    },
    async function(args: any, context?: { signal?: AbortSignal }) {
      if (!opts.sessionId) return 'No team.';
      const sid = opts.sessionId;
      const notifier = getBackgroundTaskNotifier();
      const busy = () => {
        const v = getTeamLedger().view(sid);
        return v.queued.size > 0 || [...v.members.values()].some((m) => !m.isLead && (m.status === 'running' || m.status === 'stalled'));
      };
      const take = () => notifier.drainMatchingForSession(sid, isTeamNotification).map((n) => n.xml).filter(Boolean);
      const ready = take();
      if (ready.length > 0) return ready.join('\n');
      if (!busy()) return 'Nothing to wait for: no member is running or queued.';
      const mins = Number(args?.timeout_minutes);
      const timeoutMs = Number.isFinite(mins) && mins > 0 ? Math.min(mins * 60_000, WAIT_MAX_MS) : WAIT_MAX_MS;
      const started = Date.now();
      const r = await notifier.waitForMatching(sid, isTeamNotification, timeoutMs, context?.signal);
      /* 同一批常常前后脚交付: 到了之后再等一小会儿, 一起带回去 */
      if (r === 'arrived') await new Promise((res) => setTimeout(res, 1500));
      const got = take();
      if (got.length > 0) return got.join('\n');
      if (r === 'aborted') return 'Stopped waiting (interrupted).';
      const current = getTeamLedger().view(sid);
      const running = [...current.members.values()].filter(m => !m.isLead && m.status === 'running');
      if (!busy()) return 'Nothing to wait for: no member is running or queued.';
      return JSON.stringify({
        wait_outcome: 'timeout', running_members: running.length, waited_ms: Date.now() - started,
        summary: renderTeamSummary(current, Date.now(), opts.workDir),
      });
    },
  };

  return opts.offerWait ? [assignRoles, teamStatus, waitAgents] : [assignRoles, teamStatus];
}

/* ─────────────── 写文件时的轻提醒 ─────────────── */

/**
 * 写文件工具返回结果后附的一句 (不拦): 这个文件有**还在跑**的别的成员也在改。
 * 写的人是谁: 子 agent 里 currentSubAgentSessionId() 给出它的 agentId; 不在子 agent 里就是统筹。
 * 团队是谁: 子 agent 是在统筹的工具调用里起的, 会话作用域继承统筹 —— currentSessionScopeId() 就是团队 id。
 */
export function teamWriteNote(rawPaths: string[]): string {
  try {
    const teamId = currentSessionScopeId();
    const ledger = getTeamLedger();
    if (!teamId || !ledger.hasTeam(teamId)) return '';
    const me = currentSubAgentSessionId() ?? LEAD_MEMBER_ID;
    const workDir = currentSessionWorkspaceRoot();
    const notes: string[] = [];
    for (const raw of rawPaths) {
      const p = normalizeTeamPath(raw, workDir);
      if (!p) continue;
      const others = ledger.runningWritersOf(teamId, p, me);
      if (others.length > 0) notes.push(renderWriteConflictNote(others, p, workDir));
    }
    return notes.join('\n');
  } catch {
    return '';
  }
}

/* ─────────────── 每轮提醒: 只在团队情况真的变了时注入 ─────────────── */

const lastSignature = new Map<string, string>();

function signature(view: TeamView): string {
  const members = [...view.members.values()].filter((m) => !m.isLead)
    .map((m) => `${m.memberId}:${m.status}:${[...m.files.keys()].sort().join(',')}:${m.lastCheck ? `${m.lastCheck.command}=${m.lastCheck.ok}` : ''}`);
  return `${view.roles.map((r) => `${r.role}=${r.model}`).join('|')}#${members.join(';')}#q${view.queued.size}`;
}

export const STALL_MS = 8 * 60_000;
const SWEEP_MS = 60_000;

export function sweepTeamStalls(now: number, lastSweepAt: number, notify: (teamId: string, xml: string) => void): void {
  const ledger = getTeamLedger();
  if (lastSweepAt > 0 && now - lastSweepAt > SWEEP_MS * 3) {
    ledger.resetActivityClocks();
    /* 醒来先报平安; 别的 runtime 也刚醒, 这一轮不判它们的成员「不在了」 */
    ledger.heartbeat();
    return;
  }
  /* 报平安 + 认出派它的 runtime 已经没了的成员 (标中断, 不再算在跑) —— 要在判卡住之前, 死掉的不该再叫醒统筹 */
  ledger.heartbeat();
  ledger.dropGone();
  for (const { teamId, member } of ledger.allRunning()) {
    const idle = now - member.lastActivityAt;
    if (idle < STALL_MS) continue;
    ledger.memberStalled(teamId, member.memberId, idle);
    notify(teamId, `<team-alert member="${member.memberId}">${member.memberId}${member.role ? ` (${member.role} · ${member.model ?? ''})` : ''} has had no activity for ${Math.round(idle / 60_000)} min. It may be stuck (model route down, or a hung command). Decide: wait, send_message to ask, stop_agent, or re-dispatch with another model. Check team_status first.</team-alert>`);
  }
}

/* 开机叫醒被打断的团队 (wakeInterruptedTeams) 11-15 删掉: 用户关了应用, 成员断了就是断了 ——
 * 看板照实写「中断」, 要接着干用户点「继续」。原来一次 dev 重启就让统筹自己起一轮、接着派活花钱。 */

let installed = false;

/** 宿主启动时调一次 (重复调用无害) */
export function installTeamBoardReminders(workDirOf: (sessionId: string) => string | undefined = () => undefined): void {
  if (installed) return;
  installed = true;
  let lastSweepAt = 0;
  const timer = setInterval(() => {
    const now = Date.now();
    try {
      sweepTeamStalls(now, lastSweepAt, (teamId, xml) => {
        getBackgroundTaskNotifier().enqueueMessageForSession(teamId, xml, {
          kind: 'agent', command: 'team-watch', status: 'failed',
          osNotice: { title: 'Team member may be stuck', body: xml.replace(/<[^>]+>/g, '').slice(0, 120) },
        });
      });
    } catch { /* 看门狗不能影响主流程 */ }
    lastSweepAt = now;
  }, SWEEP_MS);
  (timer as { unref?: () => void }).unref?.();
  registerTurnReminderSource('team-board', ({ sessionId }) => {
    const ledger = getTeamLedger();
    const who = ledger.resolve(sessionId);
    if (!who || who.memberId !== LEAD_MEMBER_ID) return null;
    const view = ledger.view(who.teamId);
    const sig = signature(view);
    if (lastSignature.get(sessionId) === sig) return null;
    lastSignature.set(sessionId, sig);
    return renderTeamSummary(view, Date.now(), workDirOf(sessionId)) || null;
  });
  /* 成员交付在统筹这一轮还没结束时就送到 (排在看板后面, 看板已是新的) */
  registerTurnReminderSource('team-inbox', ({ sessionId }) => {
    const who = getTeamLedger().resolve(sessionId);
    if (!who || who.memberId !== LEAD_MEMBER_ID) return null;
    const xml = getBackgroundTaskNotifier().drainMatchingForSession(sessionId, isTeamNotification).map((n) => n.xml).filter(Boolean);
    return xml.length > 0 ? xml.join('\n') : null;
  });
}

/** 测试用 */
export function __resetTeamBoardReminderState(): void {
  lastSignature.clear();
}
