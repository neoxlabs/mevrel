/**
 * Orch 渲染层的数据: 哪些会话绑了哪家 Agent / 选的模型和推理档 (来自主进程 orch:bindings), 本机装了哪些 Agent。
 * 没装 @mevrel/orch 时 IPC 不存在 → 一律空, 界面退回纯 Code。
 */
import { defaultIsZh } from '../../../hooks/useI18n';
export interface OrchBinding { sessionId: string; agent: string; model?: string; effort?: string; serviceTier?: string; parentSessionId?: string; cwd?: string; createdAt?: number }
export interface OrchAgent { id: string; name: string; transport: string; installed: boolean; path: string | null; version: string | null; loggedIn?: boolean; canInstall?: boolean }
export interface OrchModel { id: string; name: string; efforts: string[]; defaultEffort?: string; fastTier?: { id: string; name: string; description?: string } }
export interface OrchModels { models: OrchModel[]; defaultModel?: string; defaultEffort?: string; defaultFast?: boolean; error?: string }
export type OrchTranscriptItem =
  | { kind: 'user'; text: string; at?: number }
  | { kind: 'assistant'; text: string; at?: number }
  | { kind: 'tool'; title: string; detail?: string; at?: number; path?: string; edit?: boolean };
export interface OrchTranscript { items: OrchTranscriptItem[]; mtime: number; running: boolean; file: string | null; error?: string }
type ModelPatch ={ model?: string | null; effort?: string | null; serviceTier?: string | null };

type Api = {
  orchAgents?: () => Promise<OrchAgent[]>;
  orchBind?: (req: { sessionId: string; agent: string; cwd?: string } & ModelPatch) => Promise<{ ok: boolean; error?: string }>;
  orchBindings?: () => Promise<OrchBinding[]>;
  orchModels?: (agent: string) => Promise<OrchModels>;
  orchAttach?: (req: { parentSessionId: string; agent: string; cwd?: string; fromSessionId?: string }) => Promise<{ ok: boolean; sessionId?: string; error?: string }>;
  orchDetach?: (sessionId: string) => Promise<{ ok: boolean; error?: string }>;
  orchTranscript?: (req: { sessionId: string; since?: number; zh?: boolean }) => Promise<OrchTranscript>;
  orchTerminal?: (sessionId: string) => Promise<{ ok: boolean; command?: string; cwd?: string | null; error?: string }>;
  orchWarm?: (sessionId: string) => Promise<{ ok: boolean }>;
  orchForget?: (sessionIds: string[]) => Promise<{ ok: boolean; removed?: number }>;
};

/** 预热 (选中会话 / 输入框获得焦点): Agent 线程提前起好 Codex 后台进程, 下一句不等冷启动; 同一会话 30 秒内只发一次 */
const warmedAt = new Map<string, number>();
export function warmSession(sessionId: string | null | undefined): void {
  if (!sessionId || !bindings.has(sessionId)) return;
  const last = warmedAt.get(sessionId) ?? 0;
  if (Date.now() - last < 30_000) return;
  warmedAt.set(sessionId, Date.now());
  void orchApi().orchWarm?.(sessionId).catch(() => {});
}

/**
 * 主会话被删了: 连同拉进来的各家一起从绑定里去掉 —— 右卡随之卸掉它们的终端 (PTY 关掉),
 * Agent 线程见绑定没了关掉后台进程。对方 CLI 自己的会话记录不动。
 */
export async function forgetSessions(ids: string[]): Promise<void> {
  const gone = ids.filter((id) => bindings.has(id));
  if (!gone.length) return;
  const r = await orchApi().orchForget?.(gone).catch(() => null);
  if (!r?.ok) return;
  const set = new Set(gone);
  for (const b of [...bindings.values()]) if (set.has(b.sessionId) || (b.parentSessionId && set.has(b.parentSessionId))) bindings.delete(b.sessionId);
  emit();
}
export const orchApi = (): Api => ((window as unknown as { neox?: Api }).neox ?? {});

let bindings = new Map<string, OrchBinding>();
const listeners = new Set<() => void>();
const emit = () => { for (const l of listeners) l(); };
const same = (a?: OrchBinding, b?: OrchBinding) => a?.agent === b?.agent && a?.model === b?.model && a?.effort === b?.effort && a?.serviceTier === b?.serviceTier;

