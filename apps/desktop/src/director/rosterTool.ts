
import type { Tool } from '@mevrel/kernel/types/index.js';
import { ToolCategory, ToolPermission } from '@mevrel/kernel/types/permissions.js';
import { defaultMax, liveRuns, memberName, patchRoster, renderRoster, type RosterMember } from './roster.js';
import {
  DEFAULT_PLAN_ID, bindProject, createPlan, findPlan, planFor, projectsOf, readPlans, repoKey, rosterOf, setPlanRoles, writePlans,
} from './plans.js';
import { readDirectorSettings } from './settings.js';
import { activeFor } from './active.js';

export const ROSTER_TOOL_NAME = 'director_roster';
export const ROSTER_EDIT_TOOL_NAME = 'director_roster_edit';
export const STATUS_TOOL_NAME = 'director_status';

export function runRosterRead(args: { plan?: string }, cwd: string | undefined, file?: string): string {
  const s = readPlans(file);
  const current = planFor(s, cwd);
  const p = args?.plan ? findPlan(s, args.plan) : current;
  if (!p) return `没有叫「${args.plan}」的方案。现有: ${s.plans.map((x) => x.name).join(' / ')}`;
  const live = liveRuns();
  return JSON.stringify({
    plan: p.name,
    thisProjectUses: current.name,
    roles: p.roles.map((x) => ({
      name: x.name, duty: x.duty ?? null, auto: x.members.length === 0,
      members: x.members.map((m) => ({ use: m.use, name: memberName(m.use), max: m.max ?? defaultMax(m.use), running: live.filter((l) => l.use === m.use).length })),
    })),
    plans: s.plans.map((x) => ({ name: x.name, projects: x.id === DEFAULT_PLAN_ID ? 'others' : projectsOf(s, x.id).length })),
    text: renderRoster(rosterOf(p), true),
  });
}

type EditArgs = {
  plan?: string;
  roles?: Array<{ name: string; duty?: string; members?: Array<string | RosterMember>; rename?: string }>;
  remove?: string[];
  create_plan?: string;
  use_for_this_project?: boolean;
};

export function runRosterEdit(args: EditArgs, cwd: string | undefined, file?: string): string {
  if (!args?.roles?.length && !args?.remove?.length && !args?.create_plan && !args?.use_for_this_project) return 'roles / remove / create_plan / use_for_this_project 至少给一个。';
  let s = readPlans(file);
  const out: string[] = [];
  /* 先定改哪个方案: 新建的 > 点名的 > 这个项目正在用的 */
  let p = args.plan ? findPlan(s, args.plan) : planFor(s, cwd);
  if (args.plan && !p && !args.create_plan) return `没有叫「${args.plan}」的方案。现有: ${s.plans.map((x) => x.name).join(' / ')}。要新建就用 create_plan。`;
  if (args.create_plan) {
    const r = createPlan(s, args.create_plan, (p ?? planFor(s, cwd)).id, readDirectorSettings(), 'agent');
    if ('error' in r) return r.error;
    s = r.store; p = r.plan;
    out.push(`新建了方案「${p.name}」(从「${(args.plan ? findPlan(s, args.plan) : planFor(s, cwd))?.name ?? '默认'}」复制)。`);
  }
  if (args.roles?.length || args.remove?.length) {
    s = setPlanRoles(s, p!.id, patchRoster(rosterOf(p!), { roles: args.roles, remove: args.remove }, 'agent'), 'agent');
    out.push(`改了方案「${p!.name}」的分工。`);
  }
  if (args.use_for_this_project && cwd) {
    s = bindProject(s, cwd, p!.id);
    out.push(`这个项目 (${repoKey(cwd).split('/').pop()}) 改用「${p!.name}」。`);
  }
  s = writePlans(s, file);
  const now = findPlan(s, p!.id)!;
  return `${out.join(' ')} Agent Hub → 调度 里能看到:\n${renderRoster(rosterOf(now), true)}`;
}

const MEMBER_DESC = 'A local coding agent (codex / claude_code / antigravity / kimi_code / opencode / pi / deepseek_harness — the names in the agent tool work too) '
  + 'or a Mevrel model id (e.g. a cheap model for chores). Order = preference.';

