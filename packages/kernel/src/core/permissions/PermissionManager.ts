/**
 * Permission Manager - 工具权限管理系统
 *
 * 职责：
 * 1. 管理工具权限配置
 * 2. 检查工具是否允许执行
 * 3. 请求用户 approval
 * 4. 记忆用户的权限决策
 */

import type { Tool } from '../../types/index.js';
import type { ApprovalMode } from '../../types/configTypes.js';
import {
  ToolPermission,
  ToolCategory,
  type ToolPermissionConfig,
  type PermissionDecision,
  type PermissionMemory,
} from '../../types/permissions.js';
import {
  evaluateToolRisk,
  isHighRiskLevel,
  type ToolRiskAssessment,
} from '../toolRiskEvaluator.js';
import { getApprovalCache, type ApprovalKey } from './approvalCache.js';
import { getKernelConfig } from '../kernelConfigBridge.js';
import { isFileBornAfter, resolveSideEffect, type ToolSideEffect } from '../trust/provenance.js';
import type { SessionTaint } from '../trust/sessionTaint.js';
import { cliLogger } from '../../platform/cliLogger.js';
import { NEOX_HOME_DIRNAME } from '../../platform/neoxHome.js';
import type { GuardianReviewer } from './guardianReviewer.js';

/** "Always Allow" 永久记忆的固定 scope. 用户勾 remember 时强制写这个 scope,
 *  跟 sessionId 解耦, 所有会话共享, 配合 persistencePath 写盘后 daemon 重启不丢. */
const ALWAYS_ALLOW_SCOPE = '__always__';

/** 只跟用户对话、不产生副作用的工具 —— 任何档位都不弹批准 */
const USER_DIALOG_TOOLS = /^(ask_user|ask_user_question|ask_followup_question|update_plan|todo_?write)$/i;

/** 一份产物 (这个会话正在做的那份 PPT / 那个表) 的批准 key; 不是产物类工具返回 null。
 *  deck_* 一个会话只有一份当前稿; sheet_* 的 workbook 都建在本会话内, 按会话算一份。 */
export function artifactApprovalKey(toolName: string, scopeKey: string | undefined): string | null {
  if (!scopeKey) return null;
  if (/^deck_/.test(toolName) || toolName === 'create_slides') return `deck:${scopeKey}`;
  if (/^sheet_/.test(toolName)) return `sheet:${scopeKey}`;
  return null;
}

export interface PermissionMemoryStorage {
  /** 启动时读回。文件不存在 / 解析失败一律返回 null, 不要抛。 */
  load(): Record<string, PermissionMemory> | null;
  /** 覆盖写。宿主自己负责原子性 (临时文件 + rename)。 */
  save(entries: Record<string, PermissionMemory>): void;
}

/** 从 args 提取"细粒度缓存 key" — 只对 shell/exec 类工具启用,其他工具用 PermissionMemory 粗粒度够用 */
function extractFineGrainedApprovalKey(
  toolName: string,
  args: Record<string, any>,
): ApprovalKey | null {
  const name = toolName.toLowerCase();
  if (name === 'execute_shell' || name === 'execute_bash' || name === 'bash' || name === 'shell') {
    const command = typeof args?.command === 'string' ? args.command : null;
    if (!command) return null;
    const cwd = typeof args?.cwd === 'string' ? args.cwd : process.cwd();
    return { command, cwd };
  }
  // 其他工具:不启用细粒度缓存
  return null;
}

/**
 * Approval Request
 */
export interface ApprovalRequest {
  toolName: string;
  toolCategory: ToolCategory;
  args: Record<string, any>;
  reason?: string;
  allowRemember?: boolean;
  scopeKey?: string;
  risk?: ToolRiskAssessment;
  provenance?: ApprovalProvenanceInfo;
}

/**
 * Approval Result
 */
export interface ApprovalResult {
  approved: boolean;
  remember?: boolean;
}

/**
 * Approval Handler
 */
export type ApprovalHandler = (request: ApprovalRequest) => Promise<ApprovalResult>;

/**
 * Permission Manager Configuration
 */
export interface PermissionManagerConfig {
  /** Approval Handler (用于请求用户确认) */
  approvalHandler?: ApprovalHandler;