export async function refreshBindings(): Promise<void> {
  try {
    const list = (await orchApi().orchBindings?.()) ?? [];
    const next = new Map(list.map((b) => [b.sessionId, b]));
    const changed = next.size !== bindings.size || [...next].some(([k, v]) => !same(bindings.get(k), v));
    bindings = next;
    if (changed) emit();
  } catch { /* 没有 Orch */ }
}

export function bindingOf(sessionId: string | null | undefined): OrchBinding | undefined {
  return sessionId ? bindings.get(sessionId) : undefined;
}

/** 这个任务的全部进程: 主会话在前, 其余按拉进来的先后 */
export function procsOf(parentSessionId: string | null | undefined): OrchBinding[] {
  const lead = bindingOf(parentSessionId);
  return lead ? [lead, ...childrenOf(parentSessionId)] : [];
}

export async function transcriptOf(sessionId: string, since?: number, zh = defaultIsZh()): Promise<OrchTranscript | null> {
  return (await orchApi().orchTranscript?.({ sessionId, since, zh }).catch(() => null)) ?? null;
}

/* ── 子进程会话记录: 一个定时器轮询所有在看的进程 (ProcessView / 右卡页签 / 进程菜单共用一份) ──
 * 主进程按 mtime 判断, 没变回空, 所以轮询很便宜; 谁 watch 谁拿, 没人 watch 就停 */
const tcache = new Map<string, OrchTranscript>();
const tlisteners = new Set<() => void>();
const watched = new Map<string, number>();
let ttimer: number | null = null;
let tzh = true;
const temit = () => { for (const l of tlisteners) l(); };

async function pollTranscripts(): Promise<void> {
  let changed = false;
  await Promise.all([...watched.keys()].map(async (id) => {
    const prev = tcache.get(id);
    const r = await transcriptOf(id, prev?.mtime, tzh);
    if (!r) return;
    /* 回空 = mtime 没变, 旧的照用; 第一次或有新内容才换 */
    if (!prev || (r.mtime !== prev.mtime && (r.items.length || !r.file))) { tcache.set(id, r); changed = true; }
  }));
  if (changed) temit();
}

export function watchTranscript(id: string, zh = defaultIsZh()): () => void {
  tzh = zh;
  watched.set(id, (watched.get(id) ?? 0) + 1);
  if (ttimer === null) { void pollTranscripts(); ttimer = window.setInterval(() => { void pollTranscripts(); }, 1500); }
  else if (!tcache.has(id)) void pollTranscripts();
  return () => {
    const n = (watched.get(id) ?? 1) - 1;
    if (n <= 0) watched.delete(id); else watched.set(id, n);
    if (!watched.size && ttimer !== null) { window.clearInterval(ttimer); ttimer = null; }
  };
}
export const getTranscript = (id: string): OrchTranscript | undefined => tcache.get(id);
export function subscribeTranscripts(cb: () => void): () => void { tlisteners.add(cb); return () => tlisteners.delete(cb); }
/** 这个进程这一轮还在跑 (Codex: task_started 后没 task_complete; Claude: 最后一条不是 end_turn) */
export const procRunning = (id: string): boolean => !!tcache.get(id)?.running && !exited.has(id);

/* CLI 退出了 (终端 PTY 结束): 状态记「已停」, 重新打开时清掉 */
const exited = new Set<string>();
export function markExited(id: string, on: boolean): void {
  if (on === exited.has(id)) return;
  if (on) exited.add(id); else exited.delete(id);
  temit();
}

/** 进程状态 (状态点用): 跑着 / 出错 / 已停 / 空闲 */
export type ProcStatus = 'running' | 'error' | 'exited' | 'idle';
export function procStatus(id: string): ProcStatus {
  if (exited.has(id)) return 'exited';
  const t = tcache.get(id);
  if (t?.running) return 'running';
  if (t?.error) return 'error';
  return 'idle';
}
export const procError = (id: string): string | undefined => tcache.get(id)?.error;

/** 挂在这个主会话下的其他 Agent (右卡页签), 按拉进来的先后 */
export function childrenOf(parentSessionId: string | null | undefined): OrchBinding[] {
  if (!parentSessionId) return [];
  return [...bindings.values()].filter((b) => b.parentSessionId === parentSessionId).sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0));
}