export function createRosterTools(getCwd: () => string | undefined = () => undefined): Tool[] {
  const read: Tool = {
    name: ROSTER_TOOL_NAME,
    description: 'The Director plan this project uses (plans are named rosters + rules, reusable across projects): each role (规划 / 实现 / 审查 / custom) → its ordered members, '
      + 'per-member parallel cap and how many are running now, plus the other plans. Pass plan=<name> to look at another plan. '
      + 'Dispatch work for a role with agent(role: "<role name>", prompt: …) and no model — the runtime picks the first member with quota and a free slot.',
    parameters: { type: 'object', properties: { plan: { type: 'string', description: 'Plan name; omit = the one this project uses.' } }, additionalProperties: false },
    group: 'agent', isReadOnly: true, parallelSafety: 'safe', resultType: 'contextual', timeoutMs: 5_000,
    permission: { category: ToolCategory.SYSTEM, defaultPermission: ToolPermission.ALLOW, permissionReason: '读本机的 Director 方案和分工', allowInAskMode: true },
    function: (args: { plan?: string }) => runRosterRead(args, getCwd()),
  };
  const edit: Tool = {
    name: ROSTER_EDIT_TOOL_NAME,
    description: 'Change who does what from now on, per plan. By default edits the plan THIS project uses (which may be shared with other projects). '
      + '"Claude 额度少, 只让它规划" → roles=[{name:"规划", members:["claude_code"]}]; "DeepSeek 便宜, 杂活给它" → roles=[{name:"杂活", duty:"改文案、补注释、格式化", members:["deepseek_harness"]}]. '
      + 'If the user wants the change ONLY for this project and the project shares a plan, create one: create_plan="<name>", use_for_this_project=true, plus the roles. '
      + '"这个项目用省钱方案" → plan="省钱", use_for_this_project=true. Same-name roles are replaced (omitted fields kept); `remove` deletes roles. '
      + 'For a one-off ("这次全给 Codex") use director_lineup pin instead.',
    parameters: {
      type: 'object',
      properties: {
        plan: { type: 'string', description: 'Plan to edit / use (name). Omit = the plan this project uses.' },
        create_plan: { type: 'string', description: 'Create a new plan with this name, copied from `plan` (or this project\'s plan), then apply the edits to it.' },
        use_for_this_project: { type: 'boolean', description: 'Make this project use the plan.' },
        roles: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string', description: 'Role name in the user\'s words, short (规划 / 实现 / 审查 / 杂活 / 写测试 …).' },
              duty: { type: 'string', description: 'One sentence: what this role does and delivers. Goes into the brief.' },
              members: {
                type: 'array', description: MEMBER_DESC + ' Empty = auto.',
                items: { anyOf: [{ type: 'string' }, { type: 'object', properties: { use: { type: 'string' }, max: { type: 'number', description: 'At most this many running at once (default 2 for local agents, 4 for Mevrel models).' } }, required: ['use'] }] },
              },
              rename: { type: 'string', description: 'New name for this role.' },
            },
            required: ['name'],
          },
        },
        remove: { type: 'array', items: { type: 'string' }, description: 'Role names to delete.' },
      },
      additionalProperties: false,
    },
    group: 'agent', isReadOnly: false, parallelSafety: 'unsafe', resultType: 'contextual', timeoutMs: 5_000,
    /* 改的是以后每次派活给谁 —— 用户点头才落盘 */
    permission: { category: ToolCategory.SYSTEM, defaultPermission: ToolPermission.ASK, permissionReason: '修改 Director 方案 / 分工 (以后派活按它挑人)', allowInAskMode: false },
    function: (args: EditArgs) => runRosterEdit(args, getCwd()),
  };
  const status: Tool = {
    name: STATUS_TOOL_NAME,
    description:
      'What the user\'s local coding agents look like right now: installed / signed in / plan / quota left per account, runs and tokens in the last 24 hours, '
      + 'plus the Director rules this project uses. Use for "Codex 还剩多少额度" / "今天派了几次" / "现在谁能用".',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    group: 'agent', isReadOnly: true, parallelSafety: 'safe', resultType: 'contextual', timeoutMs: 20_000,
    permission: { category: ToolCategory.SYSTEM, defaultPermission: ToolPermission.ALLOW, permissionReason: '读本机各编码 Agent 的状态和用量 (不出网)', allowInAskMode: true },
    function: () => runStatusTool(Date.now(), getCwd()),
  };
  return [read, edit, status];
}

/* ── director_status ─────────────────────────────────────────────── */

let statusCache: { at: number; key: string; text: string } | null = null;

export async function runStatusTool(now = Date.now(), cwd?: string): Promise<string> {
  /* 探测各家要几秒: 30 秒内复用 (同一轮里模型常连着问) */
  const key = cwd ?? '';
  if (statusCache && statusCache.key === key && now - statusCache.at < 30_000) return statusCache.text;
  const [{ directorOverview }, { readLedger }, { usedPercentOf }] = await Promise.all([
    import('./overview.js'), import('./ledger.js'), import('./lineupTool.js'),
  ]);
  const ov = await directorOverview({ now });
  const ledger = readLedger({ since: now - 86_400_000, until: now });
  const tok = (u: { input: number | null; output: number | null }) => (u.input ?? 0) + (u.output ?? 0);
  const agents = ov.filter((v) => v.install.installed).map((v) => ({
    vendor: v.vendor,
    accounts: v.accounts.map((a) => {
      const used = usedPercentOf(a, now);
      const runs = ledger.filter((r) => r.accountId === a.account.id);
      return {
        id: a.account.id,
        signedIn: a.login.loggedIn,
        plan: a.plan?.label ?? a.login.plan ?? null,
        leftPercent: used == null ? null : Math.max(0, Math.round(100 - used)),
        resetsAt: a.rateLimits?.primary?.resetsAt ? new Date(a.rateLimits.primary.resetsAt).toISOString() : null,
        last24h: { runs: runs.length, failed: runs.filter((r) => !r.ok).length, tokens: runs.reduce((n, r) => n + tok(r.usage), 0) },
      };
    }),
  }));
  const a = activeFor(cwd);
  const s = a.settings;
  const text = JSON.stringify({
    director: { enabled: s.enabled, plan: a.plan.name, review: s.review ? s.reviewRounds : 0, quotaFloorPercent: s.quotaFloor, maxParallel: s.maxParallel || null, merge: s.merge },
    roster: renderRoster(a.roster, true),
    agents,
    notInstalled: ov.filter((v) => !v.install.installed).map((v) => v.vendor),
  });
  statusCache = { at: now, key, text };
  return text;
}

export function __resetStatusCache(): void { statusCache = null; }
