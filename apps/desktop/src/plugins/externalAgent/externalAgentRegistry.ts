
import type { Tool } from '@mevrel/kernel/types/index.js';
import {
  ToolCategory,
  ToolPermission,
} from '@mevrel/kernel/types/permissions.js';
import {
  EXTERNAL_AGENT_DEFAULT_TIMEOUT_MS,
  type PluginExternalAgentDefinition,
} from '@mevrel/platform/shared/plugin-external-agent.js';
import { localized } from '@mevrel/platform/shared/plugin-connector.js';
import { delegateToExternalAgent, detectExternalAgent, stopAllExternalAgentRuns } from './runner.js';
import { reapOrphanRuns } from './liveRunRegistry.js';

let reapedOnce = false;

/**
 * 外部成员说的话 → 成员时间线的 token。
 *   整段的 (Codex agent_message): 去尾空白 + 空一行, 一段是一段。
 *   流式片段 (agy text_delta / ACP chunk, textDelta): 原样拼; 片段之后来了工具步骤或整段话, 先补一个空行收尾。
 *   最终复述 (replacesText): 不重复给。
 */
export function memberTextToken(ev: { text?: string; textDelta?: boolean; replacesText?: boolean; step?: unknown }, s: { inDelta: boolean }): { before?: string; token?: string } {
  const out: { before?: string; token?: string } = {};
  const closesDelta = s.inDelta && (!!ev.step || (!!ev.text && !ev.textDelta && !ev.replacesText));
  if (closesDelta) { out.before = '\n\n'; s.inDelta = false; }
  if (ev.text && !ev.replacesText) {
    if (ev.textDelta) { out.token = ev.text; s.inDelta = true; }
    else out.token = `${ev.text.trimEnd()}\n\n`;
  }
  return out;
}
import { recordAgentUsage } from '../../agentHub/usageLog.js';
import { hubRunMeta } from '../../agentHub/status.js';
import { startRunLedger } from '../../director/runLedger.js';
import { noteAccountUse, noteRunStart, subscriptionNetworkGate } from '../../director/networkGate.js';
import { readLedger } from '../../director/ledger.js';
import { unusualRun } from '../../director/usageSummary.js';
import { resumeSupported } from '../../director/resume.js';
import { projectAccountFor } from '../../director/lineupTool.js';
import { vendorOfAgentId } from '../../director/vendors.js';
import { withAccount } from '../../agentHub/accountNet.js';
import { hubAgentSettings } from '../../agentHub/settings.js';
import { expectedCountryGate, noteDispatchEgress } from '../../agentHub/egressWatch.js';
import { acquireSlot } from '../../agentHub/runSlots.js';
import { readDirectorSettings } from '../../director/settings.js';

/** 调度页「同时最多 N 家」的总位 key; Director 关着 / 不限 = 不管 (undefined) */
const DIRECTOR_SLOT = 'director:all';
const directorCap = (): number | undefined => {
  const s = readDirectorSettings();
  return s.enabled && s.maxParallel > 0 ? s.maxParallel : undefined;
};
import { takeDispatchToken, dispatchLimits } from '../../agentHub/dispatchRate.js';

/** G-05 用户在 Agent Hub → 调用 设的超时 (分钟) 盖过插件清单里的默认 */
function withHubTimeout<T extends { timeoutMs?: number }>(def: T, minutes: number | undefined): T {
  return minutes ? { ...def, timeoutMs: minutes * 60_000 } : def;
}
import { cliLogger } from '@mevrel/kernel/platform/cliLogger.js';
import {
  registerExternalExecutor,
  unregisterExternalExecutor,
  getExternalLauncher,
  externalLaunchedReply,
  setExternalRunsStopper,
  type ExternalExecutor,
} from '@mevrel/core';

export type RegisteredExternalAgent = {
  pluginName: string;
  agent: PluginExternalAgentDefinition;
  tool: Tool;
};

