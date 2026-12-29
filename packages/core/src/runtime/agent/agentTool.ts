/**
 * AgentTool - 基础模式通用任务 Agent 工具
 *
 * 主 agent 通过 type 参数选择不同类型的任务 Agent：
 * - explore: 只读代码探索（search/read）
 * - code: 代码编辑（edit/write，无 shell）— 默认
 * - shell: 全能执行（读写 + shell + 测试）
 * - plan: 架构规划（只读 + 分析输出）
 *
 * 每种类型有独立的工具白名单和系统提示，能力边界约束让 LLM 更聚焦。
 */

import { execFileSync } from 'child_process';
import * as path from 'path';
import * as fs from 'fs';
import type { Tool } from '@mevrel/kernel/types/index.js';
import type { ShortTermMemory } from '@mevrel/kernel/memory/shortterm.js';
import type { PermissionManager } from '@mevrel/kernel/core/permissions/index.js';
import type { RuntimeOrchestrator } from '../runtimeOrchestrator.js';
import type { AgentRuntimeHost } from '../agentRuntimeHost.js';
import type { BackgroundAgentManager } from './backgroundAgent.js';
import { getMaxConcurrentAgents, readAbortInfo } from './backgroundAgent.js';
import { ShortTermMemory as STM } from '@mevrel/kernel/memory/shortterm.js';
import { buildParentContext } from './parentContext.js';
import { buildForkMessages, buildForkPrompt } from './forkContext.js';
import { AgentMode } from '@mevrel/kernel/core/runner.js';
import { cliLogger } from '@mevrel/kernel/platform/cliLogger.js';
import { sizeSubAgentOutput } from './subAgentOutputSizing.js';
import { getAgentType, getAvailableAgentTypes, isKnownAgentType, resolveAgentTools, buildAgentTypesPrompt, DEFAULT_AGENT_TYPE_ID } from './agentTypes.js';
import { runInSubAgentSession } from './subAgentContext.js';
import { createReportToConductorTool } from './reportToConductorTool.js';
import { getSessionSnapshot } from '../sessionSnapshot.js';
import { captureTaskAgentRuntimeError, resolveTaskAgentRunError } from './taskAgentRunFailure.js';
import { appendDiagLog } from './diagLogFile.js';
import { runWithReadScope } from '../../tools/smart-read/readLedger.js';
import type { AgentTypeDefinition } from './agentTypes.js';
import { getSessionBudget, advisorRouteFor, linkChildSession, isConductorMain, CONDUCTOR_WORKER_REPORT_RULE_ZH } from '../budget/sessionBudget.js';
import { getTeamLedger } from '../teamBoard/teamLedger.js';
import { pickRoleMember } from '../teamBoard/rolePool.js';
import { checkTargetBlockClaim, bindTargetBlock, noteTargetMemberStarted, targetBlockNoteFor, adoptRunningMembersAsBlocks } from '../../tools/targetModeTools.js';
import { findExternalExecutor, listExternalExecutors, describeExternalExecutors, setExternalLauncher, externalLaunchedReply, type ExternalExecutor, type ExternalRunResult, type ExternalResume } from './externalAgents.js';
import { copyWorktreeIncludes } from './worktreeManager.js';

// ============================================================================
// Options
// ============================================================================

/** 一个"现在真的能派出去"的模型。 */
export interface AvailableModel {
  /** 派发时填进 `model` 参数的那个字符串 */
  id: string;
  /** 来路 —— 订阅档位下发的 / 平台按量 (扣余额) / 用户自己配 key 的 provider */
  source: 'subscription' | 'payg' | 'byok';
  /** 给主 agent 的取舍线索 (如 "轻/快")。只给认得出的, 认不出就不写 —— 编一个比不写更糟。 */
  hint?: string;
}

export interface AgentToolOptions {
  orchestrator: RuntimeOrchestrator;
  providerId: string;
  modelName: string;
  permissionManager: PermissionManager;
  allTools: Tool[];
  workDir: string;
  getParentMemory: () => ShortTermMemory;
  abortSignal?: AbortSignal;
  onTaskAgentEvent?: (agentId: string, event: any, tracker?: any) => void;
  backgroundManager: BackgroundAgentManager;
  /** 模型别名解析 (e.g. 'haiku' → 实际模型名) */
  resolveModelAlias?: (alias: string) => { providerId: string; modelName: string } | null;
  /** 这一刻**真的能用**的模型清单 —— 订阅档位下发的 + 已配 key 的 BYOK provider 的, 合起来。
   *
   *  没有它的时候, `model` 参数是一个自由字符串: 主 agent 只能猜名字, 猜错了
   *  resolveModelAlias 返回 null, 然后**静默继承主模型** —— 用户看到的是
   *  "我让它用重模型审计, 它答应了, 结果根本没用"。
   *  给了清单之后 model 参数变成 enum (协议层就拒绝错的名字), 描述里也列出来带取舍。
   *  返回空数组 = 这一刻问不出来 (membership 缓存冷 / 没配 provider), 那时保持自由字符串,
   *  不能因为列不出来就把这个能力关掉。 */
  listAvailableModels?: () => AvailableModel[];
  /** 用户为当前主模型配的子 Agent 默认模型 —— 派发时求值 (工具随 host 缓存, 传值会过期) */
  getTaskAgentRoute?: () => { providerId: string; modelName: string } | null;
  /** 当前 session ID（用于后台 agent 结果回注） */
  sessionId?: string;
  /**
   * 主 agent 的已渲染 system prompt（稳定部分）。
   * 任务 Agent 复用此前缀 + 追加类型专属指令，实现 prompt cache 共享。
   * 不传则由任务 Agent 独立构建完整 prompt。
   */
  parentRenderedPrompt?: string;
  /** 父 session ID — 用来从 sessionSnapshot 拉 cache-safe 快照, 跟 cacheHealthMonitor 联动观测. */
  parentSessionId?: string;
  allowBackgroundAgents?: boolean;
  /**
   * 按 agent 类型追加的工具池 (name 去重, allTools 优先) — 突破模式收口的**唯一**豁免口。
   * 场景: Life 模式 modeTools 裁掉了 browser 55 工具, 但 online 型子 agent 干活需要 —
   * 传 { online: 全量 tools }, resolveAgentTools 的类型白名单会再裁一道, 不会泄漏无关工具。
   */
  extraToolsForType?: Record<string, Tool[]>;
}

// ============================================================================
// Constants
// ============================================================================

const AGENT_HARD_TIMEOUT_MS = Math.max(0, Number(process.env.NEOX_AGENT_HARD_TIMEOUT_MS ?? 0));

/* 停滞判死不在这个文件里 —— 唯一的判死者是 backgroundAgent 的 sweepLimits
 * (`NEOX_AGENT_NO_PROGRESS_MS`, 默认 5 分钟)。前台 agent 也 register 进那个 manager,
 * 所以前台/后台共用同一条判据、同一套文案。别在这里再加第二个看门狗。 */

/** 用户**显式**设了 NEOX_AGENT_HARD_TIMEOUT_MS 吗 — 显式值要盖过类型默认, 否则调了等于没调。 */
const HARD_TIMEOUT_EXPLICIT = Number.isFinite(Number(process.env.NEOX_AGENT_HARD_TIMEOUT_MS))
  && String(process.env.NEOX_AGENT_HARD_TIMEOUT_MS ?? '').trim() !== '';

/** 这个 agent 类型这一次实际用哪个墙钟上限, 0 = 不限时。显式 env 优先, 否则用类型默认。 */
export function resolveAgentTimeoutMs(typeMaxRuntimeMs: number | undefined): number {
  if (HARD_TIMEOUT_EXPLICIT) return AGENT_HARD_TIMEOUT_MS;
  return Math.max(0, typeMaxRuntimeMs ?? 0) || AGENT_HARD_TIMEOUT_MS;
}

/* 软 abort 到硬 reject 之间的宽限期.
 *   到 timeoutMs 先 abort signal(协作式取消, 能拿到部分产出); 再等这么久,
 *   若 runSession 仍不 settle 说明它根本没响应 signal, 直接 Promise.race 掉。
 *   30s 足够一次流式请求收尾, 又不至于让卡死的 agent 拖太久。*/
const HARD_TIMEOUT_GRACE_MS = Number(process.env.NEOX_AGENT_HARD_TIMEOUT_GRACE_MS || 30_000);

/* 2.5: sub-agent 递归深度上限 — 防 LLM 自己 spawn 自己 spawn 自己... 把 token 烧光.
 *   3 层够用 (main → 任务 agent → 任务的子 agent), 再深 99% 是 prompt 设计问题.
 *   AsyncLocalStorage 跟 async context, 并发 sub-agent 各自独立计数, 不撞. */
import { AsyncLocalStorage } from 'node:async_hooks';
const MAX_AGENT_NESTING_DEPTH = Number(process.env.NEOX_AGENT_MAX_DEPTH || 3);
const agentDepthStore = new AsyncLocalStorage<number>();

// ============================================================================
// Worktree isolation — Team P1: 模块级注册表 + 自动清理 + 合并后清理导出
// ============================================================================

export interface AgentWorktreeInfo {
  /** worktree 目录 */
  path: string;
  /** worktree 分支名 */
  branch: string;
  /** 主仓库根 (git rev-parse --show-toplevel) — 清理时 git 命令的 cwd, 不依赖 process.cwd() */
  gitRoot: string;
}

/* agentId → 存活 worktree。子 agent 完成且无改动的当场删掉;
 * 有改动的保留在此注册表里, 等 Team 合并后调 cleanupWorktree(agentId) 收尾。 */
const activeAgentWorktrees = new Map<string, AgentWorktreeInfo>();

/**
 * 创建隔离 worktree。全部 git 命令用显式 cwd — 不碰 process.chdir, 并发安全。
 * 失败 (非 git repo / git 异常) 返回 null, 调用方降级为共享 workspace。
 */
