/**
 * Director 工具包 + 提示词段, 给不走桌面插件引导 (pluginIntegration) 的宿主用 —— 目前是 CLI (K-04)。
 *
 *   桌面端在 plugins/pluginIntegration.ts 的 registerDirectorPack 里登记同一个包 (同 id / 同工具 / 同一段提示词),
 *   CLI 的 runtime 跑在自己的 worker 线程里, 到不了那份引导, 所以在这里按 Director 开关同步:
 *     开着 → 登记 director 包 (director_lineup / review / merge / sessions) + 「大活先排阵容」那段提示词;
 *     关了 → 撤掉包 (提示词段本来就每轮现读开关)。
 *   createTools 是同步的: ToolTreeEngine.hydrateDynamicPacks 只收同步返回的工具, 异步的会被跳过。
 *
 *   只给 CLI 调 —— 桌面端的包由 pluginIntegration 常驻登记, 这里的「关了就撤」不能在桌面进程里跑。
 */

import { toolPackRegistry } from '@mevrel/core/tools/packs/toolPack.js';
import { registerSection } from '@mevrel/core/runtime/prompts/sectionRegistry.js';
import { getWorkspaceRoot } from '@mevrel/core/tools/workspace/pathHelpers.js';
import { createLineupTool, LINEUP_TOOL_NAME } from './lineupTool.js';
import { createReviewTool, REVIEW_TOOL_NAME } from './reviewTool.js';
import { createMergeTool, MERGE_TOOL_NAME } from './mergeEngine.js';
import { createSessionsTool, SESSIONS_TOOL_NAME } from './sessionImport.js';
import { createRosterTools, ROSTER_EDIT_TOOL_NAME, ROSTER_TOOL_NAME, STATUS_TOOL_NAME } from './rosterTool.js';
import { registerRosterPicker } from './roster.js';
import { readDirectorSettings } from './settings.js';
import { directorSectionFor, pickerResolve } from './active.js';

export const DIRECTOR_PACK_ID = 'director';
export const DIRECTOR_TOOL_NAMES = [LINEUP_TOOL_NAME, REVIEW_TOOL_NAME, MERGE_TOOL_NAME, SESSIONS_TOOL_NAME, ROSTER_TOOL_NAME, ROSTER_EDIT_TOOL_NAME, STATUS_TOOL_NAME];

let sectionRegistered = false;

function registerPack(getCwd: () => string): void {
  toolPackRegistry.register({
    id: DIRECTOR_PACK_ID,
    label: 'Director',
    icon: '🎬',
    description: 'Director: suggest and remember which local coding agent (Codex / Claude Code / Antigravity …, on the user\'s own subscriptions) plans, implements and reviews a task; change the lineup from chat. Dispatch with agent(model: …).',
    useFor: 'A coding task big enough to split across the user\'s coding agents (Codex, Claude Code, Antigravity / Gemini, Kimi …), or the user changes who does what: 「这次全给 Codex」「以后测试都给 Codex」「审查别用 Gemini」.',
    group: 'agent',
    tier: 'primary',
    keywords: ['director', '编排', '阵容', '分工', '派活', 'codex', 'claude code', 'antigravity', 'agy', 'gemini', 'deepseek', '审查', '规划', '杂活', '换人', '全给', '合并', '接着', '会话', 'continue session', 'roster', '角色', '额度', '用量', '还剩'],
    modes: ['code'],
    toolNames: [...DIRECTOR_TOOL_NAMES],
    /* 排阵容 → 记审查 → 合并是一条流程, 一起解锁 */
    unlockTogether: true,
    createTools: () => [createLineupTool(getCwd), createReviewTool(), createMergeTool(getCwd), createSessionsTool(getCwd), ...createRosterTools(getCwd)],
  });
  registerRosterPicker({ resolve: pickerResolve });
}

/**
 * 按 Director 开关登记 / 撤掉 director 包。幂等, 每轮对话前调一次也只读一个小文件。
 * 返回现在是否开着。
 */
export function syncDirectorPack(opts: { enabled?: boolean; getCwd?: () => string } = {}): boolean {
  const enabled = opts.enabled ?? readDirectorSettings().enabled;
  if (!sectionRegistered) {
    sectionRegistered = true;
    /* 跟桌面同名同算法: 已经登记过的会被原样替换, 不会出两段 */
    registerSection({
      name: 'director',
      layer: 'volatile',
      compute: (i) => directorSectionFor(i.language, i.workDir),
      enabledWhen: (i) => (i.agentMode ?? 'code') === 'code' && readDirectorSettings().enabled,
    });
  }
  const has = !!toolPackRegistry.get(DIRECTOR_PACK_ID);
  if (enabled && !has) registerPack(opts.getCwd ?? (() => getWorkspaceRoot()));
  if (!enabled && has) toolPackRegistry.unregister(DIRECTOR_PACK_ID);
  return enabled;
}