/**
 * 宿主注入的运行时钩子。
 *
 *   registry 本身不 import core —— 桌面端和 CLI 拿到的 workspaceRoot /
 *   流式通道 / worktree 实现不一定是同一个, 让调用方给。
 */
const FOREGROUND_WAIT_MS = 90_000;

export type ExternalAgentHostHooks = {
  getWorkspaceRoot: () => string;
  /**
   * 调用时所在的对话 —— 必须在工具被调的那一刻取 (之后在子进程回调里 ALS 未必还在)。
   * 转后台的结果要投回这个对话, 主 agent 才会被唤醒去汇报。
   */
  getSessionId?: () => string | undefined;
  /** 后台完成时把结果送到用户面前 (通知 + timeline) 和主 agent 的收件箱 */
  onBackgroundFinished?: (info: {
    agentId: string;
    displayName: string;
    toolCallId?: string;
    sessionId?: string;
    prompt: string;
    ok: boolean;
    elapsedMs: number;
    toolUseCount: number;
    summary: string;
  }) => void;
  onProgress?: (payload: {
    toolId: string;
    command: string;
    output: string;
    outputDelta?: string;
    elapsed: number;
    isComplete?: boolean;
    exitCode?: number;
  }) => void;
  /** 进程管理器 —— 让外部 agent 跟别的后台进程一样出现在服务面板 */
  processTracker?: {
    register: (info: { pid: number; command: string; cwd: string; workspaceRoot: string; processRef?: unknown }) => void;
    appendOutput: (pid: number, text: string) => void;
    markCompleted: (pid: number, exitCode: number | null) => void;
  };
  worktree?: {
    create: (workDir: string, agentId: string) => { path: string; branch: string } | null;
    cleanup: (info: any, workDir: string) => {
      hasChanges: boolean;
      changedFiles: string[];
      branch?: string;
      worktreePath?: string;
    };
  };
};

class ExternalAgentRegistry {
  private readonly byPlugin = new Map<string, RegisteredExternalAgent[]>();
  private readonly toolOwner = new Map<string, string>();
  private hooks: ExternalAgentHostHooks | null = null;

  /** 宿主启动时装一次。没装的话工具照样注册, 但调用时会说清缺什么。 */
  setHostHooks(hooks: ExternalAgentHostHooks | null): void {
    this.hooks = hooks;
  }

  private liveDef: ((def: PluginExternalAgentDefinition, ctx?: { sessionId?: string; cwd: string }) => PluginExternalAgentDefinition | null | { refused: string }) | null = null;
  setDefinitionResolver(fn: ((def: PluginExternalAgentDefinition, ctx?: { sessionId?: string; cwd: string }) => PluginExternalAgentDefinition | null | { refused: string }) | null): void {
    this.liveDef = fn;
  }
  private live(def: PluginExternalAgentDefinition): PluginExternalAgentDefinition | null;
  private live(def: PluginExternalAgentDefinition, ctx: { sessionId?: string; cwd: string }): PluginExternalAgentDefinition | null | { refused: string };
  private live(def: PluginExternalAgentDefinition, ctx?: { sessionId?: string; cwd: string }): PluginExternalAgentDefinition | null | { refused: string } {
    try {
      const r = this.liveDef ? this.liveDef(def, ctx) : def;
      return !ctx && r && 'refused' in r ? def : r;
    } catch { return ctx ? { refused: `${localized(def.displayName)} 的派活设置读不出来，这次没派。` } : def; }
  }

