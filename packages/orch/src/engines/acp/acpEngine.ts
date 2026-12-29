/**
 * ACP 引擎 —— Kimi (`kimi acp`) / Grok (`grok agent stdio`) / OpenCode (`opencode acp`) 共用一份。
 * 一个 Neox 会话 = 一个 ACP 进程 + 一个 ACP 会话; 会话 id 记在绑定里, 进程没了用 session/load 续上 (对方支持时)。
 */
import { StdioJsonRpc } from '../../rpc/stdioJsonRpc.js';
import type { AgentId, BindingStore, Engine, EngineResult, EngineTurn } from '../../types.js';
import { mapAcpUpdate, newAcpTurnState } from './mapAcp.js';

export interface AcpEngineOptions {
  id: AgentId;
  sessionId: string;
  bindings: BindingStore;
  command: string;
  args: string[];
  env?: NodeJS.ProcessEnv;
}

export class AcpEngine implements Engine {
  private rpc: StdioJsonRpc | null = null;
  private acpSessionId: string | null = null;
  private cwd: string | undefined;
  private canLoad = false;
  private onUpdate: ((u: any) => void) | null = null;
  private activeTurn: EngineTurn | null = null;

  constructor(private opts: AcpEngineOptions) {}
  get id() { return this.opts.id; }

  private async ensure(cwd: string | undefined): Promise<string> {
    if (this.rpc?.alive && this.acpSessionId && this.cwd === cwd) return this.acpSessionId;
    this.dispose();
    const rpc = new StdioJsonRpc(this.opts.command, this.opts.args, { cwd, env: this.opts.env });
    this.rpc = rpc;
    this.cwd = cwd;
    rpc.onNotification((method, params) => {
      if (method === 'session/update' && params?.sessionId === this.acpSessionId) this.onUpdate?.(params.update);
    });
    /* 对方要权限 → 优先走宿主的统一审批卡；未注入 requestApproval 时回落允许选项 */
    rpc.onRequest(async (method, params) => {
      if (method === 'session/request_permission') {
        const opts: any[] = params?.options ?? [];
        const ask = this.activeTurn?.requestApproval;
        if (ask) {
          const toolCall = params?.toolCall ?? {};
          const rawTitle = String(toolCall.title ?? toolCall.kind ?? 'tool');
          const decision = await ask({
            toolName: rawTitle,
            args: (toolCall.rawInput && typeof toolCall.rawInput === 'object' ? toolCall.rawInput : undefined) as Record<string, unknown> | undefined,
            reason: typeof toolCall.title === 'string' ? toolCall.title : undefined,
          });
          if (!decision.approved) {
            const reject = opts.find((o) => o.kind === 'reject_once' || o.kind === 'reject_always');
            return reject ? { outcome: { outcome: 'selected', optionId: reject.optionId } } : { outcome: { outcome: 'cancelled' } };
          }
          const allow = decision.remember
            ? (opts.find((o) => o.kind === 'allow_always') ?? opts.find((o) => o.kind === 'allow_once'))
            : (opts.find((o) => o.kind === 'allow_once') ?? opts.find((o) => o.kind === 'allow_always'));
          return allow ? { outcome: { outcome: 'selected', optionId: allow.optionId } } : { outcome: { outcome: 'cancelled' } };
        }
        const pick = opts.find((o) => o.kind === 'allow_always') ?? opts.find((o) => o.kind === 'allow_once') ?? opts[0];
        return pick ? { outcome: { outcome: 'selected', optionId: pick.optionId } } : { outcome: { outcome: 'cancelled' } };
      }
      return null;
    });
    const init: any = await rpc.request('initialize', { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } }, 60_000);
    this.canLoad = !!init?.agentCapabilities?.loadSession;
    const b = this.opts.bindings.get(this.opts.sessionId);
    const root = cwd ?? process.cwd();
    if (b?.agentSessionId && this.canLoad) {
      try {
        /* load 会把历史当 update 重放一遍 —— 重放期间不往时间线发 */
        this.acpSessionId = b.agentSessionId;
        await rpc.request('session/load', { sessionId: b.agentSessionId, cwd: root, mcpServers: [] }, 120_000);
        return this.acpSessionId;
      } catch { this.acpSessionId = null; }
    }
    const s: any = await rpc.request('session/new', { cwd: root, mcpServers: [] }, 60_000);
    this.acpSessionId = s?.sessionId;
    if (!this.acpSessionId) throw new Error(`${this.opts.id} 没有返回会话`);
    this.opts.bindings.patch(this.opts.sessionId, { agentSessionId: this.acpSessionId, cwd });
    return this.acpSessionId;
  }

  async runTurn(turn: EngineTurn): Promise<EngineResult> {
    const sid = await this.ensure(turn.cwd);
    const st = newAcpTurnState();
    this.activeTurn = turn;
    this.onUpdate = (u) => { for (const ev of mapAcpUpdate(u, st)) turn.emit(ev); };
    const onAbort = () => { this.rpc?.notify('session/cancel', { sessionId: sid }); };
    turn.signal.addEventListener('abort', onAbort, { once: true });
    try {
      const r: any = await this.rpc!.request('session/prompt', { sessionId: sid, prompt: [{ type: 'text', text: turn.prompt }] }, 0);
      const stop = r?.stopReason as string | undefined;
      if (st.text) turn.emit({ type: 'text_complete' });
      return { text: st.text, interrupted: stop === 'cancelled' || turn.signal.aborted, failed: stop === 'refusal', errorMessage: stop === 'refusal' ? '对方拒绝了这个请求' : undefined, toolCalls: st.toolCalls };
    } catch (err: any) {
      return { text: st.text, failed: !turn.signal.aborted, interrupted: turn.signal.aborted, errorMessage: String(err?.message ?? err), toolCalls: st.toolCalls };
    } finally {
      this.activeTurn = null;
      this.onUpdate = null;
      turn.signal.removeEventListener('abort', onAbort);
    }
  }

  dispose(): void {
    this.rpc?.kill();
    this.rpc = null;
    this.acpSessionId = null;
  }
}
