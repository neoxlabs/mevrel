/**
 * Codex 引擎 —— `codex app-server` (官方 VS Code 插件同一条路)。
 * 一个 Neox 会话 = 一个 app-server 进程 + 一个 Codex 线程; 线程 id 记在绑定里, 进程没了就 thread/resume 续上。
 * 切到终端看同一个会话: `codex resume <threadId>` (见 catalog.terminalCommand)。
 */
import { StdioJsonRpc } from '../../rpc/stdioJsonRpc.js';
import { childEnvWith } from '../../catalog.js';
import type { BindingStore, Engine, EngineResult, EngineTurn } from '../../types.js';
import { mapCodexNotification, newCodexTurnState } from './mapCodex.js';

export interface CodexEngineOptions {
  sessionId: string;
  bindings: BindingStore;
  /** codex 可执行文件 (默认 PATH 里的 codex) */
  bin?: string;
  /** 额外的 -c key=value (选服务商 / 模型) */
  configOverrides?: string[];
  /** 12-16 宿主给的账号环境 (CODEX_HOME + 出口代理; '' = 删掉继承的) */
  env?: Record<string, string>;
}

type Permission = 'full' | 'auto' | 'ask' | 'readonly';

function sandboxOf(p: Permission): { approvalPolicy: string; sandbox: string } {
  if (p === 'full') return { approvalPolicy: 'never', sandbox: 'danger-full-access' };
  if (p === 'readonly') return { approvalPolicy: 'never', sandbox: 'read-only' };
  /* 每步都问: 沙箱照旧, 不在白名单里的命令都来问 (→ Neox 审批卡) */
  if (p === 'ask') return { approvalPolicy: 'untrusted', sandbox: 'workspace-write' };
  /* 默认: 工作区里随便改; 要出沙箱 (联网 / 改工作区外) 才问 */
  return { approvalPolicy: 'on-request', sandbox: 'workspace-write' };
}

/** Codex 的审批请求 → Neox 审批卡的名字和参数 (新旧两版协议都认) */
export function codexApprovalOf(method: string, params: any): { toolName: string; args: Record<string, unknown>; category: 'write' | 'execute'; reason: string } {
  const why = typeof params?.reason === 'string' && params.reason ? params.reason : 'Codex';
  if (/fileChange|applyPatch/i.test(method)) {
    const paths = Object.keys(params?.fileChanges ?? params?.changes ?? {});
    return { toolName: 'edit_file', args: { path: paths[0] ?? params?.grantRoot ?? '', paths }, category: 'write', reason: why };
  }
  const cmd = Array.isArray(params?.command) ? params.command.join(' ') : String(params?.command ?? '');
  return { toolName: 'execute_shell', args: { command: cmd, cwd: params?.cwd }, category: 'execute', reason: why };
}

/** 用户的回答 → Codex 认的 decision (v2: accept / acceptForSession / decline; 旧版: approved / approved_for_session / denied) */
export function codexDecisionOf(method: string, r: { approved: boolean; remember?: boolean }): { decision: string } {
  const legacy = /^(execCommandApproval|applyPatchApproval)$/.test(method);
  if (!r.approved) return { decision: legacy ? 'denied' : 'decline' };
  if (r.remember) return { decision: legacy ? 'approved_for_session' : 'acceptForSession' };
  return { decision: legacy ? 'approved' : 'accept' };
}

export class CodexEngine implements Engine {
  readonly id = 'codex' as const;
  private rpc: StdioJsonRpc | null = null;
  private threadId: string | null = null;
  /** Codex 实际用的模型 (thread/start|resume 回的; 没指定时是 config.toml 里的默认) —— 钉到用量事件上, 回复尾部才有署名 */
  private threadModel: string | undefined;
  private cwd: string | undefined;

  constructor(private opts: CodexEngineOptions) {}

  private async ensure(cwd: string | undefined, model: string | undefined, perm: Permission): Promise<string> {
    if (this.rpc?.alive && this.threadId && this.cwd === cwd) return this.threadId;
    this.dispose();
    const args = ['app-server'];
    for (const kv of this.opts.configOverrides ?? []) args.push('-c', kv);
    const rpc = new StdioJsonRpc(this.opts.bin ?? 'codex', args, { cwd, ...(this.opts.env ? { env: childEnvWith(this.opts.env) } : {}) });
    this.rpc = rpc;
    this.cwd = cwd;
    await rpc.request('initialize', { clientInfo: { name: 'neox-orch', title: 'Neox Orch', version: '0.1.0' }, capabilities: null }, 30_000);
    rpc.notify('initialized', {});
    const b = this.opts.bindings.get(this.opts.sessionId);
    const common = { cwd: cwd ?? null, model: model ?? null, ...sandboxOf(perm) };
    if (b?.agentSessionId) {
      try {
        const r: any = await rpc.request('thread/resume', { threadId: b.agentSessionId, ...common }, 60_000);
        this.threadId = r?.thread?.id ?? b.agentSessionId;
        this.threadModel = typeof r?.model === 'string' ? r.model : model;
        return this.threadId!;
      } catch { /* 线程找不到 (被删 / 换机器) → 开新的 */ }
    }
    const r: any = await rpc.request('thread/start', common, 60_000);
    this.threadId = r?.thread?.id;
    this.threadModel = typeof r?.model === 'string' ? r.model : model;
    if (!this.threadId) throw new Error('Codex 没有返回线程');
    this.opts.bindings.patch(this.opts.sessionId, { agentSessionId: this.threadId, cwd });
    return this.threadId;
  }