  register(pluginName: string, agents: PluginExternalAgentDefinition[]): Tool[] {
    this.unregister(pluginName);

    const registered: RegisteredExternalAgent[] = [];
    for (const agent of agents) {
      const toolName = `${agent.id}_delegate`;
      const owner = this.toolOwner.get(toolName);
      if (owner && owner !== pluginName) {
        throw new Error(`external agent tool name collision: ${toolName} (already provided by ${owner})`);
      }
      const tool = this.buildTool(pluginName, agent, toolName);
      registered.push({ pluginName, agent, tool });
      this.toolOwner.set(toolName, pluginName);
    }

    this.byPlugin.set(pluginName, registered);
    for (const r of registered) registerExternalExecutor(this.toExecutor(pluginName, r.agent));
    /* 宿主清场 / 退出时能停掉还在跑的成员 (它们不在服务面板里) */
    setExternalRunsStopper(stopAllExternalAgentRuns);
    if (!reapedOnce) {
      reapedOnce = true;
      try {
        const n = reapOrphanRuns();
        if (n > 0) console.info(`[externalAgent] stopped ${n} orphaned external agent run(s) from a previous session`);
      } catch { /* 扫不了就算了, 不挡启动 */ }
    }
    /* 探测提前在后台做掉: 第一次派活就不用再等 `--version` (dsh 还要找够新的 node, 要跑好几次)。
     * 延后几秒, 不跟启动抢 CPU; 结果进 runner 的 5 分钟缓存。 */
    const prewarm = setTimeout(() => {
      for (const r of registered) {
        void detectExternalAgent(r.agent).then((d) => { this.installed.set(r.agent.id, d.ok); }).catch(() => {});
      }
    }, 3000);
    prewarm.unref?.();
    return registered.map(r => r.tool);
  }

  /** 探测结果 (agent id → 装没装): 团队派发时同步要用, 不能每次都 await 一次 `--version` */
  private readonly installed = new Map<string, boolean>();
  private readonly lastRedetect = new Map<string, number>();

  /** 判成没装时后台再探一次 (最多 20 秒一次): 用户启动后才装 / 才登录, 或启动时探测超时, 不用重启就能派 */
  private redetect(agent: PluginExternalAgentDefinition): void {
    const now = Date.now();
    if (now - (this.lastRedetect.get(agent.id) ?? 0) < 20_000) return;
    this.lastRedetect.set(agent.id, now);
    void detectExternalAgent(agent).then((d) => { this.installed.set(agent.id, d.ok); }).catch(() => {});
  }

  /** Hub 刷新拿到的新探测结果同步过来 (两边说法一致) */
  noteInstalled(agentId: string, ok: boolean): void {
    this.installed.set(agentId, ok);
  }

