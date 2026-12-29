import { agentSpec, detectAgent } from './catalog.js';
import { AcpEngine } from './engines/acp/acpEngine.js';
import { ClaudeEngine } from './engines/claude/claudeEngine.js';
import { CodexEngine } from './engines/codex/codexEngine.js';
import { PiAgentHarness } from '@mevrel/harness';
import type { AgentId, BindingStore, Engine } from './types.js';

export interface OrchResolverOptions {
  bindings: BindingStore;
  /** Codex 额外 -c (选服务商等) */
  codexConfigOverrides?: () => string[];
  /** 外部 Agent 权限档 (Orch 设置页); 不给 = 工作区里可写 */
  permission?: () => 'readonly' | 'ask' | 'auto' | 'full';
  /** 按家给档 (Claude Code 单独一档); 给了就优先用它 */
  permissionFor?: (agent: AgentId) => 'readonly' | 'ask' | 'auto' | 'full';
  /** 12-16 多账号 (宿主实现, 见 OrchAccountHooks) */
  accounts?: OrchAccountHooks;
}

/**
 * 12-16 多账号: 宿主 (桌面端 Agent Hub) 管账号, 这里只问两件事。
 *   pick: 新会话用哪个账号的配置目录 (宿主的默认账号); undefined = CLI 自己的默认目录。
 *   env:  起这个账号的进程要带的环境 (CODEX_HOME / CLAUDE_CONFIG_DIR + 出口代理; '' = 删掉继承的)。configDir 空 = 默认目录。
 */
export interface OrchAccountHooks {
  pick: (agent: AgentId) => string | undefined;
  env: (agent: AgentId, configDir: string | undefined) => Record<string, string>;
}

/** 多账号只管这两家 (各自有配置目录变量) */
export const ACCOUNT_AGENTS: ReadonlySet<AgentId> = new Set<AgentId>(['codex', 'claude_code']);

/** 新建 / 换了 Agent 的绑定: 钉上宿主此刻的默认账号 */
export function pickConfigDir(hooks: OrchAccountHooks | undefined, agent: AgentId): string | undefined {
  if (!hooks || !ACCOUNT_AGENTS.has(agent)) return undefined;
  try { return hooks.pick(agent) || undefined; } catch { return undefined; }
}

export function accountEnvOf(hooks: OrchAccountHooks | undefined, agent: AgentId, configDir: string | undefined): Record<string, string> | undefined {
  if (!hooks || !ACCOUNT_AGENTS.has(agent)) return undefined;
  try { return hooks.env(agent, configDir); } catch { return undefined; }
}