export async function createAgentWorktree(workDir: string): Promise<AgentWorktreeInfo | null> {
  try {
    const gitRoot = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: workDir, encoding: 'utf-8', timeout: 10_000 }).trim();
    /* 时间戳+随机后缀 — 同一毫秒并发创建两个 worktree 也不撞名 */
    const slug = `agent-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const branchName = `neox-worktree/${slug}`;
    const parentDir = path.dirname(gitRoot);
    const repoName = path.basename(gitRoot);
    const worktreePath = path.join(parentDir, `.${repoName}-worktrees`, slug);
    const worktreeParent = path.dirname(worktreePath);
    if (!fs.existsSync(worktreeParent)) {
      fs.mkdirSync(worktreeParent, { recursive: true });
    }
    execFileSync('git', ['worktree', 'add', '-b', branchName, worktreePath], { cwd: gitRoot, encoding: 'utf-8', timeout: 30_000 });
    const copied = copyWorktreeIncludes(gitRoot, worktreePath);
    cliLogger.info('AGENT_TOOL', `Worktree created: ${worktreePath}${copied.length ? ` (copied .worktreeinclude: ${copied.join(', ')})` : ''}`);
    return { path: worktreePath, branch: branchName, gitRoot };
  } catch (error: any) {
    cliLogger.warn('AGENT_TOOL', `Worktree creation failed: ${error.message}`);
    return null;
  }
}

/** 登记 agentId → worktree (register 撞名改名后以最终 agentId 登记)。 */
export function registerAgentWorktree(agentId: string, info: AgentWorktreeInfo): void {
  activeAgentWorktrees.set(agentId, info);
}

/**
 * 子 agent 完成时的自动清理:
 *   - 无改动 → 删 worktree + 分支, 注册表移除, 返回空串;
 *   - 有改动 → 保留 worktree (注册表保留, 等 Team 合并后 cleanupWorktree),
 *     返回带路径+分支名的注记, 拼进回传给主 agent 的结果。
 */
export function finishAgentWorktree(agentId: string, info: AgentWorktreeInfo | null): string {
  if (!info) return '';
  try {
    const status = execFileSync('git', ['status', '--porcelain'], { cwd: info.path, encoding: 'utf-8', timeout: 10_000 }).trim();
    if (!status) {
      removeAgentWorktree(info);
      activeAgentWorktrees.delete(agentId);
      cliLogger.info('AGENT_TOOL', `Worktree cleaned up (no changes): ${info.path}`);
      return '';
    }
    cliLogger.info('AGENT_TOOL', `Worktree kept (has changes): ${info.path} on ${info.branch}`);
    return `\n\n[Worktree: ${info.path} (branch: ${info.branch})]`;
  } catch (error: any) {
    cliLogger.error('AGENT_TOOL', `Worktree cleanup failed: ${error.message}`);
    return '';
  }
}

/**
 * 查询 agentId 名下存活的 worktree (Team P2 team_run 汇聚用) —
 * lane 完成且有改动时 worktree 保留在注册表, team_run 据此拿分支名进合并指引。
 * 只读, 不动注册表。
 */
export function getAgentWorktree(agentId: string): AgentWorktreeInfo | null {
  return activeAgentWorktrees.get(agentId) ?? null;
}

/**
 * Team 合并后清理入口: 无条件强删 agentId 名下的 worktree + 分支。
 * 返回是否真的清掉了 (agentId 无登记 → false)。
 */
export function cleanupWorktree(agentId: string): boolean {
  const info = activeAgentWorktrees.get(agentId);
  if (!info) return false;
  activeAgentWorktrees.delete(agentId);
  try {
    removeAgentWorktree(info);
    cliLogger.info('AGENT_TOOL', `Worktree cleanup (post-merge): removed ${info.path} (${info.branch})`);
    return true;
  } catch (error: any) {
    cliLogger.error('AGENT_TOOL', `Worktree cleanup (post-merge) failed: ${error.message}`);
    return false;
  }
}

function removeAgentWorktree(info: AgentWorktreeInfo): void {
  execFileSync('git', ['worktree', 'remove', info.path, '--force'], { cwd: info.gitRoot, encoding: 'utf-8', timeout: 30_000 });
  try {
    execFileSync('git', ['branch', '-D', info.branch], { cwd: info.gitRoot, encoding: 'utf-8', timeout: 10_000 });
  } catch { /* 分支可能已被删/被 checkout, 不阻塞 */ }
}

// ============================================================================
// Tool
// ============================================================================

/** 把清单写成一行给模型看。带来路和取舍, 不带就只有一串名字, 它还是不知道该挑哪个。 */
/** 说明文字里最多列这么多 (enum 仍是全量 —— 协议层认得全部, 只是不在描述里逐个念) */
const DESCRIBE_MODELS_MAX = 40;

export function describeAvailableModels(models: AvailableModel[]): string {
  const shown = models
    .slice(0, DESCRIBE_MODELS_MAX)
    .map(m => `${m.id}${m.hint ? ` (${m.hint})` : ''}${m.source === 'byok' ? ' [BYOK]' : ''}`)
    .join(', ');
  return models.length > DESCRIBE_MODELS_MAX ? `${shown}, … +${models.length - DESCRIBE_MODELS_MAX} more (any id in the enum works)` : shown;
}

interface SavedMember {
  teamId: string;
  agentId: string;
  name?: string;
  agentType: AgentTypeDefinition;
  providerId: string;
  modelName: string;
  workDir?: string;
  systemPrompt: string;
  tools: Tool[];
  messages: ReturnType<ShortTermMemory['getAllForCopy']>;
  description: string;
  teamRole?: string;
}
const savedMembers = new Map<string, SavedMember>();
/** 留多少个成员的对话 (每个可能几百 KB; 超了丢最久没动的) */
const SAVED_MEMBERS_MAX = 48;
const savedKey = (teamId: string, agentId: string) => `${teamId}::${agentId}`;
function saveMemberContext(m: SavedMember): void {
  const k = savedKey(m.teamId, m.agentId);
  savedMembers.delete(k);
  savedMembers.set(k, m);
  while (savedMembers.size > SAVED_MEMBERS_MAX) savedMembers.delete(savedMembers.keys().next().value!);
}

/** 外部成员 (本机 Codex / Claude Code) 接着干要的东西: 它自己的会话 id */
const externalMembers = new Map<string, { executorId: string; workDir?: string; description: string; teamRole?: string; resume?: ExternalResume }>();

export type MemberResumer = (to: string, message: string) => Promise<string>;
/** 团队 (统筹会话) → 让已收尾成员接着干。agent 工具每轮重建, 每次重建都换成最新那份 (用这一轮的中止信号 / 工作区) */
const memberResumers = new Map<string, MemberResumer>();
export function getMemberResumer(teamId: string | undefined): MemberResumer | undefined {
  return teamId ? memberResumers.get(teamId) : undefined;
}

/** 重启后没有对话可接: 把账本里它干过的交接给新起的那个 */
function coldResumePrompt(m: { description?: string; task?: string; files: Map<string, unknown>; lastCheck?: { command: string; ok: boolean; tail?: string }; claim?: string }, message: string, workDir?: string): string {
  const files = [...m.files.keys()].map((p) => (workDir ? path.relative(workDir, p) || p : p));
  return [
    'You are picking up a teammate\'s work that was cut off (the app restarted). Its conversation is gone; this is what is known for certain:',
    `Original task: ${m.task ?? m.description ?? '(unknown)'}`,
    files.length ? `Files it had already written (read them before changing anything — they may be half-done): ${files.join(', ')}` : 'It had not written any files yet.',
    m.lastCheck ? `Last check it actually ran: ${m.lastCheck.command} → ${m.lastCheck.ok ? 'passed' : 'FAILED'}${m.lastCheck.tail ? ` (${m.lastCheck.tail})` : ''}` : 'It had not run any checks.',
    '',
    `Instruction from the coordinator now: ${message}`,
  ].join('\n');
}

export function createAgentTool(opts: AgentToolOptions): Tool {
  let counter = 0;

  /* 工具是**每轮重建**的 (agenticRuntime 在每次 run 里调 createAgenticModeTools),
   * 所以这里取一次就是这一轮的真实情况: 中途换订阅档位 / 加一个 provider, 下一轮就跟上。
   * 拿不到就是空数组 —— 那时 model 参数保持自由字符串, 不能因为列不出来就关掉这个能力。 */
  /** 本机能当成员的外部执行者 (Codex / Claude Code) —— 5 分钟缓存, 不会每轮都去探 */
  const externalExecutors = listExternalExecutors();
  const availableModels: AvailableModel[] = (() => {
    try { return opts.listAvailableModels?.() ?? []; }
    catch { return []; }
  })();

  const teamDispatchNote = (agentId: string, agentType: AgentTypeDefinition, model: string): string => {
    if (!opts.sessionId) return '';
    try {
      const lines: string[] = [];
      const canExec = resolveAgentTools(opts.allTools, agentType).some((t) => t.name === 'execute_shell');
      lines.push(`${agentId} 用 ${model}; ${canExec ? '能执行命令 (可以自己跑测试)' : '不能执行命令 —— 它交的东西没跑过, 要验证得你自己跑或派一个能执行命令的成员'}。`);
      const ledger = getTeamLedger();
      const others = ledger.runningMembers(opts.sessionId).filter((m) => m.memberId !== agentId && m.files.size > 0);
      for (const m of others.slice(0, 4)) {
        const files = [...m.files.keys()].slice(0, 4).map((p) => (opts.workDir ? path.relative(opts.workDir, p) || p : p));
        lines.push(`${m.memberId}${m.role ? ` (${m.role})` : ''} 还在跑, 正在改: ${files.join(', ')} —— 别让两个成员改同一个文件。`);
      }
      lines.push('派完你可以接着干别的 (避开在跑成员正在改的文件), 交付会自动送到你这里; 剩下的都得等它们时, 用一句话说清谁在干什么然后结束这一轮, 交付会叫醒你 —— 不要 sleep / 轮询 / 阻塞干等 (用户可能要在这期间跟你说话)。想看全队用 team_status; 要它返工 / 接着做, send_message 给它 (带着它原来的上下文接着干, 不用重派)。');
      return `\n\n[team] ${lines.join('\n[team] ')}`;
    } catch {
      return '';
    }
  };

  /** 执行单个任务 Agent */
  const runAgent = async (
    agentId: string,
    prompt: string,
    description: string,
    agentType: AgentTypeDefinition,
    agentAbortSignal: AbortSignal,
    providerId: string = opts.providerId,
    modelName: string = opts.modelName,
    /** 工作目录覆盖（worktree 隔离时传入，避免 process.chdir 并发问题） */
    workDirOverride?: string,
    onHostReady?: (host: AgentRuntimeHost) => void,
    /** fork: 从主会话完整对话起步, 系统提示 / 工具表跟主会话一致 → 吃主会话缓存 (forkContext.ts) */
    fork = false,
    /** 不给工具, 只答一轮 (内部调用方用, 见 args.no_tools) */
    noTools = false,
    /** 团队角色 (agent 工具的 role 参数) —— 记进团队账本 */
    teamRole?: string,
    /** 接着干: 从这个成员上一轮留下的对话往下走 (系统提示 / 工具表原样, 吃得到它自己的缓存) */
    resume?: SavedMember,
  ): Promise<{ output: string; toolCount: number; error?: string; timedOut?: boolean }> => {
    /* 子 agent 会话 id — 提前到工具组装之前: report_to_conductor 要带上它作 bus fromSessionId */
    const sessionId = `agent_${agentId}_${Date.now()}`;
    /* 审批档跟父会话走: 用户在父会话开了 dangerous, 子 agent 不该再弹卡 */
    if (opts.parentSessionId) opts.permissionManager.inheritScope(sessionId, opts.parentSessionId);
    /* 会话预算: 子 agent 的每一发请求都记到发起它的那个会话账上 */
    const budgetParent = opts.parentSessionId ?? opts.sessionId;
    if (budgetParent) linkChildSession(sessionId, budgetParent);

    // 按 agent 类型裁剪工具集 (extraToolsForType: 类型专属追加池, name 去重 allTools 优先)
    const extraForType = opts.extraToolsForType?.[agentType.id];
    let toolSource = opts.allTools;
    if (extraForType?.length) {
      const seen = new Set(opts.allTools.map(t => t.name));
      toolSource = [...opts.allTools, ...extraForType.filter(t => !seen.has(t.name))];
    }
    /* Team P1 (§3.4): 成员→Conductor 单向上报工具。父 sessionId 已知才有投递目标;
     *   注入工具池后仍走 resolveAgentTools 的类型白名单裁剪 (agentTypes.ts 已放行),
     *   ALWAYS_EXCLUDED 不含它 — 再委派仍被禁, 通信只上行。 */
    if (opts.sessionId && !toolSource.some(t => t.name === 'report_to_conductor')) {
      toolSource = [...toolSource, createReportToConductorTool({
        conductorSessionId: opts.sessionId,
        agentSessionId: sessionId,
        agentId,
      })];
    }
    const memory = new STM();
    const timeoutMs = resolveAgentTimeoutMs(agentType.config.maxRuntimeMs);

    const effectiveWorkDir = workDirOverride || opts.workDir;

    /* fork: 系统提示 / 工具表原样用主会话当前那份, 消息历史整段复制 (去掉挂着未回结果的尾巴),
     * 任务放进最后一条消息 —— 前缀跟主会话字节一致, 继承上下文只付缓存读的钱。
     * 拿不到主会话快照 (没有 parentSessionId / 还没跑过一轮) 就不是 fork, 老实按普通子 agent 起。 */
    const parentSnapshot = fork && opts.parentSessionId ? getSessionSnapshot(opts.parentSessionId) : undefined;
    const forking = !!(fork && parentSnapshot && opts.parentRenderedPrompt);
    if (fork && !forking) cliLogger.warn('AGENT_TOOL', `${agentId} fork 请求但拿不到主会话快照 — 按普通子 agent 起`);

    let tools: Tool[];
    let systemPrompt: string;
    if (resume) {
      tools = resume.tools;
      systemPrompt = resume.systemPrompt;
      memory.setMessages(resume.messages);
      cliLogger.info('AGENT_TOOL', `${agentId} 接着干`, { inherited: resume.messages.length });
    } else if (forking) {
      tools = parentSnapshot!.liveTools;
      const parentMessages = opts.getParentMemory().getAllForCopy();
      const forkMessages = buildForkMessages(parentMessages);
      /* instructions 取主会话内存里那条身份提示原文 (最长的 system): runner 见 memory 里已有同一份就不再动 system,
       * 前缀跟主会话逐字一致。内存里没有 (极少) 才退回渲染快照。 */
      const parentSystem = forkMessages
        .filter((m) => m.role === 'system' && typeof m.content === 'string')
        .map((m) => m.content as string)
        .sort((a, b) => b.length - a.length)[0];
      systemPrompt = parentSystem ?? opts.parentRenderedPrompt!;
      memory.setMessages(forkMessages);
      prompt = buildForkPrompt(prompt);
      cliLogger.info('AGENT_TOOL', `${agentId} fork`, { parentMessages: parentMessages.length, inherited: forkMessages.length });
    } else {
      tools = noTools ? [] : resolveAgentTools(toolSource, agentType);
      systemPrompt = agentType.buildSystemPrompt(effectiveWorkDir, buildParentContext(opts.getParentMemory()), description, prompt);
    }

    cliLogger.info('AGENT_TOOL', `${agentId} [${agentType.id}] started`, {
      description,
      prompt: prompt.substring(0, 80),
      toolCount: tools.length,
      toolNames: tools.map(t => t.name).join(', '),
    });
    /* 团队账本: 派出了谁、哪个模型、能不能跑命令 —— 子会话 id 一并记下, 它之后的写文件 / 跑检查都认得出是谁。
     * 内部调用方 (no_tools 的一次性归纳) 不算团队成员。 */
    if (opts.sessionId && !noTools) {
      try {
        getTeamLedger().memberStart(opts.sessionId, {
          memberId: agentId, childSessionId: sessionId, role: teamRole, model: modelName,
          agentType: agentType.id, canExec: tools.some((t) => t.name === 'execute_shell'), description,
          /* 原任务只在首次派出时记 (接着干时那句是追加指令, 不是任务本身) */
          ...(resume ? {} : { task: prompt }),
        });
      } catch { /* 账本不能影响派发 */ }
      /* 返工 / 接着干: 它名下没完成的 Target 块回到进行中 (首次派出时还没绑块, 无事发生) */
      try { noteTargetMemberStarted(opts.sessionId, agentId); } catch { /* 同上 */ }
    }

    /* cache-safe 快照对比 — 跟 cacheHealthMonitor 联动: sub-agent 启动时记录
     * 跟父 snapshot 的差异 (model / cwd / tools 数 / system prompt 是否复用),
     * 之后看 CACHE_HEALTH warn 时能定位是 sub-agent 的 fork 把 cache 带飞还是别的. */
    if (opts.parentSessionId) {
      const parent = getSessionSnapshot(opts.parentSessionId);
      if (parent) {
        const sharedPromptPrefix = forking;
        cliLogger.info('AGENT_TOOL', `${agentId} cache-safe diff vs parent`, {
          modelMatch: parent.model === modelName,
          cwdMatch: parent.workspacePath === effectiveWorkDir,
          parentToolCount: parent.liveTools.length,
          subAgentToolCount: tools.length,
          sharedPromptPrefix,
        });
      }
    }

    let toolCount = 0;
    let lastRuntimeError: string | undefined;
    /* 自己超时 vs 被父 signal 顺带拉走 —— catch 里必须分得开。
     * 光看 error 分不出: 两者都是 AbortError, 而下面 catch 的 AbortError 分支排在
     * isTimeout 判断**之前**, 会把自超时也吞成裸 'aborted'。这个标记是唯一可靠证据。
     * (声明在 try 外, catch 才看得见。) */
    let selfTimedOut = false;

    try {
      const localAbort = new AbortController();
      /* 墙钟闸: 默认 0 = 不装。只有显式配了上限才有这个定时器。 */
      const timeout = timeoutMs > 0
        ? setTimeout(() => {
          if (!localAbort.signal.aborted) {
            selfTimedOut = true;
            armHardTimeout();
            localAbort.abort(new Error(`agent timeout after ${Math.round(timeoutMs / 1000)}s`));
          }
        }, timeoutMs)
        : undefined;


      let hardTimerId: ReturnType<typeof setTimeout> | undefined;
      let rejectHard: ((err: Error) => void) | undefined;
      const armHardTimeout = () => {
        if (hardTimerId) return;
        hardTimerId = setTimeout(
          () => rejectHard?.(new Error('agent aborted (hard: abort 未被响应)')),
          HARD_TIMEOUT_GRACE_MS,
        );
        if (typeof hardTimerId?.unref === 'function') hardTimerId.unref();
      };
      const hardTimeout = new Promise<never>((_, reject) => { rejectHard = reject; });

      const parentAbortHandler = () => {
        if (localAbort.signal.aborted) return;
        /* 父级停止同样要挂硬兜底 —— 否则子 agent 卡在不响应 signal 的 await 上时,
         * 用户按了停止界面还得一直转。 */
        armHardTimeout();
        const upstream = (agentAbortSignal as { reason?: unknown }).reason;
        localAbort.abort(upstream instanceof Error ? upstream : new Error('parent aborted'));
      };
      if (agentAbortSignal.aborted) {
        parentAbortHandler();
      } else {
        agentAbortSignal.addEventListener('abort', parentAbortHandler, { once: true });
      }

      try {
        /* 2.5: 在 runSession 调用上 wrap depthStore.run(+1, ...) — sub-agent 内的 agent 工具
         *   实例化时 agentDepthStore.getStore() 拿到的就是 currentDepth+1, 达到 MAX 自动 fail.
         *   async context 自然延伸到子 agent 的整个 LLM loop / tool calls. */
        const nextDepth = (agentDepthStore.getStore() ?? 0) + 1;
        const runPromise = runWithReadScope(sessionId, () => agentDepthStore.run(nextDepth, () => runInSubAgentSession(agentId, () => opts.orchestrator.runSession({
          sessionId,
          prompt,
          providerId,
          modelName,
          abortSignal: localAbort.signal,
          onHostReady,
          buildHostConfig: (provider, llmConfig) => ({
            sessionId,
            configKey: `agent_${agentId}`,
            provider,
            llmConfig: { ...llmConfig, runtimeMode: 'agentic' as const },
            workspacePath: effectiveWorkDir,
            workDir: effectiveWorkDir,
            instructions: systemPrompt,
            systemPrompt,
            agentName: agentId,
            agentDescription: `${agentType.name}: ${description}`,
            permissionManager: opts.permissionManager,
            tools,
            memory,
            agentConfig: {
              temperature: agentType.config.temperature,
              mode: AgentMode.AUTO,
              maxIterations: agentType.config.maxIterations,
              maxRuntimeMs: timeoutMs,
            },
            sessionEnabled: false,
            disableSystemPrompt: true,
          }),
          onRuntimeEvent: (event, tracker) => {
            /* 停滞看门狗的喂食走下面那句 backgroundManager.updateProgress —— 它对
             * 每个 event 都会刷 lastProgressAt。这里不再自己记一份时间, 免得两份漂移。 */
            lastRuntimeError = captureTaskAgentRuntimeError(event, lastRuntimeError);
            if (event.type === 'tool_call_start') {
              toolCount++;
              opts.onTaskAgentEvent?.(agentId, {
                type: 'worker_event',
                agentId,
                eventType: 'tool_progress',
                workerRole: agentType.name,
                isAgentTool: true,
                timestamp: Date.now(),
                toolName: event.name,
                toolArgs: event.args,
              });

            }
            opts.backgroundManager.updateProgress(agentId, event);
            /* 团队看板的用量: 每次模型请求一条 token_usage */
            if (event.type === 'token_usage' && opts.sessionId && !noTools) {
              const u = event as { promptTokens?: number; completionTokens?: number; cacheReadTokens?: number };
              try { getTeamLedger().noteTokens(opts.sessionId, agentId, { input: u.promptTokens, output: u.completionTokens, cacheRead: u.cacheReadTokens }); } catch { /* ignore */ }
            }
            opts.onTaskAgentEvent?.(agentId, {
              ...event,
              workerRole: agentType.name,
              isAgentTool: true,
              workerTask: description.substring(0, 60),
            }, tracker);
          },
          /* 审批冒到主线时标出是哪个成员在问 (V-18, subAgentContext.ts) */
        }), { name: teamRole || agentType.name, model: modelName })));
        /* 输掉 race 的那个 promise 仍会在后台跑完/抛错 —— 挂个 no-op catch,
         * 否则硬超时后它抛出来就是 unhandledRejection. */
        runPromise.catch(() => {});
        const result = await Promise.race([runPromise, hardTimeout]);

        let runError = resolveTaskAgentRunError(result.summary, lastRuntimeError, 'task-agent run failed');
        /* 这一轮到底是不是"撞上限被停" —— 结构化带出去, 下游不用嗅文本 */
        let runTimedOut = false;
        if (runError?.startsWith('aborted')) {
          const rawReason = (localAbort.signal as { reason?: unknown }).reason;
          const abortReason = String((rawReason as { message?: string } | undefined)?.message ?? '');
          /* 看门狗判死走结构化字段 (backgroundManager.abort 挂的 neoxAbort), 不嗅文案。
           * 它的 reason 已经写清了是停滞还是 token 熔断, 原样透传比在这里再编一遍准。 */
          const abortInfo = readAbortInfo(rawReason);
          if (abortInfo?.origin === 'watchdog') {
            runTimedOut = true;
            runError = `${abortInfo.reason} (已执行 ${toolCount} 次工具调用)`;
          } else if (abortInfo?.origin === 'user') {
            /* 用户按了停止 —— 这不是错误, 也不该建议重派。 */
            runError = `用户停止了这个子 agent (已执行 ${toolCount} 次工具调用)`;
          } else if (selfTimedOut || abortReason.includes('agent timeout')) {
            const secs = Math.round(timeoutMs / 1000);
            runTimedOut = true;
            cliLogger.warn('AGENT_TOOL', `[TIMEOUT] ${agentId} hit maxRuntimeMs ${secs}s (${toolCount} tools)`);
            runError = `timeout (${secs}s): 子 agent 撞到自身运行时上限被停止, 已执行 ${toolCount} 次工具调用。`
              + `这不是它的结论有问题, 而是没跑完 —— 要么把任务拆小重派, 要么这一块自己接手做。`
              + `原样重派只会再撞一次同样的上限。`;
          }
        }
        if (runError && runTimedOut) {
          const partial = (result.summary.output || '').trim();
          if (partial) {
            runError += `\n\n【被停止前已完成的部分, 可直接接着用】\n${partial}`;
          }
        }
        if (runError) {
          /* 诊断: agent 工具失败完整 dump (devtools console + /tmp/neox-explore-debug.log) */
          const failPayload = {
            error: runError,
            lastRuntimeError,
            toolCount,
            descriptionPreview: description.substring(0, 120),
            summary: {
              failed: !!result.summary.failed,
              interrupted: !!result.summary.interrupted,
              outputPreview: (result.summary.output || '').substring(0, 500),
              outputLen: (result.summary.output || '').length,
              iterations: (result.summary as any).iterations,
              tokenUsage: (result.summary as any).tokenUsage,
            },
          };
          console.error(`[AGENT_TOOL_FAIL] ${agentId} [${agentType.id}]`, failPayload);
          appendDiagLog(`AGENT_TOOL_FAIL/${agentId}/${agentType.id}`, failPayload);
          cliLogger.warn('AGENT_TOOL', `${agentId} [${agentType.id}] failed`, {
            toolCount,
            error: runError,
            output: (result.summary.output || '').substring(0, 200),
            failed: !!result.summary.failed,
            interrupted: !!result.summary.interrupted,
          });
          return { output: '', toolCount, error: runError, timedOut: runTimedOut };
        }

        cliLogger.info('AGENT_TOOL', `${agentId} [${agentType.id}] completed`, {
          toolCount,
          output: (result.summary.output || '').substring(0, 200),
        });
        /* 静默 empty 兜底:
         *   task-agent 跑完没报 runError, 但 summary.output 为空 (常见 case: 模型见到
         *   'test/hi/测试' 这种太宽泛的 prompt, 一轮就 stop, 0 token / 0 tool / 0 text).
         *
         *   旧实现返字面 '(no output)' — 没信息量, 主 agent 看到后多半也 stop empty,
         *   层层传染最终触发 RUNNER_ERROR.
         *
         *   新实现: 返一段对模型友好的诊断文案, 让主 agent 知道"task-agent 啥也没干",
         *   能自行决定是 (a) 直接给用户答复 (b) 改 prompt 重派 (c) 自己接手做.
         *   不会再走到 RUNNER_ERROR. */
        const out = result.summary.output || '';
        if (!out.trim() && toolCount === 0) {
          const hint =
            `Sub-agent (${agentType.name}) completed without producing any output ` +
            `(0 tools called, 0 text). This usually means the prompt was too vague — ` +
            `the model didn't know what specific work to do. ` +
            `\n\nOriginal prompt: ${description.substring(0, 200)}` +
            `\n\nNext step: either give the user the best answer from existing context, ` +
            `or re-issue \`agent\` with a more concrete task description.`;
          return { output: hint, toolCount };
        }
        return { output: out || '(no output)', toolCount };
      } finally {
        if (timeout) clearTimeout(timeout);
        if (hardTimerId) clearTimeout(hardTimerId);
        agentAbortSignal.removeEventListener('abort', parentAbortHandler);
        /* 留下它的对话, 之后 send_message 能让它带着上下文接着干 (成功 / 失败 / 被停都留: 返工最常见的就是失败之后) */
        if (opts.sessionId && !noTools) {
          try {
            saveMemberContext({
              teamId: opts.sessionId, agentId, agentType, providerId, modelName,
              workDir: effectiveWorkDir, systemPrompt, tools, messages: memory.getAllForCopy(),
              description, teamRole, name: resume?.name,
            });
          } catch { /* 留不下就只能冷启动交接 */ }
        }
      }
    } catch (error: any) {
      /* 看门狗判死的 throw 路径 —— 跟上面 race 路径同一套判据 (结构化 origin, 不嗅文本) */
      const thrownAbortInfo = readAbortInfo((agentAbortSignal as { reason?: unknown }).reason);
      if (thrownAbortInfo?.origin === 'watchdog') {
        return {
          output: '',
          toolCount,
          error: `${thrownAbortInfo.reason} (已执行 ${toolCount} 次工具调用)`,
          timedOut: true,
        };
      }
      if (selfTimedOut) {
        const secs = Math.round(timeoutMs / 1000);
        cliLogger.warn('AGENT_TOOL', `[TIMEOUT] ${agentId} hit maxRuntimeMs ${secs}s (${toolCount} tools)`);
        return {
          output: '',
          toolCount,
          error: `timeout (${secs}s): 子 agent 撞到自身运行时上限被停止, 已执行 ${toolCount} 次工具调用。`
            + `这不是它的结论有问题, 而是没跑完 —— 要么把任务拆小重派, 要么这一块自己接手做。`,
          timedOut: true,
        };
      }
      if (error.name === 'AbortError' || agentAbortSignal.aborted) {
        const info = {
          agent: `${agentId}[${agentType.id}]`,
          parentSignalAborted: agentAbortSignal.aborted,
          parentReason: (agentAbortSignal as any).reason?.message,
          errorName: error?.name,
          errorMessage: error?.message,
          toolCount,
        };
        cliLogger.warn('AGENT_TOOL', `[ABORT] ${agentId}`, info);
        console.warn('[ABORT] agentTool child aborted', info);
        return { output: '', toolCount, error: 'aborted' };
      }
      /* 硬兜底 reject 路径: 软 abort 发出后 GRACE 时间内 runSession 仍不 settle
       * (卡在不响应 signal 的 fetch/流上)。这里 timeoutMs 可能是 0 (不限时模式),
       * 别再拿它拼文案 —— 会印出 "timeout (0s)" 这种自相矛盾的话。 */
      const isHardAbort = typeof error?.message === 'string'
        && (error.message.includes('agent timeout') || error.message.includes('agent aborted'));
      if (isHardAbort) {
        return {
          output: '',
          toolCount,
          error: `子 agent 被停止后 ${Math.round(HARD_TIMEOUT_GRACE_MS / 1000)}s 内没有响应取消 (上游请求卡死), `
            + `已强制收尾, 已执行 ${toolCount} 次工具调用。`,
          timedOut: true,
        };
      }
      /* 诊断: throw 路径完整 stack + cause (devtools console + /tmp/neox-explore-debug.log) */
      const throwPayload = {
        name: error?.name,
        message: error?.message,
        stack: error?.stack,
        cause: (error as any)?.cause,
        code: (error as any)?.code,
        category: (error as any)?.category,
        toolCount,
      };
      console.error(`[AGENT_TOOL_THROW] ${agentId} [${agentType.id}]`, throwPayload);
      appendDiagLog(`AGENT_TOOL_THROW/${agentId}/${agentType.id}`, throwPayload);
      cliLogger.error('AGENT_TOOL', `${agentId} [${agentType.id}] failed`, { error: error.message });
      return { output: '', toolCount, error: error.message };
    }
  };


  /** 后台开跑一个成员 (新派 / 接着干 共用)。返回最终 agentId (撞名时 register 会改名) */
  const launchBackground = (p: {
    agentId: string; agentName?: string; prompt: string; description: string; agentType: AgentTypeDefinition;
    providerId: string; modelName: string; modelInherited: boolean; workDir?: string;
    worktreeInfo?: AgentWorktreeInfo | null; fork?: boolean; teamRole?: string; resume?: SavedMember; resumed?: boolean;
  }): string => {
    const startTime = Date.now();
    const task = opts.backgroundManager.register(p.agentId, p.description, p.prompt, opts.sessionId, p.agentName, {
      model: p.modelName, providerId: p.providerId, modelInherited: p.modelInherited, ...(p.resumed ? { resume: true } : {}),
    });
    const agentId = task.agentId; // 撞名时 register 会改名, 以返回值为准
    const worktreeInfo = p.worktreeInfo ?? null;
    if (worktreeInfo) registerAgentWorktree(agentId, worktreeInfo); // 以最终 agentId 登记
    const bgAbortSignal = task.abortController.signal;
    // 父 session abort (ESC / Enter interrupt) 也要杀掉后台 agent
    if (opts.abortSignal) {
      if (opts.abortSignal.aborted) {
        task.abortController.abort();
      } else {
        opts.abortSignal.addEventListener(
          'abort',
          () => { try { task.abortController.abort(); } catch { /* ignore */ } },
          { once: true },
        );
      }
    }

    opts.onTaskAgentEvent?.(agentId, {
      type: 'worker_start',
      agentId,
      role: p.agentType.name,
      isAgentTool: true,
      task: p.description,
      model: p.modelName,
      modelInherited: p.modelInherited,
      timestamp: startTime,
      isBackground: true,
    });

    void (async () => {
      try {
        const result = await runAgent(
          agentId,
          p.prompt,
          p.description,
          p.agentType,
          bgAbortSignal,
          p.providerId,
          p.modelName,
          p.workDir,
          host => {
            opts.backgroundManager.attachRuntimeHost(agentId, host);
          },
          p.fork ?? false,
          false,
          p.teamRole,
          p.resume,
        );
        const worktreeNote = finishAgentWorktree(agentId, worktreeInfo);

        if (result.error) {
          opts.backgroundManager.fail(agentId, result.error, result.timedOut ? 'watchdog' : 'system');
        } else {
          const sizedBg = sizeSubAgentOutput(result.output, { agentRole: p.agentType.name });
          opts.backgroundManager.complete(agentId, sizedBg.output + worktreeNote);
        }

        opts.onTaskAgentEvent?.(agentId, {
          type: 'worker_complete',
          agentId,
          role: p.agentType.name,
          isAgentTool: true,
          summary: result.error ? undefined : result.output.substring(0, 200),
          error: result.error,
          success: !result.error,
          duration: Date.now() - startTime,
          toolCount: result.toolCount,
          timestamp: Date.now(),
          isBackground: true,
        });
      } catch (err: any) {
        const message = err?.message || String(err);
        opts.backgroundManager.fail(agentId, message);
        finishAgentWorktree(agentId, worktreeInfo);
        opts.onTaskAgentEvent?.(agentId, {
          type: 'worker_complete',
          agentId,
          role: p.agentType.name,
          isAgentTool: true,
          summary: undefined,
          error: message,
          success: false,
          duration: Date.now() - startTime,
          toolCount: 0,
          timestamp: Date.now(),
          isBackground: true,
        });
      }
    })();
    return agentId;
  };

  /**
   * 外部成员: 本机 Codex / DeepSeek Harness … (外部 Agent 插件登记的执行者) 在后台跑, 插件把输出翻成成员事件,
   * 这里走跟自家成员同一条路 (团队账本 / 子会话时间线 / 看板 / 交付叫醒)。不占并发名额, 用用户自己的账号。
   * 返回最终 agentId。
   */
  const launchExternal = (p: {
    agentId: string; agentName?: string; executor: ExternalExecutor; prompt: string; description: string;
    teamRole?: string; workDir?: string; resumed?: boolean; resume?: ExternalResume;
  }): string => {
    const startTime = Date.now();
    const display = p.executor.name;
    const cwd = p.workDir || opts.workDir;
    const task = opts.backgroundManager.register(p.agentId, p.description, p.prompt, opts.sessionId, p.agentName, {
      model: p.executor.id, providerId: 'external', modelInherited: false, external: true, ...(p.resumed ? { resume: true } : {}),
    });
    const agentId = task.agentId;
    if (opts.abortSignal && !opts.abortSignal.aborted) {
      opts.abortSignal.addEventListener('abort', () => { try { task.abortController.abort(); } catch { /* ignore */ } }, { once: true });
    }
    const teamId = opts.sessionId;
    if (teamId) {
      try {
        getTeamLedger().memberStart(teamId, {
          memberId: agentId, childSessionId: agentId, role: p.teamRole, model: p.executor.id, agentType: 'external',
          canExec: true, description: p.description, ...(p.resumed ? {} : { task: p.prompt }),
        });
      } catch { /* 账本不能影响派发 */ }
      /* 返工 / 接着干: 它名下没完成的 Target 块回到进行中 (首次派出时还没绑块, 无事发生) */
      try { noteTargetMemberStarted(teamId, agentId); } catch { /* 同上 */ }
    }
    opts.onTaskAgentEvent?.(agentId, {
      type: 'worker_start', agentId, role: display, isAgentTool: true, task: p.description,
      model: p.executor.id, modelInherited: false, timestamp: startTime, isBackground: true,
    });
    const prompt = `You are one member of a team coordinated by Mevrel. When done, reply with what you changed and the real results of the checks you ran (no claims you did not verify).\n\n${p.prompt}`;
    void (async () => {
      const r = await p.executor.run({
        prompt, cwd, signal: task.abortController.signal, ...(p.resume ? { resume: p.resume } : {}),
        onEvent: (ev) => {
          /* 停在交互提示上: 只挂到它的后台任务上 (主线据此提示), 不进时间线、不算进展 (V-18) */
          if (ev.type === 'awaiting_input') { opts.backgroundManager.setAwaitingInput(agentId, ev.prompt); return; }
          /* 在等调用上限的空位 (G-01): 只记进看板 —— 统筹看到「排队」不会当卡住重派 */
          if (ev.type === 'waiting_slot') { if (teamId) { try { getTeamLedger().setWaitingSlot(agentId, ev.note); } catch { /* ignore */ } } return; }
          opts.onTaskAgentEvent?.(agentId, { ...ev, workerRole: display, isAgentTool: true, workerTask: p.description.substring(0, 60) } as any);
          opts.backgroundManager.updateProgress(agentId, ev as any);
          if (!teamId) return;
          try {
            if (ev.type === 'tool_call_end') getTeamLedger().observeToolEnd(agentId, { name: ev.name, args: ev.args, success: ev.success, output: ev.output, targetPath: ev.targetPath }, cwd);
            else if (ev.type === 'tool_call_start') getTeamLedger().touch(agentId);
            else if (ev.type === 'token_usage') getTeamLedger().noteTokens(teamId, agentId, { input: ev.promptTokens, output: ev.completionTokens, cacheRead: ev.cacheReadTokens });
          } catch { /* ignore */ }
        },
      }).catch((err: any): ExternalRunResult => ({ ok: false, text: '', error: err?.message ?? String(err) }));
      if (teamId) {
        const ext = { executorId: p.executor.id, workDir: cwd, description: p.description, teamRole: p.teamRole, resume: r.resume };
        externalMembers.set(savedKey(teamId, agentId), ext);
        /* 也记进账本: 内存那份关了 app 就没了, 隔夜回来再派只能从头读仓库 (V-21) */
        if (r.resume?.id || r.resume?.worktree) { try { getTeamLedger().memberExternalResume(teamId, agentId, ext); } catch { /* 账本不能影响交付 */ } }
      }
      const note = r.note ? `\n\n${r.note}` : '';
      if (!r.ok || r.error) {
        opts.backgroundManager.fail(agentId, `${display}: ${r.error ?? 'failed'}${r.text ? `\n\n${r.text}` : ''}${note}`, r.aborted ? 'user' : 'system');
      } else {
        const sized = sizeSubAgentOutput(r.text || '(no output)', { agentRole: display });
        opts.backgroundManager.complete(agentId, sized.output + note, r.lastWords);
      }
      opts.onTaskAgentEvent?.(agentId, {
        type: 'worker_complete', agentId, role: display, isAgentTool: true,
        summary: r.error ? undefined : (r.text || '').substring(0, 200), error: r.error, success: r.ok && !r.error,
        duration: Date.now() - startTime, toolCount: 0, timestamp: Date.now(), isBackground: true,
      });
    })();
    return agentId;
  };

  /**
   * 让一个已收尾 (完成 / 失败 / 被停 / 重启中断) 的成员接着干。send_message 给不在跑的成员时走这里。
   * 有它上一轮的对话就原样接上; 没有 (进程重启过) 就用账本交接。满了照样排队。
   */
  const resumeMember: MemberResumer = async (to, message) => {
    const teamId = opts.sessionId;
    if (!teamId) return '[ERROR] No team in this session.';
    const known = opts.backgroundManager.resolveAgent(to);
    const agentId = known?.agentId ?? to;
    const ledger = getTeamLedger();
    const m = ledger.view(teamId).members.get(agentId);
    const saved = savedMembers.get(savedKey(teamId, agentId));
    if (!saved && !m) return `[ERROR] No team member "${to}". Members: ${[...ledger.view(teamId).members.keys()].filter((k) => k !== 'lead').join(', ') || '(none)'}.`;
    if (known?.status === 'running' || m?.status === 'running' || m?.status === 'stalled') {
      return `[ERROR] ${agentId} is still running — the message goes to it directly; this path is only for finished members.`;
    }
    /* 外部成员 (本机 Codex / DeepSeek Harness …): 它们的 CLI 一次一跑, 没有我们能接的对话 —— 按账本交接
     * (原任务 + 它写过的文件 + 真实检查) 再起一次, 记在同一个成员名下 */
    /* 进程重启过内存那份就空了 —— 账本里重放出来的同一份 (member_resume) 接上 */
    const ext = externalMembers.get(savedKey(teamId, agentId)) ?? m?.external;
    const executor = findExternalExecutor(ext?.executorId ?? (m?.agentType === 'external' ? m?.model : undefined));
    if (executor) {
      if (!m) return `[ERROR] No ledger record for ${agentId}; dispatch a new ${executor.name} member instead.`;
      /* 能续上它自己的会话 (E-02) 就只发这句跟进, 回到它上一轮的副本里接着改; 不能就带交接书 (E-03) 新起 */
      const warm = !!(executor.canResume && ext?.resume?.id);
      const launched = launchExternal({
        agentId, agentName: known?.name, executor,
        prompt: warm
          ? `Follow-up from the coordinator:\n${message}`
          : coldResumePrompt(m, message, opts.workDir).replace('(the app restarted)', '(it is an external CLI; each run starts fresh)'),
        description: ext?.description ?? m.description ?? 'continue', teamRole: ext?.teamRole ?? m.role,
        workDir: ext?.workDir ?? opts.workDir, resumed: true, ...(warm ? { resume: ext!.resume } : {}),
      });
      return JSON.stringify({ status: 'resumed', agentId: launched, executor: executor.name, with_previous_context: warm });
    }
    const agentType = saved?.agentType ?? getAgentType(m?.agentType);
    let providerId = saved?.providerId ?? opts.providerId;
    let modelName = saved?.modelName ?? opts.modelName;
    if (!saved && m?.model && opts.resolveModelAlias) {
      const r = opts.resolveModelAlias(m.model);
      if (r) { providerId = r.providerId; modelName = r.modelName; }
    }
    const description = saved?.description ?? m?.description ?? 'continue';
    const teamRole = saved?.teamRole ?? m?.role;
    const prompt = saved ? `Follow-up from the coordinator:\n${message}` : coldResumePrompt(m!, message, opts.workDir);
    const go = () => launchBackground({
      agentId, agentName: known?.name, prompt, description, agentType, providerId, modelName,
      modelInherited: modelName === opts.modelName, workDir: saved?.workDir, teamRole, resume: saved, resumed: true,
    });
    if (opts.backgroundManager.countActiveSlots() + launching >= getMaxConcurrentAgents()) {
      const key = `q${++queueSeq}`;
      try { ledger.queued(teamId, key, `${agentId}: ${message.slice(0, 60)}`, teamRole); } catch { /* ignore */ }
      const position = enqueueDispatch({ key, teamId, signal: opts.abortSignal, start: async () => { go(); } }, () => opts.backgroundManager.countActiveSlots());
      return JSON.stringify({ status: 'queued', agentId, queue_position: position, message: `All slots busy; ${agentId} resumes when one frees (#${position}). Its delivery arrives as usual.` });
    }
    go();
    return JSON.stringify({
      status: 'resumed', agentId, with_previous_context: !!saved,
      message: saved
        ? `${agentId} resumed with its full previous context. Its delivery arrives as usual (<agent-completion>).`
        : `${agentId} restarted from the ledger handoff (its earlier conversation was lost in the restart). Its delivery arrives as usual.`,
    });
  };
  if (opts.sessionId) memberResumers.set(opts.sessionId, resumeMember);
  /* 插件的具名工具 (codex_delegate …) 也从这里派成员 —— 两个入口一条路 */
  if (opts.sessionId) {
    setExternalLauncher(opts.sessionId, (executorId, p) => {
      const executor = findExternalExecutor(executorId);
      if (!executor) throw new Error(`unknown external agent ${executorId}`);
      return launchExternal({
        agentId: p.name || `${executor.name.replace(/\s+/g, '')}-${++counter}`, agentName: p.name, executor,
        prompt: p.prompt, description: p.description || p.prompt.slice(0, 40), teamRole: p.role,
      });
    });
  }

  // ====================
  // Tool definition
  // ====================

  /** 指向本工具自己的 function —— 排队的派发到点后用同样的参数再走一遍 (见下方排队) */
  let selfInvoke: Tool['function'] | null = null;
  const toolDef: Tool = {
    name: 'agent',
    description: `Launch a task-agent to do a substantial, self-contained chunk of work.

⚠️ A normal sub-agent starts cold: it only gets a short excerpt of your recent messages (no tool results, nothing you read), so it spends minutes re-reading what you already know. Doing it yourself is usually faster and better-informed. Delegate only when the work is big enough to pay that back. With fork=true it instead starts from this whole conversation (see fork).

DON'T dispatch when:
- You could finish it yourself in a few tool calls (reading a known file, one edit, a single test run) — just do it.
- It needs context only you have (what the user actually meant, decisions made earlier in this conversation) — unless you fork.
- You'd immediately sit idle waiting for it — that's strictly slower than doing it inline.
- An agent is already running the same task. Re-dispatching does NOT speed it up; it creates two agents writing the same files.

DO dispatch when:
- The work is long AND separable (a whole subsystem, a broad refactor, a wide search across many files).
- You have 2+ such chunks touching DIFFERENT files and can genuinely work in parallel.


Concurrency: at most ${getMaxConcurrentAgents()} agents run at once (foreground ones count too). Background dispatches beyond that are QUEUED and start automatically when a slot frees — you get "queued", then the usual <agent-completion>. Do not re-dispatch queued work.

⚠️ Parallel dispatch boundaries: agents write to the SHARED workspace with NO cross-agent file locks. Partition parallel tasks by file/directory so no two agents touch the same file. Tell each parallel member to run only its own part's checks — the full test suite is red while teammates are mid-work; you run the full suite once they have all delivered. If task B depends on task A's output (e.g. views need routes' new params), dispatch B AFTER A's completion notice — not in parallel.

Every member is fully capable — same toolset: read/write files, run commands and tests, search the web. Tell it what "done" means (e.g. "tests pass") and it verifies its own work. Agents run in the background by default, so you keep working and get notified when one finishes; pass run_in_background=false only when the next step strictly depends on its output. Completion reports include a changed-files list — use it to spot-verify and detect overlap.

A dispatched agent is still running until you get its <agent-completion>. "Still running" is NOT failure — never re-dispatch to "retry" it.`,
    parameters: {
      type: 'object',
      properties: {
        description: {
          type: 'string',
          description: 'A 3-5 word summary of the task',
        },
        prompt: {
          type: 'string',
          description: 'Detailed task instructions. Be specific, with clear completion criteria.',
        },
        type: {
          type: 'string',
          enum: getAvailableAgentTypes().map(t => t.id),
          description: 'Optional focus. Every member has the same full toolset (read/write files, run commands and tests, web search) — the type only shapes its focus; usually omit it. '
            + 'plan = produce a design | research = deep research into a REQUIREMENTS.md | verify = actually run and try to break changes, report rather than fix | online = also drives the embedded browser (stops at payment/login/captcha).',
        },
        model: {
          type: 'string',
          ...(availableModels.length > 0 ? { enum: [...availableModels.map(m => m.id), ...externalExecutors.map((e) => e.id)] } : {}),
          description: 'Optional model for this member. If the user assigned models to roles, set `role` instead and the team\'s model is used; '
            + 'pass `model` only to override that for this one task. With no user assignment, omit it to inherit your model, '
            + 'and downgrade only for simple mechanical subtasks.'
            + (availableModels.length > 0
              ? `\nAvailable right now (nothing else will work): ${describeAvailableModels(availableModels)}`
              : '')
            + (externalExecutors.length
              ? `\nAlso on this machine (external agents, the user's own account — background, not counted toward concurrency, shown on the team board like any member): ${describeExternalExecutors(externalExecutors)}. `
                + 'Dispatch them through this tool or their *_delegate tools — never by running their CLI in the shell yourself (that blocks you, nobody can see it, and it bypasses their sandbox). '
                + 'Use one when the user asked for it or assigned it to a role; otherwise you may suggest it — ask first, it spends the user\'s own quota.'
              : ''),
        },
        /* V-20: 接着用户自己在 Codex / Claude Code 里开过的会话干 (id 从 director_sessions 拿) */
        ...(externalExecutors.some((e) => e.canResume) ? {
          resume_session: {
            type: 'string',
            description: 'Only with an external agent `model`: continue one of the user\'s own existing sessions of that agent (id from director_sessions) instead of starting fresh; `prompt` is then just the follow-up.',
          },
        } : {}),
        role: {
          type: 'string',
          description: 'The team role this member plays, in the user\'s words (e.g. "规划", "写代码", "reviewer"). '
            + 'If assign_roles recorded a model for this role, that model is used automatically. Shown on the team board.',
        },
        name: {
          type: 'string',
          description: 'Optional agent name, used to reference it from SendMessage (e.g. "researcher"). Auto-assigned as Agent-N when omitted.',
        },
        run_in_background: {
          type: 'boolean',
          default: true,
          description: 'Default true (background): returns immediately so you can keep working; you are notified when the agent finishes. '
            + 'This is the point of delegating — a foreground agent blocks you until it is done, which is rarely better than doing the work yourself. '
            + 'Pass false only when the very next step strictly depends on its output and you have nothing else to do meanwhile.',
        },
        auto_background_ms: {
          type: 'number',
          description: 'Milliseconds after which a foreground agent automatically moves to the background. If it has not finished by then, it continues in the background.',
        },
        isolation: {
          type: 'string',
          enum: ['worktree'],
          description: 'Set to "worktree" to work in an isolated git branch.',
        },
        fork: {
          type: 'boolean',
          description: 'true = the agent starts from a copy of this whole conversation (every message, file read and tool result so far) and reuses its prompt cache, so inheriting it is cheap. '
            + 'Write the prompt as a short instruction ("now check X and fix Y") — no need to restate context. '
            + 'Use it for work that depends on what you have already seen; you get back a short report, so your own context stays small. '
            + 'Results of tool calls made in the same batch as the fork are not visible to it — dispatch it after they return. '
            + 'A fork always runs on your model; type and model are ignored.',
        },
        /* 12-15: Target 的块交给成员 —— 块跟成员绑定, 交付后自动变「待核验」(见 targetModeTools 块分给成员) */
        block: {
          type: 'string',
          description: 'Only during a Target Mission: the strategy block id this member takes (e.g. "b3"). '
            + 'The block is recorded as in progress under this member; when the member delivers, it becomes "delivered — verify" and the completion notice tells you how to verify it. '
            + 'You then check it yourself and plan_block complete it with your evidence, or send_message the member to rework. One block per member; no effect outside a Target Mission.',
        },
      },
      required: ['description', 'prompt'],
    },
    async function(args: any, context?: { signal?: AbortSignal }) {
      const description: string = args.description || 'Sub-agent task';
      const conductorMain = isConductorMain(opts.sessionId);
      const prompt: string = args.prompt && conductorMain
        ? args.prompt + CONDUCTOR_WORKER_REPORT_RULE_ZH
        : args.prompt;
      /* 归一化 typeId: trim + toLowerCase.
       *   Registry map key 是 lowercase (code/shell/plan/verify), buildAgentTypesPrompt 也告诉 LLM 用 lowercase,
       *   但 LLM 偶尔发 "Code" / "PLAN". 单点归一化避免 106 次/日 "Unknown agent type" 白 iter. */
      const rawTypeId: string | undefined = args.type;
      const typeId: string | undefined = rawTypeId ? String(rawTypeId).trim().toLowerCase() : undefined;
      const agentName: string | undefined = args.name;
      /* 一次性宿主 (neox -p) 不允许后台 agent: 降级为前台同步等待, 否则 turn 一结束进程就退,
       * 子 agent 被杀、产出全丢且退出码 0。降级只影响调度方式, 工作照做, 对模型是透明的。 */
      const backgroundAllowed = opts.allowBackgroundAgents !== false;
      /* 指挥模式的主循环: 一律前台 —— 同一轮并排派的几个本来就并行 (agent 在 PARALLEL_SAFE_TOOLS),
       * 汇报一起回来; 走后台的话主管会拿 list_agents / 定时唤醒去轮询, 每轮询一次就按贵价把整段上下文读一遍。 */
      const runInBackground: boolean = args.run_in_background !== false && backgroundAllowed && !conductorMain;
      if (args.run_in_background !== false && !backgroundAllowed) {
        cliLogger.info('AGENT_TOOL', 'run_in_background 降级为前台 (一次性宿主不支持后台 agent)');
      }
      const isolation: string | undefined = args.isolation;
      const rawOutput: boolean = args.raw_output === true;
      const noTools: boolean = args.no_tools === true;
      const pinnedWorkDir: string | undefined = typeof args.workDir === 'string' && args.workDir.trim()
        ? args.workDir.trim() : undefined;
      const modelAlias: string | undefined = args.model;
      const inferRole = (): string | undefined => {
        if (!opts.sessionId) return undefined;
        try {
          const roles = getTeamLedger().view(opts.sessionId).roles.map((r) => r.role);
          if (roles.length === 0) return undefined;
          const hay = `${args.description ?? ''} ${String(args.prompt ?? '').slice(0, 120)}`;
          const hits = roles.filter((r) => hay.includes(r));
          return hits.length === 1 ? hits[0] : undefined;
        } catch { return undefined; }
      };
      const teamRole: string | undefined = typeof args.role === 'string' && args.role.trim() ? args.role.trim() : inferRole();
      /* fork 永远跑主会话的模型 —— 换模型就吃不到主会话的缓存, fork 的意义就没了 */
      /* fork 永远跑主会话的模型。两种情况降成普通子 agent:
       *   · 指挥模式 —— fork 等于让 (贵的) 负责人自己干
       *   · 点名了别的模型 —— 「先用 Opus 规划, 再让 deepseek 一项一项干」, Opus 派活时既带 fork 又带
       *     model 的话, 以前 model 被忽略、照样跑 Opus。用户点名的模型优先, 缓存复用排第二。 */
      const namedOtherModel = typeof args.model === 'string' && args.model.trim() !== '' && args.model.trim() !== opts.modelName;
      const fork: boolean = args.fork === true && !conductorMain && !namedOtherModel;
      if (args.fork === true && !fork) {
        cliLogger.info('AGENT_TOOL', `fork 降为普通子 agent: ${conductorMain ? '指挥模式' : `点名模型 ${args.model}`}`);
      }

      if (!prompt) return '[ERROR] 需要提供 prompt 参数';

      /* 2.5: 递归深度检查 — 在最早 fail-fast, 避免任何无谓的资源分配 (worktree / model lookup).
       *   错误消息明确告诉 LLM 当前深度 + 上限 + 建议, 让它不要继续尝试 spawn. */
      const currentDepth = agentDepthStore.getStore() ?? 0;
      if (currentDepth >= MAX_AGENT_NESTING_DEPTH) {
        return `[ERROR] Sub-agent nesting depth limit reached (depth=${currentDepth}, max=${MAX_AGENT_NESTING_DEPTH}). \
You are already inside a nested agent — spawning deeper would burn tokens without parallelism gain. \
Either complete the work in the current context, or break it into sibling tasks at the same depth.`;
      }

      const blockId = typeof args.block === 'string' ? args.block.trim() : '';
      let bindBlock = false;
      if (blockId) {
        const claim = checkTargetBlockClaim(opts.sessionId, blockId);
        if (claim.ok) bindBlock = claim.bind;
        else if (!args.__fromQueue) return `[ERROR] ${claim.error}`;
      }
      /* 派出去之后: 点了块就绑块; 没点块而目标里还没拆块 → 一人一块自动记进计划 (见 adoptRunningMembersAsBlocks) */
      const bindBlockTo = (memberId: string) => {
        try {
          if (bindBlock) bindTargetBlock(opts.sessionId, blockId, memberId);
          else adoptRunningMembersAsBlocks(opts.sessionId);
        } catch (e: any) { cliLogger.warn('AGENT_TOOL', `记 Target 块失败: ${e?.message ?? e}`); }
      };

      /* 角色成员池 (11-29): 没点名模型、会话里也没 assign_roles 过这个角色 → 从用户长期定的分工里现挑一个
       * (额度到线 / 满员的跳过)。同一角色连派几块会分到不同成员上。 */
      let poolPick: { model: string; note?: string } | undefined;
      if (!modelAlias && !fork && teamRole && opts.sessionId && !getTeamLedger().roleModel(opts.sessionId, teamRole)) {
        const running = getTeamLedger().runningMembers(opts.sessionId).map((m) => ({ model: m.model, role: m.role }));
        const r = await pickRoleMember(teamRole, { teamId: opts.sessionId, cwd: pinnedWorkDir || opts.workDir, running });
        if (r && 'error' in r) return `[ERROR] ${r.error}`;
        if (r) {
          poolPick = r;
          cliLogger.info('AGENT_TOOL', `角色池 ${teamRole} → ${r.model}${r.note ? ` (${r.note})` : ''}`);
        }
      }

      {
        const teamExecModel = !modelAlias && teamRole && opts.sessionId ? (getTeamLedger().roleModel(opts.sessionId, teamRole)?.model ?? poolPick?.model) : undefined;
        const executor = findExternalExecutor(modelAlias) ?? findExternalExecutor(teamExecModel);
        if (executor) {
          if (!executor.available()) {
            return `[ERROR] ${executor.name} is not installed / not runnable on this machine.${executor.installHint ? ` ${executor.installHint}` : ''} `
              + 'Pick a Mevrel model for this member instead, or tell the user.';
          }
          if (!backgroundAllowed) return `[ERROR] ${executor.name} members run in the background, which this host does not support.`;
          const resumeSession = typeof args.resume_session === 'string' ? args.resume_session.trim() : '';
          if (resumeSession && !executor.canResume) return `[ERROR] ${executor.name} cannot continue an existing session; dispatch it fresh with a self-contained prompt.`;
          const id = launchExternal({
            agentId: agentName || `${executor.name.replace(/\s+/g, '')}-${++counter}`, agentName, executor, prompt, description,
            teamRole, workDir: pinnedWorkDir, ...(resumeSession ? { resume: { id: resumeSession } } : {}),
          });
          bindBlockTo(id);
          return externalLaunchedReply(id, executor) + (poolPick && poolPick.model === executor.id ? `\n${teamRole} → ${executor.name}${poolPick.note ? ` (${poolPick.note})` : ''}` : '');
        }
      }

      if (typeId) {
        const available = getAvailableAgentTypes().map(t => t.id);
        /* 内部类型 (research_worker) 不列给模型看, 但工具内部派发必须认得 */
        if (!isKnownAgentType(typeId)) {
          return `[ERROR] Unknown agent type "${rawTypeId}". Available: ${available.join(', ')}. \
Either pick one of those, or omit the type parameter to use the default '${DEFAULT_AGENT_TYPE_ID}' agent.`;
        }
      }
      const agentType = getAgentType(typeId);

      // 模型覆盖
      /* 默认模型: 用户为当前主模型配过子 Agent 模型就用它, 否则继承主模型。
         现取而不是建工具时定死 —— host 按 session 缓存, 定死的话会话中途改设置不生效。 */
      /* 会话预算模式: 子 agent 默认跟主 agent 用同一个 (便宜的) 模型, 不吃全局「子 Agent 模型」配置
       * —— 那个配置可能指向贵模型; 只有 plan / verify 两类走用户选的规划模型。 */
      const budgetCfg = fork ? null : getSessionBudget(opts.parentSessionId ?? opts.sessionId);
      const configuredDefault = fork || budgetCfg ? null : (opts.getTaskAgentRoute?.() ?? null);
      let agentProviderId = configuredDefault?.providerId || opts.providerId;
      let agentModelName = configuredDefault?.modelName || opts.modelName;
      /* modelInherited: 调用方没指定 model, 或指定了但没解析成功 (退回主 agent 模型) —
       * 两种都算"跟主力同款"。UI 据此决定要不要挂模型标签: 继承的不挂, 否则每个子 agent
       * 都顶着一个跟主力一样的标签, 纯噪音。 */
      let modelInherited = true;
      const advisor = budgetCfg
        ? (budgetCfg.worker ?? advisorRouteFor(opts.parentSessionId ?? opts.sessionId, agentType.id))
        : null;
      if (advisor) {
        agentProviderId = advisor.providerId;
        agentModelName = advisor.modelName;
        modelInherited = false;
        cliLogger.info('AGENT_TOOL', `预算模式: ${agentType.id} 走规划模型 ${agentProviderId}/${agentModelName}`);
      }
      const roleModel = fork ? undefined : (agentType as { model?: string }).model;
      if (roleModel && opts.resolveModelAlias) {
        const resolved = opts.resolveModelAlias(roleModel);
        if (resolved) {
          agentProviderId = resolved.providerId;
          agentModelName = resolved.modelName;
          modelInherited = false;
          cliLogger.info('AGENT_TOOL', `角色 ${agentType.id} 钉死模型: ${roleModel} → ${agentProviderId}/${agentModelName}`);
        } else {
          cliLogger.warn('AGENT_TOOL', `角色 ${agentType.id} 写的模型 "${roleModel}" 解析不到`);
          return `[ERROR] 角色 "${agentType.id}" 的定义里写的模型 "${roleModel}" 现在用不了。`
            + (availableModels.length > 0
              ? `\n当前可用: ${describeAvailableModels(availableModels)}`
              : '\n(这一刻列不出可用模型 —— 可能是订阅信息还没拉到, 或者没有配置任何 provider。)')
            + `\n改 .neox/agents/${agentType.id}.md 里的 model 字段 (改完立即生效, 不用重启), `
            + '或者这次派发时用 model 参数临时指定一个。';
        }
      }
      const teamRoleModel = !fork && teamRole && opts.sessionId ? (getTeamLedger().roleModel(opts.sessionId, teamRole) ?? (poolPick ? { role: teamRole, model: poolPick.model } : undefined)) : undefined;
      if (teamRoleModel && !modelAlias && opts.resolveModelAlias) {
        const resolved = opts.resolveModelAlias(teamRoleModel.model);
        if (resolved) {
          agentProviderId = resolved.providerId;
          agentModelName = resolved.modelName;
          modelInherited = false;
          cliLogger.info('AGENT_TOOL', `团队角色 ${teamRole} → ${agentProviderId}/${agentModelName}`);
        } else {
          return `[ERROR] 团队分工里「${teamRole}」用的模型 "${teamRoleModel.model}" 现在用不了。`
            + (availableModels.length > 0 ? `\n当前可用: ${describeAvailableModels(availableModels)}` : '')
            + '\n用 assign_roles 换一个, 或者这次派发时用 model 参数临时指定。';
        }
      }
      if (modelAlias && !fork && opts.resolveModelAlias) {
        const resolved = opts.resolveModelAlias(modelAlias);
        if (resolved) {
          agentProviderId = resolved.providerId;
          agentModelName = resolved.modelName;
          modelInherited = false;
          cliLogger.info('AGENT_TOOL', `Model override: ${modelAlias} → ${agentProviderId}/${agentModelName}`);
        } else {
          cliLogger.warn('AGENT_TOOL', `派发时点名的模型 "${modelAlias}" 解析不到`);
          return `[ERROR] 模型 "${modelAlias}" 现在用不了。`
            + (availableModels.length > 0
              ? `\n当前可用: ${describeAvailableModels(availableModels)}`
              : '\n(这一刻列不出可用模型 —— 可能是订阅信息还没拉到, 或者没有配置任何 provider。)')
            + '\n换一个, 或者去掉 model 参数继承主 agent 的模型。';
        }
      }
      appendDiagLog('AGENT_TOOL_DISPATCH_INTENT', {
        chosenProviderId: agentProviderId, chosenModel: agentModelName,
        modelInherited, alias: modelAlias ?? null,
        defaultProviderId: opts.providerId, defaultModel: opts.modelName,
        configuredDefault,
      });
      /** register 时随 task 存下来, 一路带到事件/UI — 见 BackgroundAgentTask.model */
      const modelMeta = {
        model: agentModelName,
        providerId: agentProviderId,
        modelInherited,
      };

      /* 重复派发闸门 —— 同一任务已有 agent 在跑就不再开第二个.
       *   只拦归一化后完全相同的 description/prompt (判据见 findDuplicateRunning),
       *   正当的分区并行不受影响. */
      const dup = opts.backgroundManager.findDuplicateRunning(description, prompt, opts.sessionId);
      if (dup) {
        cliLogger.warn('AGENT_TOOL', `duplicate dispatch blocked: 「${description}」已由 ${dup.agentId} 在跑`);
        return JSON.stringify({
          status: 'already_running',
          agentId: dup.agentId,
          name: dup.name,
          description: dup.description,
          still_running: true,
          do_not_redispatch: true,
          message:
            `任务「${description}」已经有 agent "${dup.agentId}" 在执行了(已跑 ` +
            `${Math.round((Date.now() - dup.startedAt) / 1000)} 秒), **本次派发已被拦截, 没有启动新 agent**。\n\n` +
            `⚠️ 不要再重复派发同一个任务。\n` +
            `✅ 它完成时结果会以 <agent-completion> 自动送达你。\n` +
            (dup.name ? `✅ 想问进度可 SendMessage(to: "${dup.name}")。\n` : '') +
            `✅ 现在该做的是: 去做与它**不重叠**的其他工作, 或直接等它的完成通知。`,
        });
      }

      let agentId = agentName || `Agent-${++counter}`;
      const startTime = Date.now();

      // Worktree isolation — 全程显式 cwd, 不 process.chdir (并发安全)
      let worktreeInfo: AgentWorktreeInfo | null = null;
      if (isolation === 'worktree') {
        worktreeInfo = await createAgentWorktree(opts.workDir);
      }

      // === 后台模式 ===
      /* 满了就排队 (不再失败): 先回「已排队」, 有空位自动用同样的参数再派一次 */
      if (runInBackground && !args.__fromQueue && selfInvoke
        && opts.backgroundManager.countActiveSlots() + launching >= getMaxConcurrentAgents()) {
        const key = `q${++queueSeq}`;
        const invoke = selfInvoke;
        if (opts.sessionId) { try { getTeamLedger().queued(opts.sessionId, key, description, teamRole); } catch { /* ignore */ } }
        const position = enqueueDispatch({
          key,
          teamId: opts.sessionId,
          signal: opts.abortSignal,
          start: () => Promise.resolve(invoke({ ...args, __fromQueue: true }, context)),
        }, () => opts.backgroundManager.countActiveSlots());
        cliLogger.info('AGENT_TOOL', `并发已满, 「${description}」排队 #${position}`);
        return JSON.stringify({
          status: 'queued',
          queue_position: position,
          description,
          do_not_redispatch: true,
          message: `已有 ${getMaxConcurrentAgents()} 个成员在跑, 「${description}」已排队 (第 ${position} 位), 有空位会自动开跑, `
            + '完成时照常以 <agent-completion> 送达。不要重复派这个任务; 你可以继续干别的。',
        });
      }
      if (runInBackground) {
        agentId = launchBackground({
          agentId, agentName, prompt, description, agentType,
          providerId: agentProviderId, modelName: agentModelName, modelInherited,
          workDir: worktreeInfo?.path ?? pinnedWorkDir, worktreeInfo, fork, teamRole,
        });
        bindBlockTo(agentId);

        return JSON.stringify({
          status: 'background_launched',
          agentId,
          name: agentName,
          agentType: agentType.id,
          description,
          still_running: true,
          do_not_redispatch: true,
          message:
            `${agentType.name} agent "${agentId}" 已在后台启动, 任务「${description}」。\n` +
            `⚠️ 不要为同一任务再派 agent(会并发写同一批文件)。结果完成时以 <agent-completion> 自动送达。` +
            (agentName ? ` 想问进度可 SendMessage(to: "${agentName}")。` : '') +
            teamDispatchNote(agentId, agentType, agentModelName),
        });
      }

      // === 同步模式（支持自动转后台）===
      /* 同理: 一次性宿主下不允许"前台跑着超时自动转后台" —— 转后台等于把剩下的活扔给一个
       * 马上要被杀掉的进程。置 0 = 一直前台等到 AGENT_HARD_TIMEOUT_MS 为止。 */
      const autoBackgroundMs = backgroundAllowed ? (Number(args.auto_background_ms) || 0) : 0;

      const foregroundTask = opts.backgroundManager.register(
        agentId, description, prompt, opts.sessionId, agentName, { synchronous: true, ...modelMeta },
      );
      agentId = foregroundTask.agentId; // 同上: 撞名改名后以返回值为准
      if (worktreeInfo) registerAgentWorktree(agentId, worktreeInfo); // 以最终 agentId 登记
      bindBlockTo(agentId);

      opts.onTaskAgentEvent?.(agentId, {
        type: 'worker_start',
        agentId,
        role: agentType.name,
        isAgentTool: true,
        task: description,
        model: agentModelName,
        modelInherited,
        timestamp: startTime,
      });

      const runAbortController = new AbortController();
      const abortRun = (signal: AbortSignal) => {
        if (!runAbortController.signal.aborted) {
          runAbortController.abort((signal as any).reason || new Error('agent aborted'));
        }
      };
      const linkedSignals = [
        opts.abortSignal,
        foregroundTask.abortController.signal,
        context?.signal,
      ].filter((s): s is AbortSignal => !!s);
      const abortListeners: Array<{ signal: AbortSignal; handler: () => void }> = [];
      for (const signal of linkedSignals) {
        if (signal.aborted) abortRun(signal);
        else {
          const handler = () => abortRun(signal);
          abortListeners.push({ signal, handler });
          signal.addEventListener('abort', handler, { once: true });
        }
      }
      const cleanupAbortLinks = () => {
        for (const { signal, handler } of abortListeners) {
          signal.removeEventListener('abort', handler);
        }
        abortListeners.length = 0;
      };
      const abortSignal = runAbortController.signal;
      let pendingBackgroundHost: AgentRuntimeHost | null = null;
      const agentPromise = runAgent(
        agentId,
        prompt,
        description,
        agentType,
        abortSignal,
        agentProviderId,
        agentModelName,
        worktreeInfo?.path ?? pinnedWorkDir,
        autoBackgroundMs > 0
          ? (host) => {
              pendingBackgroundHost = host;
              opts.backgroundManager.attachRuntimeHost(agentId, host);
            }
          : (host) => {
              opts.backgroundManager.attachRuntimeHost(agentId, host);
            },
        fork,
        noTools,
        teamRole,
      );

      if (autoBackgroundMs > 0) {
        // 用可清理的定时器, race 结束后必 clear, 避免空转定时器泄漏(历史隐患:
        // agentPromise 先完成时 setTimeout 不被清, 挂到期才回收)。
        let bgTimerId: ReturnType<typeof setTimeout> | undefined;
        const bgTimer = new Promise<'background'>(resolve => {
          bgTimerId = setTimeout(() => resolve('background'), autoBackgroundMs);
          if (typeof bgTimerId?.unref === 'function') bgTimerId.unref();
        });
        let raceResult: { type: 'done'; result: any } | { type: 'background' };
        try {
          raceResult = await Promise.race([
            agentPromise.then(r => ({ type: 'done' as const, result: r })),
            bgTimer.then(type => ({ type })),
          ]);
        } finally {
          if (bgTimerId) clearTimeout(bgTimerId);
        }

        if (raceResult.type === 'background') {
          // 转后台：保留原 task,不要用同一个 agentId 二次 register 覆盖 host/abort/progress。
          const marked = opts.backgroundManager.markBackgrounded(agentId);
          if (!marked) {
            opts.backgroundManager.register(agentId, description, prompt, opts.sessionId, agentName, { ...modelMeta });
          }
          if (pendingBackgroundHost) {
            opts.backgroundManager.attachRuntimeHost(agentId, pendingBackgroundHost);
          }
          cliLogger.info('AGENT_TOOL', `${agentId} auto-backgrounded after ${autoBackgroundMs}ms`);

          opts.onTaskAgentEvent?.(agentId, {
            type: 'worker_event',
            agentId,
            eventType: 'auto_backgrounded',
            workerRole: agentType.name,
            timestamp: Date.now(),
            isBackground: true,
          });

          // fire-and-forget 等待完成
          void agentPromise.then(result => {
            const wNote = finishAgentWorktree(agentId, worktreeInfo);
            if (result.error) {
              opts.backgroundManager.fail(agentId, result.error, result.timedOut ? 'watchdog' : 'system');
            } else {
              const sizedFnf = sizeSubAgentOutput(result.output, { agentRole: agentType.name });
              opts.backgroundManager.complete(agentId, sizedFnf.output + wNote);
            }
            cleanupAbortLinks();
            opts.onTaskAgentEvent?.(agentId, {
              type: 'worker_complete',
              agentId,
              role: agentType.name,
              isAgentTool: true,
              summary: result.error ? undefined : result.output.substring(0, 200),
              error: result.error,
              success: !result.error,
              duration: Date.now() - startTime,
              toolCount: result.toolCount,
              timestamp: Date.now(),
              isBackground: true,
            });
          }).catch(err => {
            const message = err?.message || String(err);
            opts.backgroundManager.fail(agentId, message);
            finishAgentWorktree(agentId, worktreeInfo);
            cleanupAbortLinks();
            opts.onTaskAgentEvent?.(agentId, {
              type: 'worker_complete',
              agentId,
              role: agentType.name,
              isAgentTool: true,
              summary: undefined,
              error: message,
              success: false,
              duration: Date.now() - startTime,
              toolCount: 0,
              timestamp: Date.now(),
              isBackground: true,
            });
          });

          return JSON.stringify({
            status: 'auto_backgrounded',
            agentId,
            name: agentName,
            agentType: agentType.id,
            description,
            still_running: true,
            do_not_redispatch: true,
            message:
              `${agentType.name} agent "${agentId}" 仍在后台继续执行任务「${description}」——` +
              `它**没有失败, 也没有停下**, 只是超过 ${autoBackgroundMs}ms 还没做完, 已转入后台。\n\n` +
              `⚠️ 不要为同一个任务再派一个 agent —— 它正在改文件, 再派一个会与它并发写同一批文件造成冲突。\n` +
              `✅ 它完成时结果会以 <agent-completion> 自动送达你, 你无需轮询。\n` +
              (agentName ? `✅ 想问进度可以 SendMessage(to: "${agentName}")。\n` : '') +
              `✅ 现在该做的是: 去做与「${description}」**不重叠**的其他工作; 若没有别的可做, 就直接等它的完成通知。`,
          });
        }

        // 正常完成（未超时）
        const result = raceResult.result;
        const worktreeNote = finishAgentWorktree(agentId, worktreeInfo);
        const sizedForCompleteAuto = result.error
          ? { output: '', truncated: false, originalLength: 0 }
          : sizeSubAgentOutput(result.output, { agentRole: agentType.name });
        if (result.error) opts.backgroundManager.fail(agentId, result.error, result.timedOut ? 'watchdog' : 'system');
        else opts.backgroundManager.complete(agentId, sizedForCompleteAuto.output);
        cleanupAbortLinks();
        opts.onTaskAgentEvent?.(agentId, {
          type: 'worker_complete',
          agentId,
          role: agentType.name,
          isAgentTool: true,
          summary: result.error ? undefined : result.output.substring(0, 200),
          error: result.error,
          success: !result.error,
          duration: Date.now() - startTime,
          toolCount: result.toolCount,
          timestamp: Date.now(),
        });
        if (result.error) return `[ERROR] ${result.error}`;
        if (rawOutput) return result.output;
        return sizedForCompleteAuto.output + opts.backgroundManager.getChangedFilesNote(agentId) + worktreeNote + foregroundBlockNote(agentId);
      }

      // 纯同步：无自动转后台
      const result = await agentPromise;
      const worktreeNote = finishAgentWorktree(agentId, worktreeInfo);

      const sized = result.error
        ? { output: '', truncated: false, originalLength: 0 }
        : sizeSubAgentOutput(result.output, { agentRole: agentType.name });

      if (result.error) opts.backgroundManager.fail(agentId, result.error, result.timedOut ? 'watchdog' : 'system');
      else opts.backgroundManager.complete(agentId, sized.output);
      cleanupAbortLinks();

      opts.onTaskAgentEvent?.(agentId, {
        type: 'worker_complete',
        agentId,
        role: agentType.name,
        isAgentTool: true,
        summary: result.error ? undefined : result.output.substring(0, 200),
        error: result.error,
        success: !result.error,
        duration: Date.now() - startTime,
        toolCount: result.toolCount,
        timestamp: Date.now(),
      });

      if (result.error) return `[ERROR] ${result.error}`;
      /* raw_output 连尾巴上的 changed-files / worktree 说明一起省掉 —— 那两段也是拼在
       * 输出末尾的自然语言, 拼进 JSON 同样解析不了。 */
      if (rawOutput) return result.output;
      return sized.output + opts.backgroundManager.getChangedFilesNote(agentId) + worktreeNote + foregroundBlockNote(agentId);
    },
  };
  /* 前台成员的结果直接作为工具结果返回 (没有 <agent-completion>), Target 块的核验提示也要跟上 */
  function foregroundBlockNote(memberId: string): string {
    try {
      const note = targetBlockNoteFor(opts.sessionId, memberId);
      return note ? `\n\n${note}` : '';
    } catch { return ''; }
  }
  selfInvoke = toolDef.function;
  return toolDef;
}