  /**
   * 插件里的一个外部 agent → 核心的执行者: 名字 / 别名 / 装没装 / 跑一次 (把解析出的结构化事件翻成成员事件)。
   * 隔离仍由清单说了算 (worktree 的话改动留在副本分支, 交付时说清楚在哪)。
   */
  private toExecutor(pluginName: string, agent: PluginExternalAgentDefinition): ExternalExecutor {
    const name = localized(agent.displayName);
    return {
      id: agent.id,
      name,
      aliases: [agent.command, agent.displayName.en, agent.displayName.zh ?? '', agent.id.replace(/_/g, ' ')].filter(Boolean),
      available: () => {
        const ok = this.installed.get(agent.id) === true;
        if (!ok) this.redetect(agent);
        return ok && this.live(agent) !== null;
      },
      installHint: localized(agent.detect.installHint),
      canResume: resumeSupported(agent.id),
      run: async ({ prompt, cwd, signal, onEvent, resume }) => {
        if (!this.hooks) return { ok: false, text: '', error: '外部 Agent 运行时未初始化' };
        const hubLive = this.live(agent, { cwd, sessionId: this.hooks.getSessionId?.() });
        if (!hubLive) return { ok: false, text: '', error: `${name} 已在 Agent Hub 里关掉，打开后才能派活` };
        if ('refused' in hubLive) return { ok: false, text: '', error: hubLive.refused };
        /* 这个仓库钉了这家的另一个账号 (V-05): 换成那个账号的配置目录 (CODEX_HOME / CLAUDE_CONFIG_DIR), 账本也按它记 */
        const vendor = vendorOfAgentId(agent.id);
        const pinned = vendor ? projectAccountFor(cwd, vendor) : null;
        const hs = hubAgentSettings(agent.id);
        /* 12-16 账号单独设的出口也叠上 (没钉账号时看 CLI 默认目录那个号) */
        const live = withHubTimeout(withAccount(agent.id, hubLive, pinned), hs.timeoutMin);
        /* G-04 每小时 / 每天派活次数上限 (按账号): 到数直接挡下, 说清楚几点能再派 */
        const rateMsg = takeDispatchToken(pinned?.id ?? agent.id, name, dispatchLimits(hs, hubRunMeta(agent.id).kind));
        if (rateMsg) return { ok: false, text: '', error: rateMsg };
        const used = { input: 0, output: 0, cacheRead: 0 };
        const meta = hubRunMeta(agent.id);
        /* 调用上限 (Agent Hub → 调用): 到数了排队等空位 (G-01), 按账号分别算 (G-02); 对话里停掉 = 退出排队 */
        const slotKey = pinned?.id ?? agent.id;
        let waited = false;
        /* 9.7 调度页「同时最多 N 家」: Director 开着时本机各家加起来最多 N 个在跑, 多的排队。
         * 先占这个总位、再占按账号的位 —— 顺序固定, 不会两边互等 */
        const releaseAll = await acquireSlot(DIRECTOR_SLOT, directorCap, {
          signal,
          onQueued: ({ running, cap }) => {
            waited = true;
            onEvent({ type: 'waiting_slot', note: `director ${running}/${cap} running` });
            onEvent({ type: 'token', content: `排队中 (Director 同时最多 ${cap} 家, 现在 ${running} 个在跑), 有空位就开始。上限在 Agent Hub → 调度 里改。\n\n` });
          },
        });
        if (!releaseAll) return { ok: false, text: '', error: `${name} 还在排队就被停掉了` };
        const releaseOwn = await acquireSlot(slotKey, () => hubAgentSettings(agent.id).maxSessions, {
          signal,
          onQueued: ({ running, cap, ahead }) => {
            waited = true;
            const who = `${name}${pinned && !pinned.isDefault ? ` · ${pinned.label ?? pinned.configDir.replace(/^.*[\\/]/, '')}` : ''}`;
            /* 看板: 统筹看到的是「排队」不是「没动静」(不会当卡住重派); 时间线: 成员输出里一句人话 */
            onEvent({ type: 'waiting_slot', note: `${who} ${running}/${cap} running${ahead ? `, ${ahead} ahead` : ''}` });
            onEvent({ type: 'token', content: `排队中 (${who} ${running}/${cap} 在跑${ahead ? `, 前面还有 ${ahead} 个` : ''}), 有空位就开始。上限在 Agent Hub → ${name} → 调用 里改。\n\n` });
          },
        });
        if (waited) onEvent({ type: 'waiting_slot', note: null });
        if (!releaseOwn) { releaseAll(); return { ok: false, text: '', error: `${name} 还在排队就被停掉了` }; }
        const release = () => { releaseOwn(); releaseAll(); };
        /* Director 账本: 完整的一次一条 (推理 token / 首字时间 / 生成速度 / 额度), 只存本机 —— 拿到空位才开始记, 排队时间不算 */
        const ledger = startRunLedger({ agentId: agent.id, streamFormat: live.streamFormat, hostEnv: live.hostEnv, meta, sessionId: this.hooks?.getSessionId?.(), task: prompt.replace(/^You are one member of a team[^\n]*\n\n/, '') });
        const textState = { inDelta: false };
        const burst = meta.kind === 'subscription' ? noteRunStart(agent.id) : null;
        if (burst) onEvent({ type: 'token', content: `${burst}\n\n` });
        /* E-07 同一家短时间换着账号派 → 提醒一次 */
        const rotation = meta.kind === 'subscription' && vendor ? noteAccountUse(vendor, pinned?.id ?? 'default') : null;
        if (rotation) onEvent({ type: 'token', content: `${rotation}\n\n` });
        const r = await delegateToExternalAgent({
          agent: live, pluginName, prompt, workspaceRoot: cwd, signal,
          onRawLine: ledger.onRawLine,
          ...(resume ? { resume } : {}),
          /* F-07 期望出口国家 (更严, 不符直接挡) 在前; 再过常用网络闸 (不符挂住等用户) */
          networkGate: async () => (await expectedCountryGate(agent.id, name)) ?? subscriptionNetworkGate(agent.id, meta.kind, 'dispatch', {}, { sessionId: this.hooks?.getSessionId?.(), task: prompt, cwd, signal }),
          worktree: this.hooks.worktree,
          /* 停在交互提示上 (等登录 / 等 y/n): 主线挂一条「它在等你回应」, 用户去看看或停掉 (V-18) */
          onAwaitingInput: (p) => onEvent({ type: 'awaiting_input', prompt: p }),
          onEvent: (ev) => {
            /* 流式片段之后来了工具步骤: 先把这段话收尾 (空一行), 再记工具 */
            const brk = memberTextToken(ev, textState);
            if (brk.before) onEvent({ type: 'token', content: brk.before });
            if (ev.step?.phase === 'start') onEvent({ type: 'tool_call_start', name: ev.step.name, args: ev.step.args, targetPath: ev.step.targetPath, toolId: ev.step.id });
            else if (ev.step?.phase === 'end') onEvent({ type: 'tool_call_end', name: ev.step.name, args: ev.step.args, targetPath: ev.step.targetPath, toolId: ev.step.id, success: ev.step.success !== false, output: ev.step.output });
            if (ev.usage) {
              used.input += ev.usage.input || 0; used.output += ev.usage.output || 0; used.cacheRead += ev.usage.cacheRead || 0;
              onEvent({ type: 'token_usage', promptTokens: ev.usage.input, completionTokens: ev.usage.output, cacheReadTokens: ev.usage.cacheRead });
            }
            /* 说的话: result 那条是复述最后一句, 不重复给; 片段原样拼, 整段补空行 */
            if (brk.token) onEvent({ type: 'token', content: brk.token });
          },
        }).finally(release);
        if (!r.detached) {
          recordAgentUsage(agent.id, used, r.ok, meta);
          if (r.ok && (meta.kind === 'subscription' || agent.id === 'antigravity')) void noteDispatchEgress(agent.id).catch(() => undefined);
          const rec = ledger.finish({ ok: r.ok, error: r.error, formatChanged: r.formatChanged, cliVersion: r.cliVersion });
          if (rec?.accountId) {
            try {
              const hist = readLedger({ since: rec.at - 14 * 86_400_000, accountId: rec.accountId });
              const warn = unusualRun(rec, hist);
              if (warn) onEvent({ type: 'token', content: `${warn}\n\n` });
            } catch { /* 账本读不了不影响交付 */ }
          }
        }
        const wt = r.worktree;
        return {
          ok: r.ok,
          text: r.text,
          lastWords: r.lastWords,
          error: r.ok ? undefined : (r.error ?? (r.timedOut ? '超时' : '失败')),
          aborted: r.aborted,
          /* 下次续上: 它的会话 id + 这一轮的副本 (E-02) */
          ...(r.resumeId || wt?.path ? { resume: { ...(r.resumeId ? { id: r.resumeId } : {}), ...(wt?.path && wt.branch ? { worktree: { path: wt.path, branch: wt.branch } } : {}) } } : {}),
          note: wt?.branch
            ? wt.commitError
              /* 自动提交没成 (钩子 / 超时): 分支上没有它的改动, 只在副本目录里 —— 照常让人 merge 会合进一个空分支 */
              ? `${name} 改的文件留在隔离副本目录 ${wt.path}${wt.changedFiles.length ? ` (${wt.changedFiles.join(', ')})` : ''}, 但自动提交失败 (${wt.commitError}), 分支 ${wt.branch} 上还没有这些改动。先在那个目录里提交再合并。`
              : `${name} 在隔离副本里改的: 分支 ${wt.branch}${wt.path ? ` (${wt.path})` : ''}${wt.changedFiles.length ? `, 改了 ${wt.changedFiles.join(', ')}` : ''}。复核后合进来: git${wt.repo ? ` -C ${wt.repo}` : ''} merge ${wt.branch}`
            : undefined,
        };
      },
    };
  }