/* 主卡正在显示哪个进程 (主会话 id = 它自己的时间线 / 终端; 子会话 id = 那家的 CLI)。
 * 右卡读它: 主卡在显示的那家不在右卡重复开 (同一个 CLI 会话开两份会互相抢) */
const focus = new Map<string, string>();
export function focusOf(parentSessionId: string): string {
  const f = focus.get(parentSessionId);
  return f && (f === parentSessionId || bindings.get(f)?.parentSessionId === parentSessionId) ? f : parentSessionId;
}
export function setFocus(parentSessionId: string, id: string): void {
  if (focusOf(parentSessionId) === id) return;
  focus.set(parentSessionId, id);
  emit();
}

/* 请求右卡切到某个进程 (交接 / 新拉一家时): 右卡渲染时取走 */
const rightTabReq = new Map<string, string>();
export function showInRight(parentSessionId: string, procId: string): void { rightTabReq.set(parentSessionId, procId); emit(); }
export function takeRightTabRequest(parentSessionId: string): string | undefined {
  const r = rightTabReq.get(parentSessionId);
  if (r) rightTabReq.delete(parentSessionId);
  return r;
}

export async function attachAgent(parentSessionId: string, agent: string, cwd?: string, fromSessionId?: string): Promise<string | null> {
  const r = await orchApi().orchAttach?.({ parentSessionId, agent, cwd, fromSessionId }).catch(() => null);
  if (!r?.ok || !r.sessionId) return null;
  const from = fromSessionId ? bindings.get(fromSessionId) : undefined;
  bindings.set(r.sessionId, { sessionId: r.sessionId, agent, parentSessionId, cwd: from?.cwd ?? cwd, model: from?.model, effort: from?.effort, serviceTier: from?.serviceTier, createdAt: Date.now() });
  emit();
  return r.sessionId;
}

/**
 * 「换一家接着做」: 这个任务改由另一家接手 (模型 / 档位回到那家自己的默认), 选中它,
 * 输入框里填好交接的话 (上一家最后的回复) —— 人看一眼再发, 不替人按发送。
 */
export async function switchLead(sessionId: string, agent: string, zh: boolean, fromName: string): Promise<boolean> {
  const tr = await transcriptOf(sessionId, undefined, zh);
  const lastReply = [...(tr?.items ?? [])].reverse().find((i) => i.kind === 'assistant') as { text: string } | undefined;
  const lastAsk = [...(tr?.items ?? [])].reverse().find((i) => i.kind === 'user') as { text: string } | undefined;
  const r = await orchApi().orchBind?.({ sessionId, agent, model: null, effort: null, serviceTier: null }).catch(() => null);
  if (!r?.ok) return false;
  const cur = bindings.get(sessionId);
  bindings.set(sessionId, { ...(cur ?? { sessionId }), sessionId, agent, model: undefined, effort: undefined, serviceTier: undefined });
  emit();
  window.dispatchEvent(new CustomEvent('neox:select-session', { detail: { sessionId } }));
  window.setTimeout(() => {
    /* Neox 自己当主力时没有 CLI 记录: 从主卡时间线上取最后一段回复 / 最后一句要求 */
    const last = (sel: string) => {
      const all = document.querySelectorAll<HTMLElement>(`.agent-timeline ${sel}`);
      return all.length ? all[all.length - 1]!.innerText.trim() : '';
    };
    const reply = lastReply?.text ?? last('.atl-msg.is-assistant .atl-msg__text');
    const ask = lastAsk?.text ?? last('.atl-msg.is-user .atl-msg__text');
    const parts = zh
      ? [`接着 ${fromName} 做这件事。`, ask ? `\n原来的要求：${ask}` : '', reply ? `\n\n${fromName} 做到这里：\n${reply}` : '']
      : [`Continue this task from ${fromName}.`, ask ? `\nOriginal request: ${ask}` : '', reply ? `\n\n${fromName} got this far:\n${reply}` : ''];
    window.dispatchEvent(new CustomEvent('neox:composer-fill', { detail: { text: parts.join(''), focus: true } }));
  }, 320);
  return true;
}

