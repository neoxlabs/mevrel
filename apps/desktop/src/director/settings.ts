/**
 * Director 总控配置 (I-01 / I-02 → 11-29 9.7「调度」页):
 *   总开关 + 统筹 (开工前问不问 / 派多派少) + 默认分工 (角色 → 账号, 没写 = 自动) + 规则 (换家审查轮数 / 额度底线 / 连败换人 / 合并 / 并发)。
 *   存 ~/.neox/director/settings.json; 开着时 Code 模式的提示词多一段「先排阵容再派活」, 规则照这里写进那一段。
 *   优先级: 这一轮对话里说的 > 仓库记住的 (projects.json) > 这里的默认分工 > 自动。
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { neoxHome } from '@mevrel/kernel/platform/neoxHome.js';
import { DEFAULT_ROSTER, renderRoster, type Roster } from './roster.js';

export type DirectorConfirm = 'always' | 'big' | 'never';
export type DirectorSpread = 'less' | 'balanced' | 'more';
export type DirectorMerge = 'auto' | 'ask';

export type DirectorSettings = {
  enabled: boolean;
  /** 开工前: 每次问 / 中大任务问 (默认) / 直接开工 */
  confirm: DirectorConfirm;
  /** 派活: 少派 (能自己做就自己做) / 平衡 / 多派 */
  spread: DirectorSpread;
  /** 默认分工: 角色 (plan / implement / …) → 账号 id; 没写 = 自动 */
  roles: Record<string, string>;
  /** 换家审查 + 最多几轮 */
  review: boolean;
  reviewRounds: 1 | 2 | 3;
  /** 额度剩不到 N% 就不派新活 */
  quotaFloor: 5 | 10 | 20;
  /** 同一步连败几次换人 */
  failSwitch: 1 | 2 | 3;
  merge: DirectorMerge;
  /** 同时最多几家在跑; 0 = 不限 */
  maxParallel: 0 | 2 | 3 | 4;
};

export const DIRECTOR_DEFAULTS: DirectorSettings = {
  enabled: false, confirm: 'big', spread: 'balanced', roles: {},
  review: true, reviewRounds: 3, quotaFloor: 10, failSwitch: 2, merge: 'auto', maxParallel: 3,
};

const file = () => path.join(neoxHome('director'), 'settings.json');

const pick = <T>(v: unknown, ok: readonly T[], d: T): T => (ok.includes(v as T) ? (v as T) : d);

/** 任意输入 (文件 / IPC 补丁) → 合法的一份; 认不出的字段回默认 */
export function normalizeDirectorSettings(j: unknown, base: DirectorSettings = DIRECTOR_DEFAULTS): DirectorSettings {
  const o = (j && typeof j === 'object' ? j : {}) as Record<string, unknown>;
  const roles: Record<string, string> = {};
  const rawRoles = o.roles && typeof o.roles === 'object' ? (o.roles as Record<string, unknown>) : base.roles;
  for (const [k, v] of Object.entries(rawRoles)) if (typeof v === 'string' && v && k.length < 32) roles[k] = v;
  return {
    enabled: typeof o.enabled === 'boolean' ? o.enabled : base.enabled,
    confirm: pick(o.confirm, ['always', 'big', 'never'] as const, base.confirm),
    spread: pick(o.spread, ['less', 'balanced', 'more'] as const, base.spread),
    roles,
    review: typeof o.review === 'boolean' ? o.review : base.review,
    reviewRounds: pick(o.reviewRounds, [1, 2, 3] as const, base.reviewRounds),
    quotaFloor: pick(o.quotaFloor, [5, 10, 20] as const, base.quotaFloor),
    failSwitch: pick(o.failSwitch, [1, 2, 3] as const, base.failSwitch),
    merge: pick(o.merge, ['auto', 'ask'] as const, base.merge),
    maxParallel: pick(o.maxParallel, [0, 2, 3, 4] as const, base.maxParallel),
  };
}

export function readDirectorSettings(f = file()): DirectorSettings {
  try {
    return normalizeDirectorSettings(JSON.parse(fs.readFileSync(f, 'utf8')));
  } catch {
    return { ...DIRECTOR_DEFAULTS, roles: {} };
  }
}

/** 补丁合并: roles 整份替换 (界面每次给全量), 其余逐项; 非法值忽略 */
export function writeDirectorSettings(patch: Partial<DirectorSettings>, f = file()): DirectorSettings {
  const cur = readDirectorSettings(f);
  const next = normalizeDirectorSettings({ ...cur, ...patch }, cur);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify(next, null, 2), { mode: 0o600 });
  return next;
}