  unregister(pluginName: string): number {
    const entries = this.byPlugin.get(pluginName);
    if (!entries) return 0;
    for (const e of entries) {
      this.toolOwner.delete(e.tool.name);
      unregisterExternalExecutor(e.agent.id);
    }
    this.byPlugin.delete(pluginName);
    return entries.length;
  }

  list(): RegisteredExternalAgent[] {
    return [...this.byPlugin.values()].flat();
  }

  get(agentId: string): RegisteredExternalAgent | undefined {
    return this.list().find(e => e.agent.id === agentId);
  }

  /** 设置页要显示「装没装」 */
  async status(): Promise<Array<{
    pluginName: string;
    id: string;
    displayName: string;
    command: string;
    installed: boolean;
    version?: string;
    installHint: string;
    isolation: string;
    examplePrompts: string[];
  }>> {
    const out = [];
    for (const { pluginName, agent } of this.list()) {
      const detected = await detectExternalAgent(agent);
      out.push({
        pluginName,
        id: agent.id,
        displayName: localized(agent.displayName),
        command: agent.command,
        installed: detected.ok,
        version: detected.version,
        /* 装了但跑不起来 (如 node 太旧) 时给具体原因, 不是泛泛的安装提示 */
        installHint: detected.reason ?? localized(agent.detect.installHint),
        isolation: agent.isolation ?? 'worktree',
        examplePrompts: agent.examplePrompts ?? [],
      });
    }
    return out;
  }