/* 主卡现在开着哪个 Orch 任务 (SessionLayer 挂上时登记) —— 右键「在右卡打开」要知道往哪个任务里放 */
let openTask: string | null = null;
export const currentTask = (): string | null => openTask;
export function setCurrentTask(id: string | null): void { openTask = id; }

export async function detachAgent(sessionId: string): Promise<void> {
  const r = await orchApi().orchDetach?.(sessionId).catch(() => null);
  if (r?.ok) { bindings.delete(sessionId); emit(); }
}

export function agentOf(sessionId: string): string | undefined {
  return bindings.get(sessionId)?.agent;
}

export function subscribeBindings(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export async function bindSession(sessionId: string, agent: string, cwd?: string): Promise<boolean> {
  const r = await orchApi().orchBind?.({ sessionId, agent, cwd }).catch(() => null);
  if (r?.ok) { bindings.set(sessionId, { sessionId, agent }); emit(); }
  return !!r?.ok;
}

/** 换模型 / 推理档 (null = 回到对方配置里的默认) */
export async function setSessionModel(sessionId: string, patch: ModelPatch): Promise<boolean> {
  const cur = bindings.get(sessionId);
  if (!cur) return false;
  const r = await orchApi().orchBind?.({ sessionId, agent: cur.agent, ...patch }).catch(() => null);
  if (r?.ok) {
    const next = { ...cur };
    if (patch.model !== undefined) next.model = patch.model ?? undefined;
    if (patch.effort !== undefined) next.effort = patch.effort ?? undefined;
    if (patch.serviceTier !== undefined) next.serviceTier = patch.serviceTier ?? undefined;
    bindings.set(sessionId, next);
    emit();
  }
  return !!r?.ok;
}

/** 装完 / 登录完: 主进程和这里的缓存都清掉, 再列一次 */
export async function redetectAgents(): Promise<OrchAgent[]> {
  await (orchApi() as { orchRedetect?: () => Promise<unknown> }).orchRedetect?.().catch(() => null);
  agentsCache = null;
  clearModelsCache();
  const list = await listAgents();
  emit();
  return list;
}

let agentsCache: { at: number; list: OrchAgent[] } | null = null;
export async function listAgents(): Promise<OrchAgent[]> {
  if (agentsCache && Date.now() - agentsCache.at < 30_000) return agentsCache.list;
  const list = (await orchApi().orchAgents?.().catch(() => [])) ?? [];
  agentsCache = { at: Date.now(), list };
  return list;
}

const modelsCache = new Map<string, Promise<OrchModels>>();
export function clearModelsCache(): void { modelsCache.clear(); }
export function listModels(agent: string): Promise<OrchModels> {
  let p = modelsCache.get(agent);
  if (!p) {
    p = (orchApi().orchModels?.(agent) ?? Promise.resolve({ models: [] } as OrchModels)).catch((e) => ({ models: [], error: String(e?.message ?? e) }));
    modelsCache.set(agent, p);
    void p.then((r) => { if (r.error || !r.models.length) modelsCache.delete(agent); });
  }
  return p;
}

/** 打开设置 → Orch 页 (设置页没打开时先记 initial-tab, 打开着就直接切) */
export function openOrchSettings(): void {
  try { localStorage.setItem('neox-settings-initial-tab', 'orch'); } catch { /* ignore */ }
  window.dispatchEvent(new CustomEvent('neox:open-settings', { detail: { tab: 'orch', from: 'orch' } }));
  /* 设置页是这一下才挂上的: 它的监听还没注册, initial-tab 也可能被 StrictMode 的二次初始化吃掉 —— 挂上后再说一次 */
  window.setTimeout(() => window.dispatchEvent(new CustomEvent('neox:open-settings', { detail: { tab: 'orch', from: 'orch' } })), 120);
}

/* 启动拉一次, 之后窗口回前台时再拉 (终端里改了 / 别的窗口建了) */
void refreshBindings();
if (typeof window !== 'undefined') {
  window.addEventListener('focus', () => { void refreshBindings(); });
  window.addEventListener('neox:session-deleted', (e) => {
    const id = (e as CustomEvent<{ id?: string }>).detail?.id;
    if (id) void forgetSessions([id]);
  });
}