  /** 默认权限（如果工具没有配置） */
  defaultPermission?: ToolPermission;

  /** 权限记忆过期时间（毫秒） */
  memoryExpirationMs?: number;

  /** 按 scopeKey 解析审批模式（global / agent） */
  scopeModeResolver?: (scopeKey?: string) => ApprovalMode | undefined;

  /** "Always Allow" 的持久化后端。不传 = 不持久化 (测试 / cloud-runtime 的默认期望)。
   *  想落盘的宿主传 core 的 createFilePermissionStorage()。 */
  storage?: PermissionMemoryStorage | null;

  /**
   * AI Guardian 自动风险复核钩子 (Codex `guardian/` parity)。
   * 在向用户弹审批前运行 (跳过 manual 档 / provenance 来源闸 / critical 风险):
   *   - 'allow'    → 自动放行 (source: 'guardian')
   *   - 'deny'     → 直接拦截 (denyKind: 'denied_by_guardian')
   *   - 'escalate' → 照常交 approvalHandler 请用户确认
   */
  guardianReviewer?: GuardianReviewer;
}

export interface PermissionCheckContext {
  scopeKey?: string;
  /** 会话染色 (core/trust)。读过外部内容后, 外发 / 破坏类工具一律 ASK。 */
  taint?: Pick<SessionTaint, 'isTainted' | 'describe' | 'snapshot'>;
}

/** 审批请求里的来源说明 —— 给三端审批卡显示"为什么问"。 */
export interface ApprovalProvenanceInfo {
  sideEffect: ToolSideEffect;
  /** 一句话因果, 中文 */
  message: string;
  /** 去重后的来源引用 (主机名 / 文件名), ≤5 */
  refs: string[];
  suspectCount: number;
}

/**
 * Permission Manager
 */
export class PermissionManager {
  private config: PermissionManagerConfig;
  private toolPermissions: Map<string, ToolPermissionConfig> = new Map();
  private permissionMemory: Map<string, PermissionMemory> = new Map();
  /** 按产物批过的 (见 artifactApprovalKey) —— 只在内存, 进程重启即失效 */
  private artifactApprovals: Map<string, boolean> = new Map();

  /** 持久化后端 (null = 不持久化). */
  private readonly storage: PermissionMemoryStorage | null;
  private persistenceLoaded = false;
  private persistTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(config: PermissionManagerConfig = {}) {
    this.config = config;
    this.storage = config.storage ?? null;
    this.loadPersistedMemory();
  }

  /** 启动时 restore "always allow" memory. fail-safe: 后端返 null / 抛异常都不影响启动.
   *  诊断走 cliLogger (落 ~/.neox/logs, daemon 模式也写) — 不用 console.* (会被 patch-console
   *  污染 Ink 卡片, 见 memory feedback_infra_diagnostics_never_console). */
  private loadPersistedMemory(): void {
    if (!this.storage || this.persistenceLoaded) return;
    this.persistenceLoaded = true;
    try {
      const parsed = this.storage.load();
      if (parsed && typeof parsed === 'object') {
        for (const [key, mem] of Object.entries(parsed)) {
          if (mem && typeof mem === 'object' && typeof mem.toolName === 'string') {
            if (mem.expiresAt && Date.now() > mem.expiresAt) continue;
            this.permissionMemory.set(key, mem);
          }
        }
        cliLogger.info('PERM_PERSIST', `Loaded ${this.permissionMemory.size} always-allow entries`);
      }
    } catch (e: any) {
      cliLogger.warn('PERM_PERSIST', `Failed to load persisted permissions: ${e?.message ?? e}`);
    }
  }

