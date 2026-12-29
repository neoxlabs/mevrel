
import { cliLogger } from '../platform/cliLogger.js';
import type { Message } from '../types/index.js';
import { getTextFromContent } from '../utils/messageUtils.js';
import { createSessionScopedStore } from './sessionScope.js';

// ============================================================================
// 配置常量
// ============================================================================

const POST_COMPACT_TOKEN_BUDGET = 8_000;
/** 每个文件最大 token 数 (8K 预算下实际能灌 2 个) */
const PER_FILE_TOKEN_CAP = 4_000;
/** 最多重注入文件数 */
const MAX_REINJECT_FILES = 5;
/** 每个技能最大 token 数 */
const PER_SKILL_TOKEN_CAP = 3_000;
/** 技能总预算 — 文件优先, 技能只吃剩下的 */
const SKILL_TOTAL_BUDGET = 4_000;
/** 完整摘要压缩那条路 (文件预算为 0) 单独给技能的预算: 正在照着做的技能步骤不能只剩一个名字。 */
export const POST_COMPACT_SKILL_BUDGET = SKILL_TOTAL_BUDGET;
/** 热文件路径清单条数上限 — 只报路径不带内容 (~30 tok/条), 见 1.5 节注释 */
const MAX_PATHLIST_ENTRIES = 12;

// ============================================================================
// 文件访问追踪
// ============================================================================

interface FileAccessRecord {
  /** 文件路径 */
  filePath: string;
  /** 最后访问时间 */
  lastAccessedAt: number;
  /** 文件内容（最近一次读取的） */
  content?: string;
  /** 访问次数 */
  accessCount: number;
}

const fileAccessStore = createSessionScopedStore<Map<string, FileAccessRecord>>(
  () => new Map<string, FileAccessRecord>(),
  { inherit: false },
);

/**
 * 记录文件访问（由工具执行层调用）
 */
export function trackFileAccess(filePath: string, content?: string): void {
  const existing = fileAccessStore.get().get(filePath);
  fileAccessStore.get().set(filePath, {
    filePath,
    lastAccessedAt: Date.now(),
    content: content ?? existing?.content,
    accessCount: (existing?.accessCount ?? 0) + 1,
  });
}

/**
 * 压缩后清理追踪表中过旧的条目
 */
export function sweepFileAccessTracker(maxAgeMs: number = 10 * 60 * 1000): void {
  const cutoff = Date.now() - maxAgeMs;
  const keysToDelete: string[] = [];
  fileAccessStore.get().forEach((record, key) => {
    if (record.lastAccessedAt < cutoff) {
      keysToDelete.push(key);
    }
  });
  for (const key of keysToDelete) {
    fileAccessStore.get().delete(key);
  }
}

/**
 * 重置追踪器（测试用）
 */
export function resetFileAccessTracker(): void {
  fileAccessStore.get().clear();
}

// ============================================================================
// 技能追踪
// ============================================================================

interface SkillRecord {
  name: string;
  content: string;
  lastUsedAt: number;
  /** 哪一轮用的 (见 runStore)。回灌只要本轮和上一轮的。 */
  run: number;
}

/** 技能追踪同理 —— 按会话独立, 别把别的会话装的技能正文灌进来。 */
const skillsStore = createSessionScopedStore<Map<string, SkillRecord>>(
  () => new Map<string, SkillRecord>(),
  { inherit: false },
);

/**
 * 记录技能使用
 */
export function trackSkillInvocation(name: string, content: string): void {
  /* use_skill 的结果是一层 JSON 外壳 ({type,status,summary,content}), 正文在 content 里 ——
   * 原样存的话回灌出来是一整段转义过的 JSON, 正文换行全成了 \n。 */
  let body = content;
  if (content.trim().startsWith('{')) {
    try {
      const obj = JSON.parse(content) as Record<string, unknown>;
      if (typeof obj.content === 'string' && obj.content.trim()) body = obj.content;
    } catch { /* 不是 JSON, 原样存 */ }
  }
  skillsStore.get().set(name, {
    name,
    content: body,
    lastUsedAt: Date.now(),
    run: runStore.get().run,
  });
}

/**
 * 重置技能追踪器
 */