  // ==========================================================================
  // Internal
  // ==========================================================================

  private buildTool(
    pluginName: string,
    agent: PluginExternalAgentDefinition,
    toolName: string,
  ): Tool {
    const isolation = agent.isolation ?? 'worktree';
    const timeoutMs = agent.timeoutMs ?? EXTERNAL_AGENT_DEFAULT_TIMEOUT_MS;
    const name = localized(agent.displayName);

    const description =
      `${localized(agent.description)} ` +
      `把一份完整的任务书交给独立运行的 ${name}。` +
      (isolation === 'worktree'
        ? '它在独立的 git worktree 副本里跑，用户当前的工作区一个字都不会改；它的改动留在副本分支，由你复核后再决定要不要合。只读的审查 / 分析也适合交给它（任务书里写明只读）。'
        : '⚠️ 直接在当前工作区执行、会真的改文件，会与你自己的编辑冲突。') +
      `用户点名要 ${name} 做的事就交给它，不要换成别的 agent。` +
      ` 上限 ${Math.round(timeoutMs / 60000)} 分钟。`;

    return {
      name: toolName,
      description,
      parameters: {
        type: 'object',
        properties: {
          prompt: {
            type: 'string',
            description:
              '交给它的任务书。要自包含：目标、涉及的文件、验收标准。' +
              '对面看不到本次会话的上下文，只有这段文字和工作区里的代码。',
          },
          model: {
            type: 'string',
            description: `可选，指定 ${name} 使用的模型。不传则用它自己的默认值。`,
          },
          run_in_background: {
            type: 'boolean',
            description:
              '设为 true 立即返回、不阻塞你 —— 适合独立任务。它跑完会通知你，'
              + '你可以先干别的。不传则先前台等一会儿，超时自动转后台。',
          },
        },
        required: ['prompt'],
        additionalProperties: false,
      },
      isReadOnly: false,
      group: 'agent',
      /* worktree 隔离下各改各的目录, 可以并行 (codex 写 / claude review 同时跑);
       * 不隔离时它们会抢同一批文件, 必须串行 */
      parallelSafety: isolation === 'worktree' ? 'safe' : 'unsafe',
      resultType: 'summarized',
      timeoutMs,
      permission: {
        category: ToolCategory.EXECUTE,
        /* 在用户机器上跑另一个 agent —— 永远要问 */
        defaultPermission: ToolPermission.ASK,
        permissionReason: `在本机运行 ${agent.command} 并让它读写${isolation === 'worktree' ? '隔离副本中的' : '工作区的'}文件`,
        allowInAskMode: false,
      },
      function: async (
        args: { prompt?: string; model?: string; run_in_background?: boolean },
        context,
      ) => {
        const prompt = (args?.prompt ?? '').trim();
        if (!prompt) return `${toolName} 需要 prompt：交给 ${name} 的任务书不能为空。`;

        if (!this.hooks) {
          return `外部 Agent 运行时未初始化（宿主未注入 workspace/worktree 钩子），无法委派给 ${name}。`;
        }
        if (!this.byPlugin.has(pluginName)) {
          return `插件「${pluginName}」已被卸载或禁用，${name} 委派不可用。`;
        }
        const hubLive = this.live(agent, { cwd: this.hooks.getWorkspaceRoot(), sessionId: this.hooks.getSessionId?.() });
        if (!hubLive) return `${name} 已在 Agent Hub 里关掉，用户打开后才能派给它。`;
        if ('refused' in hubLive) return hubLive.refused;
        /* 仓库钉了别的账号 (V-05) —— 跟成员路径同一个规则 */
        const pinnedVendor = vendorOfAgentId(agent.id);
        const pinned = pinnedVendor ? projectAccountFor(this.hooks.getWorkspaceRoot(), pinnedVendor) : null;
        const hs = hubAgentSettings(agent.id);
        const live = withHubTimeout(withAccount(agent.id, hubLive, pinned), hs.timeoutMin);

        /* 前台先等一会儿: 短任务 (跑个测试 / 改一个文件) 内联返回最舒服, 让用户为了
         * 20 秒的活多绕一次「去后台看看」是坏体验; 长任务再转后台, 别冻住主对话。
         * 显式 run_in_background=true 则一秒都不等。 */
        const sessionId = this.hooks.getSessionId?.();
        const launch = getExternalLauncher(sessionId);
        if (launch && this.installed.get(agent.id) !== false) {
          try {
            const id = launch(agent.id, { prompt, description: prompt.split('\n')[0].slice(0, 60) });
            return externalLaunchedReply(id, { name });
          } catch (err: any) {
            cliLogger.warn('EXT_AGENT', `team launch failed, falling back to direct delegate: ${err?.message ?? err}`);
          }
        }
        const autoBackgroundMs = args?.run_in_background ? 1 : FOREGROUND_WAIT_MS;
        /* G-04 次数上限 (团队成员那条路在 run() 里算; 这里是老宿主直接委派) */
        const rateMsg = takeDispatchToken(pinned?.id ?? agent.id, name, dispatchLimits(hs, hubRunMeta(agent.id).kind));
        if (rateMsg) return rateMsg;
        const runMeta = hubRunMeta(agent.id);
        const ledger = startRunLedger({ agentId: agent.id, streamFormat: live.streamFormat, hostEnv: live.hostEnv, meta: runMeta, sessionId, task: prompt });
        if (runMeta.kind === 'subscription') noteRunStart(agent.id);
        const settle = (r: { ok: boolean; error?: string; formatChanged?: boolean; cliVersion?: string }) =>
          ledger.finish({ ok: r.ok, error: r.error, formatChanged: r.formatChanged, cliVersion: r.cliVersion });

        const result = await delegateToExternalAgent({
          onRawLine: ledger.onRawLine,
          networkGate: async () => (await expectedCountryGate(agent.id, name)) ?? subscriptionNetworkGate(agent.id, runMeta.kind, 'dispatch', {}, { sessionId, task: prompt, cwd: this.hooks?.getWorkspaceRoot(), signal: context?.signal }),
          agent: live,
          pluginName,
          prompt,
          model: args?.model,
          workspaceRoot: this.hooks.getWorkspaceRoot(),
          toolCallId: context?.toolCallId,
          signal: context?.signal,
          onProgress: this.hooks.onProgress,
          processTracker: this.hooks.processTracker,
          worktree: this.hooks.worktree,
          autoBackgroundMs,
          onFinished: (final) => {
            settle(final);
            /* 转后台之后才会走到这里 —— 结果必须主动送到用户面前, 否则一个跑了
             * 二十分钟的任务就这么无声无息地结束了。 */
            this.hooks?.onBackgroundFinished?.({
              agentId: agent.id,
              displayName: name,
              toolCallId: context?.toolCallId,
              sessionId,
              prompt,
              ok: final.ok,
              elapsedMs: final.elapsedMs,
              toolUseCount: Object.values(final.toolCounts).reduce((a, b) => a + b, 0),
              summary: formatResult(name, final),
            });
          },
        });

        if (!result.detached) settle(result);
        if (result.detached) {
          return [
            args?.run_in_background
              ? `${name} 已在后台开始跑。`
              : `${name} 已转入后台继续跑（前台等了 ${Math.round(FOREGROUND_WAIT_MS / 1000)} 秒还没完）。`,
            '它一结束 (成功或失败) 结果会自动送回这个对话、唤醒你汇报 —— 不需要 schedule_wakeup 轮询, 先结束本轮或做别的事即可。',
            '⚠️ 不要重复派同一个任务 —— 它还在跑。',
          ].join('\n');
        }

        return formatResult(name, result);
      },
    };
  }
}