export function createOrchResolver(opts: OrchResolverOptions) {
  const engines = new Map<string, Engine>();
  const bornAt = new Map<string, number>();
  /* 起引擎时的 Codex 覆盖 (服务商): 设置页改了就换一个新进程 */
  const overridesAt = new Map<string, string>();

  const make = (sessionId: string, agent: AgentId, env: Record<string, string> | undefined): Engine | null => {
    const spec = agentSpec(agent);
    if (!spec) return null;
    switch (spec.transport) {
      case 'neox':
        return null; /* Mevrel 自己跑 */
      case 'codex-app-server':
        return new CodexEngine({ sessionId, bindings: opts.bindings, configOverrides: opts.codexConfigOverrides?.(), ...(env ? { env } : {}) });
      case 'claude-sdk':
        return new ClaudeEngine({ sessionId, bindings: opts.bindings, bin: detectAgent('claude_code').path ?? undefined, ...(env ? { env } : {}) });
      case 'pi-rpc': {
        const pi = new PiAgentHarness({ binary: detectAgent('pi').path ?? spec.bin, transport: 'rpc', ...(env ? { env } : {}) });
        return {
          id: 'pi',
          async runTurn(turn) {
            const b = opts.bindings.get(sessionId);
            const r = await pi.runTurn({
              sessionId,
              prompt: turn.prompt,
              cwd: turn.cwd,
              modelName: b?.model,
              effortLevel: b?.effort,
              metadata: turn.metadata,
              signal: turn.signal,
              emit: (ev) => turn.emit(ev as any),
              requestApproval: turn.requestApproval,
            });
            if (r.externalSessionId) opts.bindings.patch(sessionId, { agentSessionId: r.externalSessionId, cwd: turn.cwd });
            return { text: r.text, failed: r.failed, interrupted: r.interrupted, errorMessage: r.errorMessage, totalTokens: r.totalTokens, toolCalls: r.toolCalls };
          },
          dispose: () => pi.dispose(),
        };
      }
      case 'acp':
        return new AcpEngine({ id: agent, sessionId, bindings: opts.bindings, command: spec.bin, args: spec.acpArgs ?? [] });
    }
  };

  const resolve = (sessionId: string, request: unknown): Engine | null => {
    const meta = (request as { metadata?: Record<string, unknown> } | null)?.metadata ?? {};
    const asked = typeof meta.orchAgent === 'string' ? (meta.orchAgent as AgentId) : undefined;
    let b = opts.bindings.get(sessionId);
    if (!b && asked && agentSpec(asked)) {
      const now = Date.now();
      const configDir = pickConfigDir(opts.accounts, asked);
      b = { sessionId, agent: asked, createdAt: now, updatedAt: now, cwd: (request as { workspacePath?: string })?.workspacePath, ...(configDir ? { configDir } : {}) };
      opts.bindings.set(b);
    }
    if (!b) return null;
    const cached = engines.get(sessionId);
    const born = bornAt.get(sessionId) ?? 0;
    /* 账号环境 (配置目录 + 出口) 也进键: 用户改了这个号的代理, 下一轮换新进程 */
    const env = accountEnvOf(opts.accounts, b.agent, b.configDir);
    const ovKey = (b.agent === 'codex' ? JSON.stringify(opts.codexConfigOverrides?.() ?? []) : '') + (env ? JSON.stringify(env) : '');
    if (cached && cached.id === b.agent && !(b.terminalAt && b.terminalAt > born) && overridesAt.get(sessionId) === ovKey) return withPermission(cached);
    cached?.dispose?.();
    const e = make(sessionId, b.agent, env);
    if (e) { engines.set(sessionId, e); bornAt.set(sessionId, Date.now()); overridesAt.set(sessionId, ovKey); }
    return e ? withPermission(e) : null;
  };

  /* 权限档以 Orch 设置为准 (Neox 的审批档是 Neox 自己工具的, 跟外部 Agent 不是一回事)。
   * 包装跟引擎一一对应缓存 —— 同一个引擎每次拿到的是同一个对象 (调用方靠它判断是不是同一个后台进程) */
  const permOf = (agent: AgentId) => opts.permissionFor?.(agent) ?? opts.permission?.() ?? 'auto';
  const wrapped = new WeakMap<Engine, Engine>();
  const withPermission = (e: Engine): Engine => {
    let w = wrapped.get(e);
    if (!w) {
      w = {
        id: e.id,
        runTurn: (t) => e.runTurn({ ...t, metadata: { ...(t.metadata ?? {}), permission: permOf(e.id) } }),
        dispose: () => e.dispose?.(),
      };
      wrapped.set(e, w);
    }
    return w;
  };

  /** 切到终端 / 会话删除前: 关掉后台进程, 让终端里的 CLI 独占这个会话 */
  const release = (sessionId: string) => {
    engines.get(sessionId)?.dispose?.();
    engines.delete(sessionId);
  };

  /** 预热 (选中会话 / 输入框获得焦点): 起好引擎和后台进程, 下一句不等冷启动 */
  const warm = async (sessionId: string): Promise<void> => {
    const b = opts.bindings.get(sessionId);
    if (!b) return;
    const e = resolve(sessionId, null);
    const raw = e ? engines.get(sessionId) : undefined;
    await raw?.warm?.({ cwd: b.cwd, permission: permOf(b.agent) });
  };

  /** 绑定没了 (会话被删) 的引擎: 关掉后台进程 */
  const prune = () => {
    for (const id of [...engines.keys()]) if (!opts.bindings.get(id)) release(id);
  };

  return { resolve, release, warm, prune };
}