export function resetSkillTracker(): void {
  skillsStore.get().clear();
}

// ============================================================================
// 未完成状态追踪 (计划 / 失败过的尝试) —— 连续性的核心
// ============================================================================

export interface WorkStateStep {
  content: string;
  status?: string;
}

interface FailureRecord { tool: string; brief: string; at: number; run: number }

const workStateStore = createSessionScopedStore<{ current: { kind: 'plan' | 'todo'; steps: WorkStateStep[]; at: number; run: number } | null }>(
  () => ({ current: null }),
  { inherit: false },
);

const runStore = createSessionScopedStore<{ run: number }>(() => ({ run: 0 }), { inherit: false });

/** 新的一轮开跑 (runner.run 入口调用)。 */
export function beginWorkStateRun(): void {
  runStore.get().run += 1;
}

function currentRun(): number {
  return runStore.get().run;
}
/** 失败尝试按 `tool|brief` 去重 —— 同一个错反复出现只留最新一条, 否则回灌全是重复行。 */
const failuresStore = createSessionScopedStore<Map<string, FailureRecord>>(
  () => new Map<string, FailureRecord>(),
  { inherit: false },
);

/** 回灌的失败条数上限 —— 再多模型也不会逐条读, 只会挤掉计划。 */
const MAX_REINJECT_FAILURES = 6;
/** 单条失败摘要的字符上限 —— 只要"什么工具、为什么失败", 不要整段 stack。 */
const FAILURE_BRIEF_CHARS = 160;

/**
 * 记录当前计划/清单。全量替换 —— 传进来的就是最新全貌。
 * 空数组视为"计划已清空", 直接置 null, 免得回灌一段空清单误导模型。
 */
export function trackWorkState(kind: 'plan' | 'todo', steps: WorkStateStep[]): void {
  const cleaned = (steps ?? []).filter((s) => s && typeof s.content === 'string' && s.content.trim());
  workStateStore.get().current = cleaned.length ? { kind, steps: cleaned, at: Date.now(), run: currentRun() } : null;
}

/** 工具输出里的图片载荷 / 结构化外壳, 不该进失败摘要。 */
const IMAGE_PAYLOAD_RE = /__NEOX_IMAGE_RESULT__[\s\S]*/;
const SOFT_FAILURE_RE = /^\s*(❌|✗)|\b(error|failed|not found|no such file|exit code [1-9]|ENOENT|EACCES)\b|不存在|失败|错误/i;

export function classifyToolResult(output: string, success: boolean): { failed: boolean; brief: string } {
  const text = typeof output === 'string' ? output : '';
  const trimmed = text.trim();
  if (trimmed.startsWith('{')) {
    try {
      const obj = JSON.parse(trimmed) as Record<string, any>;
      const status = typeof obj.status === 'string' ? obj.status.toLowerCase() : undefined;
      const explicitFail = status === 'error' || status === 'failed' || obj.ok === false || obj.success === false;
      const explicitOk = status === 'success' || status === 'ok' || obj.ok === true || obj.success === true;
      const brief = [obj.summary, obj.error, obj.message, obj.stderr]
        .find((v) => typeof v === 'string' && v.trim()) as string | undefined;
      if (explicitFail || explicitOk) {
        return { failed: !success || explicitFail, brief: (brief ?? text).replace(IMAGE_PAYLOAD_RE, '[图片]') };
      }
    } catch { /* 不是完整 JSON, 按文本判断 */ }
  }
  const failed = !success || SOFT_FAILURE_RE.test(text.slice(0, 400));
  return { failed, brief: text.replace(IMAGE_PAYLOAD_RE, '[图片]') };
}

/**
 * 记录一次工具失败 —— 让模型压缩后仍然知道"这条路走不通", 别再撞一次。
 */
export function trackToolFailure(tool: string, brief: string): void {
  const text = (brief ?? '').replace(IMAGE_PAYLOAD_RE, '[图片]').replace(/\s+/g, ' ').trim().slice(0, FAILURE_BRIEF_CHARS);
  if (!tool || !text) return;
  const key = `${tool}|${text}`;
  failuresStore.get().set(key, { tool, brief: text, at: Date.now(), run: currentRun() });
  /* 只留最近的若干条, 防长会话无限增长 */
  if (failuresStore.get().size > MAX_REINJECT_FAILURES * 4) {
    const sorted = [...failuresStore.get().entries()].sort((a, b) => a[1].at - b[1].at);
    for (const [k] of sorted.slice(0, failuresStore.get().size - MAX_REINJECT_FAILURES * 4)) {
      failuresStore.get().delete(k);
    }
  }
}