function formatResult(
  name: string,
  r: Awaited<ReturnType<typeof delegateToExternalAgent>>,
): string {
  const mins = (r.elapsedMs / 60000).toFixed(1);
  const lines: string[] = [];

  lines.push(r.ok ? `${name} 完成（${mins} 分钟）` : `${name} 未完成（${mins} 分钟）`);
  if (r.error) lines.push(`原因：${r.error}`);

  const tools = Object.entries(r.toolCounts);
  if (tools.length > 0) {
    lines.push(`它执行了：${tools.map(([k, v]) => `${k}×${v}`).join('、')}`);
  }

  if (r.worktree) {
    /* 改动落在分支上而不是当前工作区 —— 必须说清楚, 否则主 agent 会去当前
     * 目录找这些文件然后发现没变, 进而重做一遍 */
    lines.push('');
    lines.push(`改动在独立分支 \`${r.worktree.branch}\`（目录 ${r.worktree.path}），**不在当前工作区**。`);
    lines.push(`涉及 ${r.worktree.changedFiles.length} 个文件：${r.worktree.changedFiles.slice(0, 20).join(', ')}`);
    lines.push(`复核后可以 \`git${r.worktree.repo ? ` -C ${r.worktree.repo}` : ''} merge ${r.worktree.branch}\` 或 cherry-pick 合进来。`);
  } else if (r.ok) {
    lines.push('（没有产生文件改动）');
  }

  if (r.text.trim()) {
    lines.push('');
    lines.push(`--- ${name} 的输出 ---`);
    lines.push(r.text.trim());
  }

  return lines.join('\n');
}

/** 全局单例 */
export const externalAgentRegistry = new ExternalAgentRegistry();