/** 规则那几行 (跟着设置变); 默认值时就是原来那几句 */
function ruleLines(s: DirectorSettings, zh: boolean): string[] {
  const rounds = s.reviewRounds;
  const out: string[] = [];
  if (zh) {
    out.push(s.spread === 'less'
      ? '- 能自己做完的就自己做 (几个文件以内都算小活); 真要多家分工的大任务才排阵容。'
      : s.spread === 'more'
        ? '- 除了一两处修改的小活, 都先排阵容分给本机各家, 互不依赖的步骤尽量并行。'
        : '- 几处修改就能做完的小活: 自己做。');
    out.push(s.confirm === 'always'
      ? '- 排阵容: 先调 director_lineup(action="propose", task=…), 界面把它画成卡片; 每次都等用户点「开始」(或说按这个来) 再派。'
      : s.confirm === 'never'
        ? '- 排阵容: 先调 director_lineup(action="propose", task=…), 界面把它画成卡片; 用户说过不用确认, 排好直接按它派, 不等点「开始」。'
        : '- 更大的任务: 先调 director_lineup(action="propose", task=…) 排阵容, 界面会把它画成卡片; 中大任务等用户点「开始」(或说按这个来), 小一点的排好直接派。');
    out.push('- 派活: 按 steps 顺序用 agent(model: step.dispatchAs, prompt: 自足的任务书) 派出去, 互不依赖的步骤并行'
      + (s.maxParallel ? `, 同时最多 ${s.maxParallel} 家在跑。` : '。'));
    out.push(s.review
      ? `- 写完交给 reviewer 换家审查, 审查回来用 director_review 记下 (高 / 中 / 低), 照它给的下一步: 退回原作者改、通过就合并, ${rounds} 轮还不过就交给用户。`
      : '- 用户关了换家审查: 写完不派审查, 自己看一眼测试 / 编译过了就合并。');
    out.push(s.merge === 'ask'
      ? '- 合并: 各家交付的 worktree 分支用 director_merge 先 predict, 把会合哪些、有没有冲突告诉用户, 用户说合再 merge (按依赖顺序); 冲突退回作者在自己的分支上解决。'
      : '- 合并: 各家交付的 worktree 分支用 director_merge 先 predict 再 merge (按依赖顺序); 冲突退回作者在自己的分支上解决。');
    out.push(`- 某家额度到线 (成员暂停原因是额度, 或剩不到 ${s.quotaFloor}%) 或同一步连着失败 ${s.failSwitch} 次: 重新 propose 一次 (到线的那家会被排开), 把这一步交给下一家, 用一句话告诉用户换了谁、为什么。`);
  } else {
    out.push(s.spread === 'less'
      ? '- Do it yourself whenever you can (a handful of files counts as small); only propose a lineup for work that really needs several agents.'
      : s.spread === 'more'
        ? '- Except for one- or two-edit tasks, propose a lineup and spread the work across the local agents, running independent steps in parallel.'
        : '- Small tasks that take a few edits: do them yourself.');
    out.push(s.confirm === 'always'
      ? '- Lineup: call director_lineup(action="propose", task=…) first; the UI renders it as a card. Always wait for the user to confirm before dispatching.'
      : s.confirm === 'never'
        ? '- Lineup: call director_lineup(action="propose", task=…) first; the UI renders it as a card. The user opted out of confirming — dispatch right away.'
        : '- Bigger tasks: call director_lineup(action="propose", task=…) first; the UI renders it as a card. Wait for the user to confirm medium/large ones; smaller ones can go right away.');
    out.push('- Dispatch the steps in order with agent(model: step.dispatchAs, prompt: a self-contained brief), independent steps in parallel'
      + (s.maxParallel ? `, at most ${s.maxParallel} agents running at once.` : '.'));
    out.push(s.review
      ? `- Then hand the result to the reviewer (a different vendor), record its findings with director_review (high / medium / low) and follow the next step it returns: rework by the author, merge on pass, hand over to the user after ${rounds} rounds.`
      : '- The user turned cross-vendor review off: no review step — merge once tests / build pass.');
    out.push(s.merge === 'ask'
      ? '- Merging: run director_merge predict on the agents\' worktree branches, tell the user what would merge and any conflicts, and merge (in dependency order) only after they say so; on conflict send it back to the author to resolve on their branch.'
      : '- Merging: bring the agents\' worktree branches back with director_merge — predict first, then merge in dependency order; on conflict send it back to the author to resolve on their branch.');
    out.push(`- If an agent hits its quota (member paused for rate limit, or under ${s.quotaFloor}% left) or the same step fails ${s.failSwitch} time${s.failSwitch > 1 ? 's' : ''} in a row: propose again (the capped one drops out), hand the step to the next agent, and tell the user in one line who took over and why.`);
  }
  return out;
}