export function resetWorkStateTracker(): void {
  workStateStore.get().current = null;
  failuresStore.get().clear();
  runStore.get().run = 0;
}

/** 单测/诊断用 —— 看三个 tracker 里现在各有多少。
 *  必须把 files 也带上: 上一轮排查只报了 steps/failures, 结果"文件那条通没通"看不出来。 */
export function peekWorkState(): { steps: number; failures: number; files: number; skills: number } {
  return {
    steps: workStateStore.get().current?.steps.length ?? 0,
    failures: failuresStore.get().size,
    files: fileAccessStore.get().size,
    skills: skillsStore.get().size,
  };
}

/** 勾选框符号: 做完 / 进行中 / 受阻 / 待办 —— 跟 PlanStatusBar 同一套状态口径。 */
function statusMark(status?: string): string {
  const s = (status ?? 'pending').toLowerCase();
  if (s === 'completed' || s === 'done') return 'x';
  if (s === 'in_progress' || s === 'verifying') return '>';
  if (s === 'failed' || s === 'blocked') return '!';
  return ' ';
}

/**
 * 渲染未完成状态。返回 null 表示无可回灌内容。
 *
 * 刻意用 markdown 勾选框而不是 JSON: 它同时给人和模型看(压缩摘要卡里也可能露出),
 * 且比 JSON 省 token。
 */
function renderWorkState(): string | null {
  const parts: string[] = [];

  const run = currentRun();
  const work = workStateStore.get().current;
  /* 全部做完的计划不回灌: 「5/5 已完成」配上「接着未完成的步骤走」, 模型只会去找别的事做 (12-15)。 */
  if (work && work.steps.some((s) => statusMark(s.status) !== 'x')) {
    const { kind, steps } = work;
    const done = steps.filter((s) => statusMark(s.status) === 'x').length;
    const earlier = run > 0 && work.run < run;
    const label = earlier
      ? (kind === 'plan' ? '之前的计划' : '之前的清单') + '（本轮之前定的，未完成项可能已被最新指令取代）'
      : (kind === 'plan' ? '当前计划' : '当前清单');
    parts.push(
      `## ${label} (${done}/${steps.length})\n`
      + steps.map((s) => `- [${statusMark(s.status)}] ${s.content}`).join('\n'),
    );
  }

  const failures = [...failuresStore.get().values()].filter((f) => run === 0 || f.run === run);
  if (failures.length) {
    const list = failures
      .sort((a, b) => b.at - a.at)
      .slice(0, MAX_REINJECT_FAILURES);
    parts.push(
      '## 本轮失败过的尝试 (不要原样重试)\n'
      + list.map((f) => `- ${f.tool}: ${f.brief}`).join('\n'),
    );
  }

  return parts.length ? parts.join('\n\n') : null;
}

// ============================================================================
// 核心：Post-compact 重注入
// ============================================================================

import { estimateTokens } from '../utils/tokenEstimate.js';
function roughTokenCount(text: string): number {
  return estimateTokens(text);
}

function truncateContent(content: string, maxTokens: number): string {
  const maxChars = maxTokens * 4;
  if (content.length <= maxChars) return content;
  return content.slice(0, maxChars) + '\n\n[... content truncated for post-compact re-injection ...]';
}

/**
 * 从保留的消息中提取已包含的文件路径（避免重复注入）
 */
function extractFilePathsFromMessages(messages: Message[]): Set<string> {
  const paths = new Set<string>();
  for (const msg of messages) {
    if (msg.role !== 'tool') continue;
    const name = (msg as any).name || '';
    if (!name.includes('read') && !name.includes('edit') && !name.includes('write')) continue;

    // 尝试从对应的 tool_call 中提取路径
    // 简单回退：从 tool_call_id 对应的 assistant 消息中提取
    // 这里用 content 中的路径作为近似
    const content = getTextFromContent(msg.content);
    // 匹配常见路径模式
    const pathMatch = content.match(/(?:^|\s)((?:\/|\.\/|\.\.\/)[^\s\n]+)/);
    if (pathMatch) {
      paths.add(pathMatch[1]);
    }
  }
  return paths;
}

