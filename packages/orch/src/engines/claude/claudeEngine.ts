import type { BindingStore, Engine, EngineResult, EngineTurn } from '../../types.js';
import { mapClaudeMessage, newClaudeTurnState } from './mapClaude.js';
import { childEnvWith } from '../../catalog.js';

export interface ClaudeEngineOptions {
  sessionId: string;
  bindings: BindingStore;
  /** 本机 claude 可执行文件 (不填则让 SDK 自己找) */
  bin?: string;
  /** 换账号: 指向那个账号的配置目录 (CLAUDE_CONFIG_DIR) */
  configDir?: string;
  /** 12-16 宿主给的账号环境 (CLAUDE_CONFIG_DIR + 出口代理; '' = 删掉继承的) */
  env?: Record<string, string>;
}

const SDK = '@anthropic-ai/claude-agent-sdk';

async function loadSdk(): Promise<any> {
  try {
    return await import(/* @vite-ignore */ SDK as string);
  } catch {
    throw new Error('没装 Claude Agent SDK —— 运行 npm i @anthropic-ai/claude-agent-sdk 后重试');
  }
}

/** Claude 的工具 → Neox 审批卡认得的名字和参数 (卡片按名字画: 命令一行、改哪个文件) */
export function claudeApprovalOf(name: string, input: Record<string, unknown>): { toolName: string; args: Record<string, unknown>; category: 'read' | 'write' | 'execute' | 'network'; reason: string } {
  const reason = 'Claude Code';
  switch (name) {
    case 'Bash': return { toolName: 'execute_shell', args: { command: input.command, description: input.description }, category: 'execute', reason };
    case 'Edit': case 'MultiEdit': case 'NotebookEdit': return { toolName: 'edit_file', args: { path: input.file_path ?? input.notebook_path }, category: 'write', reason };
    case 'Write': return { toolName: 'write_file', args: { path: input.file_path }, category: 'write', reason };
    case 'WebFetch': return { toolName: 'web_fetch', args: { url: input.url }, category: 'network', reason };
    case 'WebSearch': return { toolName: 'web_search', args: { query: input.query }, category: 'network', reason };
    default: return { toolName: name, args: input, category: 'execute', reason };
  }
}

export class ClaudeEngine implements Engine {
  readonly id = 'claude_code' as const;
  private current: any = null;

  constructor(private opts: ClaudeEngineOptions) {}

  async runTurn(turn: EngineTurn): Promise<EngineResult> {
    const sdk = await loadSdk();
    const b = this.opts.bindings.get(this.opts.sessionId);
    const st = newClaudeTurnState();
    const perm = (turn.metadata?.permission as string) ?? 'auto';
    const ac = new AbortController();
    const onAbort = () => { try { void this.current?.interrupt?.(); } catch { /* ignore */ } ac.abort(); };
    turn.signal.addEventListener('abort', onAbort, { once: true });
    /* 外层 Agent 的会话变量清掉 (见 catalog.PARENT_SESSION_ENV), 换账号时再指定配置目录 */
    const env = childEnvWith({ ...(this.opts.env ?? {}), ...(this.opts.configDir ? { CLAUDE_CONFIG_DIR: this.opts.configDir } : {}) });
    try {
      const q = sdk.query({
        prompt: turn.prompt,
        options: {
          cwd: turn.cwd ?? b?.cwd,
          resume: b?.agentSessionId,
          /* 只认绑定里的 (Orch 胶囊选的); metadata.model 是 Neox 自己的模型 */
          model: b?.model,
          /* 推理档: SDK 的 effort 选项 (low…max) */
          ...(b?.effort ? { effort: b.effort } : {}),
          includePartialMessages: true,
          /* 四档 (Orch 设置 → Claude Code 权限, 默认完全放开):
           *   full     bypassPermissions —— 什么都不问
           *   auto     acceptEdits       —— 改文件不问, 跑命令等其它的问
           *   ask      default           —— Claude 自己要问的都问
           *   readonly plan              —— 只看不改 */
          permissionMode: perm === 'full' ? 'bypassPermissions' : perm === 'readonly' ? 'plan' : perm === 'ask' ? 'default' : 'acceptEdits',
          ...(perm === 'full' ? { allowDangerouslySkipPermissions: true } : {}),
          abortController: ac,
          ...(this.opts.bin ? { pathToClaudeCodeExecutable: this.opts.bin } : {}),
          ...(env ? { env } : {}),
          /* Claude 要问的时候 → Neox 同一张审批卡; 宿主没给审批通道就拒 (不替人点同意) */
          canUseTool: async (name: string, input: Record<string, unknown>) => {
            if (perm === 'full') return { behavior: 'allow', updatedInput: input };
            if (!turn.requestApproval) return { behavior: 'deny', message: '这一档需要你确认, 但当前界面没法弹确认' };
            const r = await turn.requestApproval(claudeApprovalOf(name, input));
            return r.approved
              ? { behavior: 'allow', updatedInput: input }
              : { behavior: 'deny', message: '用户没有同意' };
          },
        },
      });
      this.current = q;
      for await (const m of q) {
        for (const ev of mapClaudeMessage(m, st)) turn.emit(ev);
        if (st.sessionId && st.sessionId !== b?.agentSessionId) this.opts.bindings.patch(this.opts.sessionId, { agentSessionId: st.sessionId, cwd: turn.cwd });
      }
    } catch (err: any) {
      if (!turn.signal.aborted) return { text: st.text, failed: true, errorMessage: String(err?.message ?? err), toolCalls: st.toolCalls };
    } finally {
      this.current = null;
      turn.signal.removeEventListener('abort', onAbort);
    }
    const ok = st.result?.ok ?? !turn.signal.aborted;
    return {
      text: st.text,
      failed: !ok && !turn.signal.aborted,
      interrupted: turn.signal.aborted,
      errorMessage: !ok ? (st.result?.error ?? 'Claude Code 这一轮失败') : undefined,
      totalTokens: st.result?.totalTokens,
      toolCalls: st.toolCalls,
    };
  }

  dispose(): void {
    try { void this.current?.interrupt?.(); } catch { /* ignore */ }
    this.current = null;
  }
}