interface QueuedDispatch { key: string; teamId?: string; start: () => Promise<unknown>; signal?: AbortSignal }
const dispatchQueue: QueuedDispatch[] = [];
let queueSeq = 0;
let launching = 0;
let pumpTimer: ReturnType<typeof setInterval> | null = null;

function pumpDispatchQueue(activeCount: () => number): void {
  while (dispatchQueue.length > 0 && activeCount() + launching < getMaxConcurrentAgents()) {
    const next = dispatchQueue.shift()!;
    if (next.teamId) { try { getTeamLedger().dequeued(next.teamId, next.key); } catch { /* ignore */ } }
    if (next.signal?.aborted) continue;
    launching += 1;
    void next.start()
      .catch((err) => cliLogger.warn('AGENT_TOOL', `排队的派发开跑失败: ${err?.message ?? err}`))
      .finally(() => { launching -= 1; });
  }
  if (dispatchQueue.length === 0 && pumpTimer) { clearInterval(pumpTimer); pumpTimer = null; }
}

function enqueueDispatch(item: QueuedDispatch, activeCount: () => number): number {
  dispatchQueue.push(item);
  if (!pumpTimer) {
    pumpTimer = setInterval(() => pumpDispatchQueue(activeCount), 1500);
    (pumpTimer as { unref?: () => void }).unref?.();
  }
  return dispatchQueue.length;
}