  /** 防抖写盘 — 同 turn 多次 saveMemory 合并为一次写入. */
  private schedulePersist(): void {
    if (!this.storage) return;
    if (this.persistTimer) return;
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      this.persistNow();
    }, 100);
  }

  private persistNow(): void {
    if (!this.storage) return;
    try {
      const serializable: Record<string, PermissionMemory> = {};
      for (const [key, mem] of this.permissionMemory.entries()) {
        if (key.startsWith(`${ALWAYS_ALLOW_SCOPE}::`)) {
          if (mem.expiresAt && Date.now() > mem.expiresAt) continue;
          serializable[key] = mem;
        }
      }
      this.storage.save(serializable);
    } catch (e: any) {
      cliLogger.warn('PERM_PERSIST', `Failed to persist permissions: ${e?.message ?? e}`);
    }
  }

  /**
   * 设置工具权限配置
   */
  setToolPermission(config: ToolPermissionConfig): void {
    this.toolPermissions.set(config.toolName, config);
  }

  /**
   * 批量设置工具权限
   */
  setToolPermissions(configs: ToolPermissionConfig[]): void {
    configs.forEach(config => this.setToolPermission(config));
  }

  /** 动态挂载或卸载 Guardian 自动复核器 */
  setGuardianReviewer(reviewer: GuardianReviewer | undefined): void {
    this.config.guardianReviewer = reviewer;
  }

  /** 当前是否挂载了 Guardian 自动复核器 */
  hasGuardianReviewer(): boolean {
    return typeof this.config.guardianReviewer === 'function';
  }

  /**
   * 检查工具权限
   * @returns PermissionDecision
   */
  async checkPermission(
    tool: Tool,
    args: Record<string, any>,
    context: PermissionCheckContext = {}
  ): Promise<PermissionDecision> {
    const toolName = tool.name;
    const category = this.getToolCategory(tool);
    const configuredPermission = this.getToolPermission(tool);
    const scopeKey = context.scopeKey;
    const scopeMode = this.resolveScopeMode(scopeKey);
    const risk = evaluateToolRisk({ toolName, args, category });
    const highRisk = isHighRiskLevel(risk.level);
    const provenanceGate = this.resolveProvenanceGate(tool, args, risk, context.taint, scopeMode);
    /* 来源闸只加严不放松: 配置里显式 DENY 的仍然拒, 其余一律问 */
    const permission = provenanceGate
      ? (configuredPermission === ToolPermission.DENY ? ToolPermission.DENY : ToolPermission.ASK)
      : this.resolveEffectivePermission({
        toolName,
        category,
        configuredPermission,
        scopeMode,
        risk,
      });
    /* DIAG (yolo-still-asks): 决策一行 log, 写 ~/.neox/logs/cli-*.log. 复现后 grep [PERM_DECIDE]. */
    cliLogger.info('PERM_DECIDE', `tool=${toolName} scopeKey=${scopeKey ?? '<none>'} scopeMode=${scopeMode ?? '<undef>'} risk=${risk.level} cfgPerm=${configuredPermission} category=${category} taint=${provenanceGate ? provenanceGate.sideEffect : 'no'} -> ${permission}`);
    /* K2 注: skill scope 强制执行在 Runner.invokeTool 那一层 (直接读 skillScopeBox.current,
     *   limited + 工具不在 allowedTools → return deny). 这里不再重复检查 —
     *   PermissionManager 不持有 box 引用, 走 ALS getSkillScope() 在本 context 下永远 null,
     *   等于死代码. 真要在这层 nice 拒绝 UX, 后续可 wrap orchestrator.evaluatePreExecution
     *   在 runWithSkillScopeBox 里, 但目前 invokeTool 层已足够防御. */

    // 1. DENY - 直接拒绝
    if (permission === ToolPermission.DENY) {
      const config = this.toolPermissions.get(toolName);
      /* sandbox READ_ONLY 拒绝要说清是沙箱拒的, 别甩一句 "is denied" 让模型去猜 */
      const sandboxSignal = risk.signals.find((s) => s.domain === 'sandbox');
      return {
        allowed: false,
        source: 'config',
        reason: sandboxSignal?.message || config?.reason || `Tool "${toolName}" is denied`,
        denyKind: 'denied_by_config',
      };
    }

    // 2. ALLOW - 直接允许
    if (permission === ToolPermission.ALLOW) {
      return {
        allowed: true,
        /* dangerous / auto 的放行是**档位**决定的, 不是工具配置 —— 消费端据此显示
         * "按当前档位直接执行", 别再说成"这个工具本来就允许". */
        source: scopeMode === 'dangerous' || scopeMode === 'auto' ? 'mode' : 'config',
      };
    }

    // 3. ASK - 需要确认
    // manual 模式：用户明确要逐条审, Always Allow / 细粒度缓存都不生效（只读工具在上面已 ALLOW）.
    const honorRemembered = scopeMode !== 'manual' && !provenanceGate;
    // 先检查粗粒度记忆(per-tool "永远 allow/deny")
    if (honorRemembered && !highRisk) {
      const memory = this.checkMemory(toolName, scopeKey);
      if (memory) {
        return {
          allowed: memory.decision,
          source: 'remembered',
          reason: memory.decision ? undefined : 'User previously denied this tool',
          denyKind: memory.decision ? undefined : 'denied_by_user',
        };
      }
    }

    // 只对 shell/exec 类工具启用(其他工具用粗粒度 memory 足够)。
    const approvalCacheEnabled = getKernelConfig().agentRuntime?.approvalCache?.enabled !== false;
    const fineKey = extractFineGrainedApprovalKey(toolName, args);
    const cacheable = risk.level !== 'critical';
    if (approvalCacheEnabled && honorRemembered && fineKey && cacheable) {
      const cached = getApprovalCache().get(fineKey);
      if (cached === 'approved') {
        return {
          allowed: true,
          source: 'remembered',
          reason: 'Approved earlier in this session (same command + cwd)',
        };
      }
      if (cached === 'denied') {
        return {
          allowed: false,
          source: 'remembered',
          reason: 'Denied earlier in this session (same command + cwd)',
          denyKind: 'denied_by_user',
        };
      }
    }

    /* 按产物批 (11-04 走查 F48 F115: 每步都问档做一份 3 页 PPT + 一张表要点 20 多次「允许」——
     * 每加一页、每写一块格子都单独问)。同一份产物在本会话里批过一次, 后面对它的加页 / 写入 / 导出不再问。
     * 「每步都问」也认这个: 用户审的是"要不要做这份 PPT", 不是第几页。critical 和来源闸照旧每次问。 */
    const artifactKey = !provenanceGate && risk.level !== 'critical' ? artifactApprovalKey(toolName, scopeKey) : null;
    if (artifactKey && this.artifactApprovals.get(artifactKey) === true) {
      return { allowed: true, source: 'remembered', reason: 'Approved this artifact earlier in this session' };
    }
    /* 每步都问档里点的「一直允许」= 这个会话里这个工具不再问 (11-04 走查 F52: 点了还接着问, 按钮等于摆设)。
     * 别的档位留下的永久记忆照旧不认 —— 那是用户在宽松档里下的决定, 不该穿透他刚选的「每步都问」。 */
    const sessionToolKey = scopeMode === 'manual' && scopeKey && !provenanceGate && !highRisk ? `tool:${scopeKey}:${toolName}` : null;
    if (sessionToolKey && this.artifactApprovals.get(sessionToolKey) === true) {
      return { allowed: true, source: 'remembered', reason: 'Always allowed in this session' };
    }

    const config = this.toolPermissions.get(toolName);
    const composedReason = this.composeApprovalReason(config?.reason, risk, provenanceGate);
    const allowRemember = (config?.allowRemember ?? true) && !highRisk && !provenanceGate;
    const approvalRequest: ApprovalRequest = {
      toolName,
      toolCategory: category,
      args,
      reason: composedReason,
      allowRemember,
      scopeKey,
      risk,
      provenance: provenanceGate ?? undefined,
    };

    // AI Guardian 自动复核 (跳过 manual 档 / provenance 来源闸 / 已染色会话的外发或破坏动作 / critical 风险)
    const taintedSideEffect = Boolean(
      context.taint?.isTainted() && resolveSideEffect(tool, args),
    );
    if (
      this.config.guardianReviewer &&
      scopeMode !== 'manual' &&
      !provenanceGate &&
      !taintedSideEffect &&
      risk.level !== 'critical'
    ) {
      try {
        const guardianDecision = await this.config.guardianReviewer(approvalRequest);
        cliLogger.info(
          'GUARDIAN',
          `tool=${toolName} verdict=${guardianDecision.verdict} conf=${guardianDecision.confidence.toFixed(2)} rule=${guardianDecision.rule ?? 'none'} reason=${guardianDecision.reason}`,
        );
        if (guardianDecision.verdict === 'allow') {
          return {
            allowed: true,
            source: 'guardian',
            reason: guardianDecision.reason,
          };
        }
        if (guardianDecision.verdict === 'deny') {
          return {
            allowed: false,
            source: 'guardian',
            reason: guardianDecision.reason || 'Denied by Guardian reviewer',
            denyKind: 'denied_by_guardian',
          };
        }
      } catch (err) {
        cliLogger.warn(
          'GUARDIAN',
          `Guardian reviewer failed for ${toolName}, escalating: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    // 请求用户确认（fail-close：没有 handler 时拒绝）
    if (!this.config.approvalHandler) {
      const riskSuffix = highRisk
        ? ` (risk=${risk.level.toUpperCase()}: ${risk.summary})`
        : '';
      return {
        allowed: false,
        source: 'config',
        reason: `No approval handler configured - denied by fail-close policy${riskSuffix}`,
        denyKind: 'denied_by_config',
      };
    }

    try {
      const result = await this.config.approvalHandler(approvalRequest);

      // 保存粗粒度记忆(用户勾了 "永远允许/永远拒绝")
      if (result.remember && allowRemember) {
        /* 强制 ALWAYS_ALLOW_SCOPE — 用户期望"Always Allow"是跨 session 永久生效,
         * 不只是本 session. 这里写永久桶 + schedulePersist 落盘. */
        this.saveMemory(toolName, result.approved, ALWAYS_ALLOW_SCOPE);
      }

      // 用户没勾 remember 但这一次批准了 → 同 session 同命令下次免问
      if (approvalCacheEnabled && fineKey && cacheable && !provenanceGate) {
        getApprovalCache().set(fineKey, result.approved ? 'approved' : 'denied');
      }
      if (artifactKey && result.approved) this.artifactApprovals.set(artifactKey, true);
      if (sessionToolKey && result.approved && result.remember) this.artifactApprovals.set(sessionToolKey, true);

      return {
        allowed: result.approved,
        source: 'user',
        reason: result.approved ? undefined : 'User denied approval',
        denyKind: result.approved ? undefined : 'denied_by_user',
        remember: result.remember,
      };
    } catch (error) {
      return {
        allowed: false,
        source: 'config',
        reason: `Approval handler failed: ${error instanceof Error ? error.message : String(error)}`,
        denyKind: 'error',
      };
    }
  }

  /**
   * 获取工具权限级别
   */
  private getToolPermission(tool: Tool): ToolPermission {
    // 优先级：显式配置 > 工具元数据 > 默认
    const config = this.toolPermissions.get(tool.name);
    if (config) {
      return config.permission;
    }

    if (tool.permission?.defaultPermission) {
      return tool.permission.defaultPermission;
    }

    return this.config.defaultPermission ?? ToolPermission.ASK;
  }

  private getToolCategory(tool: Tool): ToolCategory {
    if (tool.permission?.category) {
      return tool.permission.category;
    }
    if (tool.isReadOnly === true) {
      return ToolCategory.READ;
    }
    return this.inferToolCategory(tool.name);
  }

  /**
   * 自动推断工具分类
   */
  private inferToolCategory(toolName: string): ToolCategory {
    const name = toolName.toLowerCase();

    if (name.includes('read') || name.includes('grep') || name.includes('glob') ||
        name.includes('search') || name.includes('list') || name.includes('show')) {
      return ToolCategory.READ;
    }

    if (name.includes('write') || name.includes('edit') || name.includes('create') ||
        name.includes('delete') || name.includes('update')) {
      return ToolCategory.WRITE;
    }

    if (name.includes('bash') || name.includes('exec') || name.includes('run') ||
        name.includes('command')) {
      return ToolCategory.EXECUTE;
    }

    if (name.includes('fetch') || name.includes('request') || name.includes('api') ||
        name.includes('http') || name.includes('download')) {
      return ToolCategory.NETWORK;
    }

    return ToolCategory.SYSTEM;
  }

  /**
   * 检查权限记忆
   */
  private checkMemory(toolName: string, scopeKey?: string): PermissionMemory | null {
    /* Why: 旧实现只查 scopeKey-scoped 桶, 用户勾 "Always Allow" 在某 session 后, 切到
     * 别的 session (或 daemon 重启) 这条 memory 找不到 → 仍弹审批. 现在: 先查永久 scope
     * (ALWAYS_ALLOW_SCOPE), 命中即返; 否则才回退 session-scoped. saveMemory 端把
     * remember=true 的项目强制写永久 scope, 实现"勾一次, 全局生效". */
    const alwaysKey = `${ALWAYS_ALLOW_SCOPE}::${toolName}`;
    if (this.toolPermissions.get(toolName)?.allowRemember === false
        && this.permissionMemory.has(alwaysKey)) {
      cliLogger.warn('PERM',
        `忽略并清除 ${toolName} 的永久授权 — 该工具策略为 allowRemember:false`);
      this.permissionMemory.delete(alwaysKey);
      this.schedulePersist();
    }
    const alwaysMem = this.permissionMemory.get(alwaysKey);
    cliLogger.debug('PERM_CHECK_MEM', `tool=${toolName} scopeKey=${scopeKey ?? '<none>'} alwaysHit=${!!alwaysMem} mapSize=${this.permissionMemory.size}`);
    if (alwaysMem) {
      if (alwaysMem.expiresAt && Date.now() > alwaysMem.expiresAt) {
        this.permissionMemory.delete(alwaysKey);
        this.schedulePersist();
      } else {
        return alwaysMem;
      }
    }
    const memory = this.permissionMemory.get(this.getMemoryKey(toolName, scopeKey));
    if (!memory) {
      return null;
    }

    // 检查是否过期
    if (memory.expiresAt && Date.now() > memory.expiresAt) {
      this.permissionMemory.delete(this.getMemoryKey(toolName, scopeKey));
      return null;
    }

    return memory;
  }

  /**
   * 保存权限记忆
   *
   * scopeKey 决定 "存到哪个桶":
   *   - 'always' (内部强制 ALWAYS_ALLOW_SCOPE) → 跨 session 永久, 持久化到磁盘
   *   - 别的 → 仅当前 PermissionManager 实例内存有效 (daemon 重启就丢)
   *
   * 调用方:用户勾 "Always Allow" → 走 saveAlwaysAllow 路径 (强制 always scope).
   */
  private saveMemory(toolName: string, decision: boolean, scopeKey?: string): void {
    const expiresAt = this.config.memoryExpirationMs
      ? Date.now() + this.config.memoryExpirationMs
      : undefined;

    this.permissionMemory.set(this.getMemoryKey(toolName, scopeKey), {
      toolName,
      decision,
      timestamp: Date.now(),
      expiresAt,
    });
    if (scopeKey === ALWAYS_ALLOW_SCOPE) {
      /* Why: 之前 100ms schedulePersist 防抖导致 race — 同 LLM 输出里多个 edit 并发,
       * 第一次写盘还没完成第二个就 check, 如果消费方有别的 PermissionManager 实例就 miss.
       * 同步 persistNow 立即落盘, 消除 race. */
      this.persistNow();
      cliLogger.debug('PERM_SAVE', `tool=${toolName} decision=${decision} scope=ALWAYS persisted`);
    }
  }

  private normalizeMemoryScope(scopeKey?: string): string {
    const normalized = (scopeKey || 'global').trim().toLowerCase();
    return normalized || 'global';
  }

  private getMemoryKey(toolName: string, scopeKey?: string): string {
    return `${this.normalizeMemoryScope(scopeKey)}::${toolName}`;
  }

  private resolveEffectivePermission(options: {
    toolName: string;
    category: ToolCategory;
    configuredPermission: ToolPermission;
    scopeMode?: ApprovalMode;
    risk: ToolRiskAssessment;
  }): ToolPermission {
    const { category, configuredPermission, scopeMode, risk } = options;

    /* Sandbox READ_ONLY 是**范围**硬约束, 不是审批档位 —— 任何模式 (含 dangerous) 都直接拒,
     * 不弹审批也不放行。放在最前面, 因为它跟"用户愿不愿意承担风险"无关。 */
    if (risk.signals.some((s) => s.domain === 'sandbox')) {
      return ToolPermission.DENY;
    }

    if (scopeMode === 'dangerous') {
      return ToolPermission.ALLOW;
    }

    if (scopeMode === 'auto') {
      if (risk.level === 'critical') return ToolPermission.ASK;
      return configuredPermission === ToolPermission.DENY
        ? ToolPermission.DENY
        : ToolPermission.ALLOW;
    }

    if (isHighRiskLevel(risk.level)) {
      return ToolPermission.ASK;
    }

    // manual: 非只读操作全部审批（读工具直通）
    if (scopeMode === 'manual') {
      return category === ToolCategory.READ || USER_DIALOG_TOOLS.test(options.toolName)
        ? ToolPermission.ALLOW : ToolPermission.ASK;
    }

    return configuredPermission;
  }

  private composeApprovalReason(
    configReason: string | undefined,
    risk: ToolRiskAssessment,
    provenance?: ApprovalProvenanceInfo | null,
  ): string | undefined {
    const parts: string[] = [];
    if (provenance) {
      parts.push(provenance.message);
    }
    if (configReason) {
      parts.push(configReason);
    }
    if (isHighRiskLevel(risk.level)) {
      parts.push(`Risk ${risk.level.toUpperCase()}: ${risk.summary}`);
    }
    return parts.length > 0 ? parts.join(' | ') : undefined;
  }

  private resolveProvenanceGate(
    tool: Tool,
    args: Record<string, any>,
    risk: ToolRiskAssessment,
    taint: PermissionCheckContext['taint'],
    scopeMode: ApprovalMode | undefined,
  ): ApprovalProvenanceInfo | null {
    if (!taint?.isTainted()) return null;
    if (scopeMode !== 'manual') return null;
    if (getKernelConfig().agentRuntime?.injectionGuard === false) return null;
    /* sandbox 硬约束在 resolveEffectivePermission 里直接 DENY, 比问一句更严, 让它先走 */
    if (risk.signals.some((s) => s.domain === 'sandbox')) return null;
    const declared = resolveSideEffect(tool, args);
    const sideEffect: ToolSideEffect | undefined = declared
      ?? (isHighRiskLevel(risk.level) ? 'destructive' : undefined);
    if (!sideEffect) return null;
    const snap = taint.snapshot();
    /* 删的是读进外部内容之后才出现的文件 (agent 自己的中间产物) → 不是用户原有数据, 闸不管 */
    if (sideEffect === 'destructive' && declared === 'destructive' && isFileBornAfter(args, snap.firstAt)) return null;
    return {
      sideEffect,
      message: taint.describe(sideEffect, tool.name),
      refs: snap.refs,
      suspectCount: snap.suspectCount,
    };
  }

  getScopeMode(context: PermissionCheckContext = {}): ApprovalMode | undefined {
    return this.resolveScopeMode(context.scopeKey);
  }

  shouldForcePermissionCheck(context: PermissionCheckContext = {}): boolean {
    const mode = this.resolveScopeMode(context.scopeKey);
    return mode === 'auto' || mode === 'manual';
  }

  inheritScope(childScopeKey: string, parentScopeKey: string): void {
    if (!childScopeKey || !parentScopeKey || childScopeKey === parentScopeKey) return;
    this.scopeParents.set(childScopeKey, parentScopeKey);
    if (this.scopeParents.size > 500) {
      const oldest = this.scopeParents.keys().next().value;
      if (oldest !== undefined) this.scopeParents.delete(oldest);
    }
  }

  private readonly scopeParents = new Map<string, string>();

  private resolveScopeMode(scopeKey?: string): ApprovalMode | undefined {
    const resolver = this.config.scopeModeResolver;
    if (!resolver) {
      return undefined;
    }
    /* 沿父链找到最上层的会话 (子 agent 再派子 agent 也能继承), 防环最多走 8 层 */
    let key = scopeKey;
    for (let hop = 0; key && hop < 8; hop++) {
      const parent = this.scopeParents.get(key);
      if (!parent) break;
      key = parent;
    }
    return resolver(key);
  }

  /**
   * 清除权限记忆
   */
  clearMemory(toolName?: string): void {
    if (toolName) {
      for (const key of this.permissionMemory.keys()) {
        if (key.endsWith(`::${toolName}`)) {
          this.permissionMemory.delete(key);
        }
      }
    } else {
      this.permissionMemory.clear();
    }
  }

  listAlwaysAllow(): Array<{ toolName: string; timestamp: number }> {
    const out: Array<{ toolName: string; timestamp: number }> = [];
    for (const [key, mem] of this.permissionMemory.entries()) {
      if (!key.startsWith(`${ALWAYS_ALLOW_SCOPE}::`) || !mem.decision) continue;
      if (mem.expiresAt && Date.now() > mem.expiresAt) continue;
      out.push({ toolName: mem.toolName, timestamp: mem.timestamp });
    }
    return out.sort((a, b) => b.timestamp - a.timestamp);
  }

  /** 撤掉一条「总是允许」, 立刻写盘 (不等防抖 —— 用户点完 × 就关 app 也得生效) */
  revokeAlwaysAllow(toolName: string): void {
    this.permissionMemory.delete(`${ALWAYS_ALLOW_SCOPE}::${toolName}`);
    this.persistNow();
  }

  clearMemoryForScope(scopeKey?: string): void {
    const normalizedScope = this.normalizeMemoryScope(scopeKey);
    const prefix = `${normalizedScope}::`;
    for (const key of this.permissionMemory.keys()) {
      if (key.startsWith(prefix)) {
        this.permissionMemory.delete(key);
      }
    }
  }

  /**
   * 设置 Approval Handler
   */
  /**
   * 外部引擎 (本机 Codex / Claude Code 跑的会话) 要权限: 不过 Neox 自己的工具表和档位
   * (那家的权限档由它自己的配置决定), 只借同一张审批卡问用户。
   * 「这个会话一直允许」记在会话级 (scopeKey + 工具名), 不写永久记忆。没有 handler 时拒绝 (fail-close)。
   */
  async requestExternalApproval(req: {
    toolName: string;
    category?: ToolCategory;
    args?: Record<string, any>;
    reason?: string;
    scopeKey?: string;
  }): Promise<{ approved: boolean; remember?: boolean }> {
    const key = `ext:${req.scopeKey ?? ''}:${req.toolName}`;
    if (this.artifactApprovals.get(key) === true) return { approved: true, remember: true };
    if (!this.config.approvalHandler) return { approved: false };
    try {
      const r = await this.config.approvalHandler({
        toolName: req.toolName,
        toolCategory: req.category ?? ToolCategory.EXECUTE,
        args: req.args ?? {},
        reason: req.reason,
        allowRemember: true,
        scopeKey: req.scopeKey,
      });
      if (r.approved && r.remember) this.artifactApprovals.set(key, true);
      return { approved: r.approved, remember: r.remember };
    } catch {
      return { approved: false };
    }
  }

  setApprovalHandler(handler?: ApprovalHandler): void {
    this.config.approvalHandler = handler;
  }


  /**
   * 获取权限统计信息
   */
  getStats(): {
    totalConfigured: number;
    allowCount: number;
    askCount: number;
    denyCount: number;
    memorizedDecisions: number;
    memorizedApproved: number;
    memorizedDenied: number;
  } {
    let allowCount = 0;
    let askCount = 0;
    let denyCount = 0;

    for (const config of this.toolPermissions.values()) {
      switch (config.permission) {
        case ToolPermission.ALLOW: allowCount++; break;
        case ToolPermission.ASK: askCount++; break;
        case ToolPermission.DENY: denyCount++; break;
      }
    }

    let memorizedApproved = 0;
    let memorizedDenied = 0;
    for (const memory of this.permissionMemory.values()) {
      if (memory.decision === true) memorizedApproved++;
      else if (memory.decision === false) memorizedDenied++;
    }

    return {
      totalConfigured: this.toolPermissions.size,
      allowCount,
      askCount,
      denyCount,
      memorizedDecisions: this.permissionMemory.size,
      memorizedApproved,
      memorizedDenied,
    };
  }
}