  async runTurn(turn: EngineTurn): Promise<EngineResult> {
    const perm = (turn.metadata?.permission as Permission) ?? 'auto';
    /* 模型 / 推理档只认绑定 (Orch 胶囊里选的); 请求 metadata 里的 model 是 Neox 自己的模型, 不能传给 Codex */
    const bound = this.opts.bindings.get(this.opts.sessionId);
    const model = bound?.model || undefined;
    const effort = bound?.effort || undefined;
    /* 快速档: 'default' = 明确关; 空 = 不传, 用 config.toml 的 */
    const serviceTier = bound?.serviceTier ? (bound.serviceTier === 'default' ? null : bound.serviceTier) : undefined;
    /* 目录跟预热时用同一个 (没带就用绑定里的), 不然预热好的进程因为 cwd 对不上又被重起 */
    const threadId = await this.ensure(turn.cwd ?? bound?.cwd, model, perm);
    const rpc = this.rpc!;
    const st = newCodexTurnState();
    /* 这一轮期间对方要权限 → Neox 同一张审批卡 (完全放开档本来就不会来问); 宿主没给审批通道就拒 */
    rpc.onRequest(async (method, params) => {
      if (!/requestApproval$|^execCommandApproval$|^applyPatchApproval$/.test(method)) return null;
      if (perm === 'full') return codexDecisionOf(method, { approved: true });
      if (!turn.requestApproval) return codexDecisionOf(method, { approved: false });
      return codexDecisionOf(method, await turn.requestApproval(codexApprovalOf(method, params)));
    });
    const done = new Promise<void>((resolve) => {
      const off = rpc.onNotification((method, params) => {
        if (params?.threadId && params.threadId !== threadId) return;
        /* 用量事件带上模型: 时间线拿它给回复署名 (Neox 自己的回复尾部有「DeepSeek Flash」, Codex 的原来什么都没有) */
        const shownModel = model ?? this.threadModel;
        for (const ev of mapCodexNotification(method, params, st)) {
          turn.emit(ev.type === 'token_usage' && shownModel && !(ev as { model?: string }).model ? { ...ev, model: shownModel } : ev);
        }
        if (st.done) { off(); resolve(); }
      });
      void rpc.exitPromise.then(() => { if (!st.done) { st.done = true; st.status = 'failed'; st.error = st.error ?? (rpc.stderr.trim().split('\n').pop() || 'Codex 进程退出'); off(); resolve(); } });
    });
    const onAbort = () => {
      if (st.turnId) void rpc.request('turn/interrupt', { threadId, turnId: st.turnId }, 10_000).catch(() => {});
    };
    turn.signal.addEventListener('abort', onAbort, { once: true });
    try {
      await rpc.request('turn/start', { threadId, input: [{ type: 'text', text: turn.prompt, text_elements: [] }], ...(model ? { model } : {}), ...(effort ? { effort } : {}), ...(serviceTier !== undefined ? { serviceTier } : {}) }, 60_000);
      await done;
    } finally {
      turn.signal.removeEventListener('abort', onAbort);
    }
    return {
      text: st.text,
      failed: st.status === 'failed',
      interrupted: st.status === 'interrupted' || turn.signal.aborted,
      errorMessage: st.status === 'failed' ? (st.error ?? 'Codex 这一轮失败') : undefined,
      totalTokens: st.totalTokens,
      toolCalls: st.toolCalls,
    };
  }

  /** 预热: app-server 起好 + 线程 resume 好 (MCP 也在这时候连); 出错不抛, 真发消息时再走一遍 */
  async warm(opts: { cwd?: string; permission?: string }): Promise<void> {
    const b = this.opts.bindings.get(this.opts.sessionId);
    try { await this.ensure(opts.cwd ?? b?.cwd, b?.model || undefined, (opts.permission as Permission) ?? 'auto'); } catch { /* 下一轮再起 */ }
  }

  dispose(): void {
    this.rpc?.kill();
    this.rpc = null;
    this.threadId = null;
  }
}
