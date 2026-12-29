/**
 * Director 的「调度大脑」插槽 —— 共享代码唯一碰到商业能力的地方 (跟 modeModules / uiSlots 同一个套路)
 *
 *   开源版: 只有适配层 (探测 / 登录 / 用量账 / 代改设置), 手动派活; 这个插槽空着, 所有调用方都得能处理 null。
 *   商业版: 主进程发行版入口 (ui/electron/mainEdition.ts) 调 registerDirectorBrain, 接上 director-pro 的
 *           套餐表 / 额度模型 / 主力推断 / 换人规则。共享代码**不许** import director-pro (边界闸会拦)。
 */

import type { ClaudeLocalUsage } from './claudeLocalUsage.js';
import type { LoginState } from './login.js';
import type { RateLimitInfo, RunUsage } from './usageMeter.js';
import type { DirectorVendor } from './vendors.js';

/** 一个账号交给大脑时的样子 (都来自本机文件和账本, 不联网) */
export type BrainAccountInput = {
  accountId: string;
  vendor: DirectorVendor;
  installed: boolean;
  login: LoginState;
  rateLimits: RateLimitInfo | null;
  /** Claude: 本机会话记录里的 5 小时块 / 周窗口 token (A-17); 没有新鲜的额度事件时大脑拿它按套餐估已用 % */
  localUsage?: ClaudeLocalUsage | null;
  /** 账本里这个账号最近的运行 (估算一次任务吃掉多少额度) */
  recentRuns?: Array<{ at: number; usage: RunUsage; ok: boolean }>;
  /** 用户在对话里关掉的 / 钉死的 */
  disabled?: boolean;
};

export type BrainPlan = { planId: string; label: string; weeklyTokens: number | null; monthlyUsd: number | null };

export type BrainAccountAdvice = {
  accountId: string;
  plan: BrainPlan | null;
  /** 主力 / 备选 / 只做兜底 (按量) / 用不了 */
  role: 'main' | 'backup' | 'fallback' | 'unavailable';
  /** ok / 提醒 (≥80%) / 换人 (≥95%) / 等重置 */
  quota: 'ok' | 'warn' | 'switch' | 'wait' | 'unknown';
  /** 一句给人看的原因 */
  reason?: string;
  /** 现在已用多少 % (绑定的那个窗口); 不知道 = null */
  usedPercent?: number | null;
  /** 按这个账号最近的运行估: 一次任务约吃掉周额度多少 % (M-04); 没历史 / 没套餐 = null */
  estPercent?: number | null;
};

export type DirectorBrain = {
  id: string;
  /** 套餐识别: 原始档位串 → 套餐表里的一项; 认不出返回 null (界面问用户一次) */
  resolvePlan(login: LoginState): BrainPlan | null;
  /** 给每个账号定角色 + 额度状态 */
  advise(accounts: BrainAccountInput[], now?: number): BrainAccountAdvice[];
  /** vendor = null: Neox 自己的轮次, 只按模型名认价 */
  equivalentUsd(vendor: DirectorVendor | null, usage: RunUsage): { usd: number; priceId: string; placeholder: boolean } | null;
  /** B-09: 这家有哪些档位可选 (认不出时让用户手选一次; 选中的 id 存成账号的 planOverride) */
  plansFor?(vendor: DirectorVendor): Array<{ id: string; label: string }>;
  /** 给一个任务排阵容 (规则引擎); 开源版没有大脑 → 调用方走手动派活 */
  planTask?(input: BrainTaskInput): BrainLineup;
  /**
   * H-04 Claude 平时拿不到已用 %: 用本机会话记录的周窗口 token ÷ 套餐每周额度估一个 (source = claude-local-estimate)。
   * 有新鲜的额度事件就原样返回; 认不出套餐 / 没本机记录也原样返回。开源版没有 → 界面只显示 token 数。
   */
  estimateQuota?(login: LoginState, rateLimits: RateLimitInfo | null, local: ClaudeLocalUsage | null, now: number): RateLimitInfo | null;
};

/** 排阵容的输入: 一句任务 + 每个账号的 advise 结果 + 用户钉死的 / 画像覆盖 */
export type BrainTaskInput = {
  text: string;
  filesTouched?: number;
  accounts: Array<{ accountId: string; vendor: DirectorVendor; advice: BrainAccountAdvice }>;
  /** 角色 → accountId, 用户在对话里指定的 */
  pins?: Record<string, string>;
};

/** 阵容 (跟 director-pro/lineup.ts 的 Lineup 同形, 这里只放共享层要用的字段) */
export type BrainLineup = {
  size: 'small' | 'medium' | 'large';
  selfHandle: boolean;
  steps: Array<{ role: string; accountId: string; vendor: DirectorVendor; why: string[]; pinned?: boolean }>;
  reviewer: { accountId: string; vendor: DirectorVendor; why: string[] } | null;
  missing: Array<{ role: string; reason: string }>;
};

let brain: DirectorBrain | null = null;

export function registerDirectorBrain(b: DirectorBrain | null): void {
  brain = b;
}

export function getDirectorBrain(): DirectorBrain | null {
  return brain;
}
