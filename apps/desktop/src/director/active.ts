/**
 * 某个工作目录现在生效的 Director 配置: 用哪个方案 → 它的分工 + 规则 (方案规则叠在全局设置上)。
 * 提示词、运行时挑人、工具、调度页都从这里取, 保证说的是同一份。
 */

import { readDirectorSettings, directorPromptSection, type DirectorSettings } from './settings.js';
import { effectiveSettings, planFor, readPlans, rosterOf, type Plan } from './plans.js';
import type { Roster } from './roster.js';

export function activeFor(cwd?: string | null, files?: { plans?: string; settings?: string }): { plan: Plan; settings: DirectorSettings; roster: Roster } {
  const plan = planFor(readPlans(files?.plans), cwd);
  return { plan, settings: effectiveSettings(readDirectorSettings(files?.settings), plan), roster: rosterOf(plan) };
}

export function directorSectionFor(language: 'zh' | 'en', cwd?: string | null): string {
  const a = activeFor(cwd);
  return directorPromptSection(language, a.settings, a.roster, a.plan.id === 'default' ? undefined : a.plan.name);
}

/** 运行时挑人用: Director 关着 (全局开关) 就不管 */
export function pickerResolve(cwd?: string): { roster: Roster; floor: number } | null {
  if (!readDirectorSettings().enabled) return null;
  const a = activeFor(cwd);
  return { roster: a.roster, floor: a.settings.quotaFloor };
}