/**
 * 分工那几行 (11-29 动态调配): 角色 → 成员, 一行一个 (最多 8 行, 提示词不随用量变长)。
 *   没有任何成员 (全自动) 时只给一句怎么改。
 */
function rosterLines(zh: boolean, r: Roster): string[] {
  const any = r.roles.some((x) => x.members.length);
  const edit = zh
    ? '- 用户说以后谁干什么 (「Claude 额度少只做规划」「杂活给 DeepSeek」「审查加上 Gemini」) → director_roster_edit; 只管这一次的用 director_lineup(action="pin")。'
    : '- When the user says who should do what from now on ("Claude only plans", "chores go to DeepSeek", "add Gemini to review") → director_roster_edit; one-off changes use director_lineup(action="pin").';
  if (!any) return [edit];
  return [
    zh ? '- 用户定的分工 (角色 — 成员按优先顺序, ×N = 同时最多几个):' : '- The user\'s roster (role — members in order of preference, ×N = at most N at once):',
    renderRoster(r, zh).split('\n').map((l) => `  ${l}`).join('\n'),
    zh
      ? '- 派给有成员的角色: agent(role: "<角色名>", prompt: 自足的任务书, 带上那一行的职责), 不写 model —— 运行时按额度和空位从成员里挑, 额度到线 / 满了自动换下一个。大活拆成互不依赖的几块, 同一角色一次派几个并行, 会分到不同成员上。写「自动」的角色照阵容派。'
      : '- For roles with members: agent(role: "<role name>", prompt: a self-contained brief including that role\'s duty) with no model — the runtime picks a member by quota and free slots and moves on when one is capped or full. Split big work into independent pieces and dispatch several for the same role at once; they spread across members. "auto" roles follow the lineup.',
    edit,
  ];
}

/** 开着时加进 Code 模式系统提示词的一段 (指向能力, 不写禁令) */
/** plan = 这个项目用的方案名 (默认方案不写) */
export function directorPromptSection(language: 'zh' | 'en', s: DirectorSettings = readDirectorSettings(), roster: Roster = DEFAULT_ROSTER, plan?: string): string {
  const zh = language === 'zh';
  return zh
    ? [
      '## Director (编排) 已打开',
      '用户希望本机的编码 Agent (agent 工具里列出的 Codex / Claude Code / Antigravity 等, 走用户自己的订阅) 一起分工。',
      ...(plan ? [`- 这个项目用方案「${plan}」(下面的规则和分工都是它的)。`] : []),
      ...ruleLines(s, true),
      ...rosterLines(true, roster),
      '- 按阵容派给某一家时 agent 调用**必须写 model** (= dispatchAs, 如 antigravity / codex); 按角色派时写 role、不写 model。两样都不写就成了 Mevrel 自己的子 agent —— 不走用户的订阅、不进隔离副本, 直接改工作区。',
      '- 用户说「第 N 步让 X 重跑」/「第 N 步换 Y 重跑」: 只重派这一步 (同一份任务书, model 用对应的 dispatchAs), 别的步骤不动; 换人时不要续上原来那家的会话。',
      '- 运行中用户插话改计划 (「测试别做了」「加一步文档」「实现换给 agy」): 需要就先 pin, 再 director_lineup(action="propose", task=改后的完整任务, revise=true), 计划卡原地更新; 已完成的步骤不重做, 只派新增或换了人的步骤, 不要的就停掉。',
    ].join('\n')
    : [
      '## Director (orchestration) is on',
      "The user wants the coding agents on this machine (Codex / Claude Code / Antigravity … listed in the agent tool, on the user's own subscriptions) to share the work.",
      ...(plan ? [`- This project uses the plan "${plan}" (the rules and roster below are its own).`] : []),
      ...ruleLines(s, false),
      ...rosterLines(false, roster),
      '- When dispatching a lineup step to a specific agent the agent call **must set model** (= dispatchAs, e.g. antigravity / codex); when dispatching by role, set role and no model. With neither it becomes a Mevrel sub-agent — not the user\'s subscription, no isolated worktree, it edits the workspace directly.',
      '- When the user says "re-run step N with X" / "re-run step N with Y instead": re-dispatch only that step (same brief, model = the matching dispatchAs), leave the other steps alone; when switching agents, do not resume the previous agent\'s session.',
      '- When the user changes the plan mid-run ("skip the tests" / "add a docs step" / "give implement to agy"): pin if needed, then director_lineup(action="propose", task=<the full updated task>, revise=true); the plan card updates in place. Do not redo finished steps — dispatch only new or reassigned ones and stop the ones no longer wanted.',
    ].join('\n');
}