export interface PostCompactReinjectResult {
  /** 注入的文件数 */
  filesInjected: number;
  /** 注入的技能数 */
  skillsInjected: number;
  /** 是否注入了未完成状态 (计划 / 失败尝试) */
  workStateInjected: boolean;
  pathsListed: number;
  /** 总注入 token 数 */
  totalTokens: number;
  /** 生成的注入消息 */
  messages: Message[];
}

/**
 * 生成 post-compact 重注入消息
 *
 * 在压缩完成后调用，生成包含最近文件内容和技能的消息，
 * 追加到压缩后的消息列表中。
 *
 * @param preservedMessages 压缩后保留的消息列表（用于去重）
 * @returns 重注入结果，包含要追加的消息
 */
export function generatePostCompactReinjectMessages(
  preservedMessages: Message[],
  /**
   * 本次可用于回灌的 token 上限。不传时退回固定 POST_COMPACT_TOKEN_BUDGET(50K)。
   *
   * 为什么要能传: 固定 50K 在小窗口上会把刚压完的上下文顶回阈值附近 ——
   * 128K 窗压缩阈值 95K, 压完若剩 40K, 再灌 50K 就是 90K, 下一轮几乎立刻又触发压缩,
   * 形成"压完就再压"的空转。调用方按真实余量传, 大窗口自然还是 50K 封顶。
   */
  budgetOverride?: number,
  /** skillBudget: 技能单独的预算, 不跟文件抢 (完整摘要压缩那条路文件预算是 0, 技能仍要回灌)。 */
  options: { skillBudget?: number } = {},
): PostCompactReinjectResult {
  const result: PostCompactReinjectResult = {
    filesInjected: 0,
    skillsInjected: 0,
    workStateInjected: false,
    pathsListed: 0,
    totalTokens: 0,
    messages: [],
  };

  let budgetRemaining = Math.max(
    0,
    Math.min(POST_COMPACT_TOKEN_BUDGET, budgetOverride ?? POST_COMPACT_TOKEN_BUDGET),
  );

  /* --- 0. 未完成状态 —— 必须排在文件/技能之前, 且**不吃预算** ---
   * 它最小(几百 token)且最不可替代: 文件内容还能靠重读拿回来, "我做到第几步 /
   * 哪条路已经走不通"一旦被折掉就真没了, 模型只能重猜或重踩。
   * 所以即使 budgetOverride 压到 0 也照灌 —— 真正该被预算挤掉的是下面的文件和技能。 */
  const workState = renderWorkState();
  if (workState) {
    const tokens = roughTokenCount(workState);
    result.messages.push({
      role: 'user',
      content:
        '[Post-compact work state — 这是压缩前的进度快照。压缩会折掉这些细节, 这里原样恢复。'
        + '最新一条用户消息仍是当前要办的事; 计划里没做完的步骤接着走, 不要重头再来, 也不要重试下面已失败的做法。]\n\n'
        + workState,
      name: 'PostCompactWorkState',
    });
    budgetRemaining -= tokens;
    result.totalTokens += tokens;
    result.workStateInjected = true;
  }

  // --- 1. 文件重注入 ---
  const alreadyInContext = extractFilePathsFromMessages(preservedMessages);

  // 按最近访问排序
  const allFiles: FileAccessRecord[] = [];
  fileAccessStore.get().forEach(r => allFiles.push(r));
  const sortedFiles = allFiles
    .filter(r => r.content && !alreadyInContext.has(r.filePath))
    .sort((a, b) => b.lastAccessedAt - a.lastAccessedAt)
    .slice(0, MAX_REINJECT_FILES);

  const fileParts: string[] = [];
  for (const file of sortedFiles) {
    if (budgetRemaining <= 0) break;

    const cap = Math.min(PER_FILE_TOKEN_CAP, budgetRemaining);
    const truncated = truncateContent(file.content!, cap);
    const tokens = roughTokenCount(truncated);

    fileParts.push(`### ${file.filePath}\n\`\`\`\n${truncated}\n\`\`\``);
    budgetRemaining -= tokens;
    result.filesInjected++;
    result.totalTokens += tokens;
  }

  if (fileParts.length > 0) {
    result.messages.push({
      role: 'user',
      content: `[Post-compact context restoration — ${fileParts.length} recently accessed files]\n\n${fileParts.join('\n\n')}`,
      name: 'PostCompactFileRestore',
    });
  }

  const injectedContentPaths = new Set(sortedFiles.slice(0, result.filesInjected).map((f) => f.filePath));
  const pathListFiles = allFiles
    .filter((r) => !alreadyInContext.has(r.filePath) && !injectedContentPaths.has(r.filePath))
    .sort((a, b) => b.lastAccessedAt - a.lastAccessedAt)
    .slice(0, MAX_PATHLIST_ENTRIES);
  if (pathListFiles.length > 0) {
    const lines = pathListFiles.map(
      (r) => `- ${r.filePath}${r.accessCount > 1 ? ` (accessed ${r.accessCount}x)` : ''}`,
    );
    const text =
      '[Post-compact file map — 压缩前最近还操作过下列文件, 其内容已被折叠。'
      + '需要内容时用 readfile 重读, 不要凭记忆猜测这些文件的现状。]\n\n'
      + lines.join('\n');
    const tokens = roughTokenCount(text);
    result.messages.push({
      role: 'user',
      content: text,
      name: 'PostCompactFileMap',
    });
    result.pathsListed = pathListFiles.length;
    result.totalTokens += tokens;
  }

  // --- 2. 技能重注入 ---
  const allSkills: SkillRecord[] = [];
  const run = runStore.get().run;
  /* 只要本轮和上一轮用过的: 几小时前别的阶段装的技能再灌回来只会带偏 (12-15 设计阶段的「做网页」) */
  skillsStore.get().forEach(s => { if (run === 0 || s.run >= run - 1) allSkills.push(s); });
  const sortedSkills = allSkills
    .sort((a, b) => b.lastUsedAt - a.lastUsedAt);

  const separateSkillBudget = options.skillBudget !== undefined;
  let skillBudget = separateSkillBudget
    ? Math.min(SKILL_TOTAL_BUDGET, options.skillBudget!)
    : Math.min(SKILL_TOTAL_BUDGET, budgetRemaining);
  const skillParts: string[] = [];

  for (const skill of sortedSkills) {
    if (skillBudget <= 0) break;

    const cap = Math.min(PER_SKILL_TOKEN_CAP, skillBudget);
    const truncated = truncateContent(skill.content, cap);
    const tokens = roughTokenCount(truncated);

    skillParts.push(`### Skill: ${skill.name}\n${truncated}`);
    skillBudget -= tokens;
    if (!separateSkillBudget) budgetRemaining -= tokens;
    result.skillsInjected++;
    result.totalTokens += tokens;
  }

  if (skillParts.length > 0) {
    result.messages.push({
      role: 'user',
      content: `[Post-compact skill restoration — ${skillParts.length} recently used skills]\n\n${skillParts.join('\n\n')}`,
      name: 'PostCompactSkillRestore',
    });
  }

  if (result.filesInjected > 0 || result.skillsInjected > 0 || result.workStateInjected || result.pathsListed > 0) {
    cliLogger.info('PostCompactReinject',
      `Reinjected workState=${result.workStateInjected} ${result.filesInjected} files + ${result.pathsListed} path-only + ${result.skillsInjected} skills ` +
      `(${(result.totalTokens / 1000).toFixed(1)}K tokens)`,
    );
  } else {
    cliLogger.warn('PostCompactReinject',
      'nothing to reinject — trackers are empty. 若压缩后模型明显失忆, 先查 runner 的 track* 调用是否还在。');
  }

  return result;
}

export function runPostCompactCleanup(): void {
  // 清理 microCompact 状态（如果有缓存的话）
  // 清理过旧的文件追踪
  sweepFileAccessTracker();

  cliLogger.debug('PostCompactCleanup', 'Post-compact state cleanup completed');
}
