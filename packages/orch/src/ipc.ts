/**
 * 主进程 IPC (渲染层用): 列 Agent、给会话绑定 Agent、查绑定、切到终端。
 * 只要一个 ipcMain 形状的对象, 不 import electron —— 本包不依赖桌面端。
 */
import { AGENTS, PARENT_SESSION_ENV, agentSpec, clearDetectCache, detectAgent, detectAgentAsync, detectLoginAsync, terminalArgv, winCmd } from './catalog.js';
import { clearModelCache, listAgentModels } from './models.js';
import { codexHome, readTranscript } from './transcript.js';
import { accountEnvOf, pickConfigDir, type OrchAccountHooks } from './resolver.js';
import { listCodexProviders, type OrchSettings, type SettingsStore } from './settings.js';
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { AgentId, BindingStore } from './types.js';

interface IpcMainLike {
  handle(channel: string, listener: (event: unknown, ...args: any[]) => unknown): void;
}

/**
 * 胶囊里选的模型 / 推理档 / 快速档 → CLI 启动参数 (终端里的原生 CLI 跟时间线用同一套设置)。
 * 没选的不传, 让 CLI 用用户自己的配置 (~/.codex/config.toml / ~/.claude/settings.json)。
 */
/** 权限档 → 终端里 CLI 的启动参数 (跟时间线那条路同一档; 终端里要问的由 CLI 自己在终端问) */
export function cliPermissionArgs(agent: AgentId, perm: string | undefined): string[] {
  if (agent === 'codex') {
    if (perm === 'full') return ['--dangerously-bypass-approvals-and-sandbox'];
    if (perm === 'readonly') return ['-s', 'read-only'];
    if (perm === 'ask') return ['-s', 'workspace-write', '-a', 'untrusted'];
    if (perm === 'auto') return ['-s', 'workspace-write', '-a', 'on-request'];
    return [];
  }
  if (agent === 'claude_code') {
    if (perm === 'full') return ['--dangerously-skip-permissions'];
    if (perm === 'readonly') return ['--permission-mode', 'plan'];
    if (perm === 'auto') return ['--permission-mode', 'acceptEdits'];
    return [];
  }
  return [];
}

export function cliModelArgs(b: { agent: AgentId; model?: string; effort?: string; serviceTier?: string }): string[] {
  if (b.agent === 'codex') {
    const out: string[] = [];
    if (b.model) out.push('-m', b.model);
    if (b.effort) out.push('-c', `model_reasoning_effort="${b.effort}"`);
    if (b.serviceTier) out.push('-c', `service_tier="${b.serviceTier}"`);
    return out;
  }
  if (b.agent === 'claude_code') {
    const out: string[] = [];
    if (b.model) out.push('--model', b.model);
    if (b.effort) out.push('--effort', b.effort);
    return out;
  }
  return [];
}

/**
 * 终端启动器 (宿主登记给自己的终端): Orch 会话 id → 直接跑的 CLI + 参数 + 目录。
 * 同时记 terminalAt —— Agent 线程下一轮前关掉自己的后台进程, 不跟终端抢同一个会话。
 */
export function orchTerminalLaunch(
  bindings: BindingStore,
  sessionId: string,
  codexOverrides: string[] = [],
  opts: { permission?: (agent: AgentId) => string | undefined; accounts?: OrchAccountHooks } = {},
): { file: string; args: string[]; cwd?: string; unsetEnv: string[]; env?: Record<string, string> } | null {
  let b = bindings.get(sessionId);
  if (!b) return null;
  const spec = agentSpec(b.agent);
  if (!spec || spec.transport === 'neox') return null;
  const file = detectAgent(b.agent).path ?? spec.bin;
  const now = Date.now();
  bindings.patch(sessionId, { terminalAt: now });
  const tail = [...cliModelArgs(b), ...cliPermissionArgs(b.agent, opts.permission?.(b.agent))];
  const cwd = b.cwd;
  /* 12-16 终端里的 CLI 跟时间线同一个账号 (配置目录 + 出口): '' 的 = 删掉继承的变量 */
  const accEnv = accountEnvOf(opts.accounts, b.agent, b.configDir) ?? {};
  const env = Object.fromEntries(Object.entries(accEnv).filter(([, v]) => v !== ''));
  const unsetEnv = [...PARENT_SESSION_ENV, ...Object.entries(accEnv).filter(([, v]) => v === '').map(([k]) => k)];
  const out = (args: string[]) => ({ ...winCmd(file, args), cwd, unsetEnv, ...(Object.keys(env).length ? { env } : {}) });
  const home = b.configDir;
  /* Claude: 记下的 id 还没真建起来 (第一次启动就退了, 没写过会话记录) → 不能 --resume, 用同一个 id 新开 */
  if (b.agent === 'claude_code' && b.agentSessionId && !readTranscript('claude_code', b.agentSessionId, b.cwd, { configDir: home }).file) {
    return out(['--session-id', b.agentSessionId, ...tail]);
  }
  /* Codex: 记下的线程在 ~/.codex/sessions 里已经没有了 (被清理 / 换过 CODEX_HOME) → resume 必定失败,
   * 终端里只剩一句英文 "No saved session found" + 退出码 1 (12-03 审计)。当成还没有线程: 新开一个并认领。 */
  if (b.agent === 'codex' && b.agentSessionId && !readTranscript('codex', b.agentSessionId, b.cwd, { configDir: home }).file) {
    bindings.patch(sessionId, { agentSessionId: undefined });
    b = { ...b, agentSessionId: undefined };
  }
  /* 还没有对方会话 id (右卡新拉的一家): 记下 id, 关掉重开还能 resume 回同一个会话 */
  if (!b.agentSessionId) {
    if (b.agent === 'claude_code') {
      const id = randomUUID();
      bindings.patch(sessionId, { agentSessionId: id });
      return out(['--session-id', id, ...tail]);
    }
    if (b.agent === 'codex') watchNewCodexThread(bindings, sessionId, b.cwd, now, home);
  }
  /* Codex 跟时间线用同一个服务商 (设置页选的), 不然终端里续上同一个线程却换了上游 */
  const pre = b.agent === 'codex' ? codexOverrides.flatMap((kv) => ['-c', kv]) : [];
  /* codex resume <id> 也认 -m / -c, 放在子命令后面 */
  return out([...pre, ...terminalArgv(b.agent, b.agentSessionId), ...tail]);
}


/**
 * Codex 新开的会话 (终端里起的, 没法预先指定 id): 到 ~/.codex/sessions/年/月/日/ 里找
 * 启动之后新建、目录对得上、还没被别的进程认走的 rollout, 返回它的线程 id。
 */
export function findNewCodexThread(cwd: string | undefined, since: number, taken: Set<string>, home?: string): string | null {
  const root = join(codexHome(home), 'sessions');
  for (let back = 0; back < 2; back++) {
    const d = new Date(Date.now() - back * 86400_000);
    const dir = join(root, String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0'));
    try {
      const files = readdirSync(dir).filter((f) => f.startsWith('rollout-') && f.endsWith('.jsonl'))
        .map((f) => ({ f, t: statSync(join(dir, f)).birthtimeMs })).filter((x) => x.t >= since - 2000).sort((a, b) => a.t - b.t);
      for (const { f } of files) {
        const first = readFileSync(join(dir, f), 'utf8').split('\n', 1)[0];
        const meta = JSON.parse(first)?.payload;
        if (!meta?.id || taken.has(String(meta.id))) continue;
        if (!cwd || !meta.cwd || realpathSafe(meta.cwd) === realpathSafe(cwd)) return String(meta.id);
      }
    } catch { /* 目录还没建 / 文件写了一半 */ }
  }
  return null;
}

/* 起来后一分钟内也主动找一次 (渲染层没在看时间线也能记上) */
function watchNewCodexThread(bindings: BindingStore, sessionId: string, cwd: string | undefined, since: number, home?: string): void {
  let tries = 0;
  const tick = () => {
    if (++tries > 40 || bindings.get(sessionId)?.agentSessionId) return;
    const taken = new Set(bindings.list().map((x) => x.agentSessionId).filter(Boolean) as string[]);
    const id = findNewCodexThread(cwd, since, taken, home);
    if (id) { bindings.patch(sessionId, { agentSessionId: id }); return; }
    setTimeout(tick, 1500);
  };
  setTimeout(tick, 1500);
}

const realpathSafe = (p: string): string => { try { return realpathSync(p); } catch { return p; } };

export function registerOrchIpc(ipcMain: IpcMainLike, opts: { bindings: BindingStore; settings?: SettingsStore; showAll?: boolean; codexConfigOverrides?: () => string[]; accounts?: OrchAccountHooks }): void {
  const { bindings } = opts;

  /** 设置页: 读 (patch 为空) / 改; 顺带给出本机 Codex 服务商清单 */
  ipcMain.handle('orch:settings', (_e, patch?: Partial<OrchSettings>) => {
    if (patch && 'codexProvider' in patch) clearModelCache();
    const s = opts.settings ? (patch && Object.keys(patch).length ? opts.settings.patch(patch) : opts.settings.get()) : null;
    return { settings: s, codex: listCodexProviders() };
  });

  /* 装没装 + 登没登录 (登录状态只对装了的查, 跑这家自己的状态命令) */
  /* 异步并行探测 (detectAgentAsync 头注): 同步版在主进程里一家家跑命令, 冷启动时整个窗口冻住好几秒 */
  ipcMain.handle('orch:agents', () => Promise.all(AGENTS
    .filter((a) => a.enabled || opts.showAll)
    .map(async (a) => {
      const d = await detectAgentAsync(a.id);
      return { id: a.id, name: a.name, transport: a.transport, ...d, loggedIn: d.installed ? await detectLoginAsync(a.id, d.path) : undefined, canInstall: !!a.npmPackage };
    })));

  /** 装完 / 登录完: 清掉探测缓存, 下次 orch:agents 重新查 */
  ipcMain.handle('orch:redetect', () => { clearDetectCache(); clearModelCache(); return { ok: true }; });

  /** 这家自己的模型 + 推理档 (输入框胶囊) */
  ipcMain.handle('orch:models', (_e, agent: AgentId) => (agentSpec(agent)
    ? listAgentModels(agent, { codexConfigOverrides: opts.codexConfigOverrides?.() })
    : { models: [], error: '不认识的 Agent' }));

  /** 建绑定 / 换模型、推理档 (model / effort 传 null = 清掉, 回到对方配置的默认) */
  ipcMain.handle('orch:bind', (_e, req: { sessionId: string; agent: AgentId; cwd?: string; model?: string | null; effort?: string | null; serviceTier?: string | null }) => {
    if (!req?.sessionId || !agentSpec(req.agent)) return { ok: false, error: '不认识的 Agent' };
    const now = Date.now();
    const cur = bindings.get(req.sessionId);
    const pick = (v: string | null | undefined, old: string | undefined) => (v === null ? undefined : v ?? old);
    bindings.set({
      ...(cur ?? { createdAt: now }),
      sessionId: req.sessionId,
      agent: req.agent,
      cwd: req.cwd ?? cur?.cwd,
      model: pick(req.model, cur?.agent === req.agent ? cur?.model : undefined),
      effort: pick(req.effort, cur?.agent === req.agent ? cur?.effort : undefined),
      serviceTier: pick(req.serviceTier, cur?.agent === req.agent ? cur?.serviceTier : undefined),
      agentSessionId: cur?.agent === req.agent ? cur.agentSessionId : undefined,
      /* 12-16 同一家沿用原来钉的账号 (线程在那个目录里); 新建 / 换了家 = 钉宿主此刻的默认账号 */
      configDir: cur?.agent === req.agent ? cur.configDir : pickConfigDir(opts.accounts, req.agent),
      updatedAt: now,
    } as any);
    return { ok: true };
  });

  ipcMain.handle('orch:binding', (_e, sessionId: string) => bindings.get(sessionId) ?? null);

  ipcMain.handle('orch:bindings', () => bindings.list().map((b) => ({
    sessionId: b.sessionId, agent: b.agent, model: b.model, effort: b.effort, serviceTier: b.serviceTier,
    parentSessionId: b.parentSessionId, cwd: b.cwd, createdAt: b.createdAt,
  })));

  ipcMain.handle('orch:transcript', (_e, req: { sessionId: string; since?: number; zh?: boolean }) => {
    let b = req?.sessionId ? bindings.get(req.sessionId) : undefined;
    if (!b) return { items: [], mtime: 0, running: false, file: null };
    /* 新拉进来的 Codex: 第一句话发出去它才写记录 —— 每次来读时顺手认领 (启动后新建 · 目录对得上 · 没被别的进程认走) */
    if (!b.agentSessionId && b.agent === 'codex' && b.terminalAt) {
      const taken = new Set(bindings.list().map((x) => x.agentSessionId).filter(Boolean) as string[]);
      const id = findNewCodexThread(b.cwd, b.terminalAt, taken, b.configDir);
      if (id) { bindings.patch(b.sessionId, { agentSessionId: id }); b = bindings.get(b.sessionId)!; }
    }
    return readTranscript(b.agent, b.agentSessionId, b.cwd, { zh: req.zh, since: req.since, configDir: b.configDir });
  });

  /** 往主会话里再拉一家 (右卡页签): 建一条子会话绑定, 不建 Neox 会话 (侧栏不多条目) */
  /* fromSessionId: 把另一个任务的那一家 (同一个 CLI 会话) 拉到这个任务的右卡里接着用 —— 模型 / 档位 / 目录一并带过来 */
  ipcMain.handle('orch:attach', (_e, req: { parentSessionId: string; agent: AgentId; cwd?: string; fromSessionId?: string }) => {
    if (!req?.parentSessionId || !agentSpec(req.agent)) return { ok: false, error: '不认识的 Agent' };
    const parent = bindings.get(req.parentSessionId);
    const from = req.fromSessionId ? bindings.get(req.fromSessionId) : undefined;
    if (from && from.agent !== req.agent) return { ok: false, error: '不是同一家' };
    const now = Date.now();
    const sessionId = `${req.parentSessionId}~${req.agent}-${now.toString(36)}`;
    /* 12-16 拉同一个 CLI 会话过来 = 同一个账号; 新拉一家 = 钉默认账号 */
    const configDir = from ? from.configDir : pickConfigDir(opts.accounts, req.agent);
    bindings.set({
      sessionId, agent: req.agent, parentSessionId: req.parentSessionId,
      cwd: from?.cwd ?? req.cwd ?? parent?.cwd,
      ...(from ? { agentSessionId: from.agentSessionId, model: from.model, effort: from.effort, serviceTier: from.serviceTier } : {}),
      ...(configDir ? { configDir } : {}),
      createdAt: now, updatedAt: now,
    });
    return { ok: true, sessionId };
  });

  /** 从主会话里拿掉一家 (只删绑定; 对方 CLI 自己的会话记录不动) */
  ipcMain.handle('orch:detach', (_e, sessionId: string) => {
    const b = bindings.get(sessionId);
    if (!b?.parentSessionId) return { ok: false, error: '不是子会话' };
    bindings.remove(sessionId);
    return { ok: true };
  });

  /** 预热: 只对走后台进程的 (Codex app-server) 有意义; 一分钟内预热过就不再写文件 */
  ipcMain.handle('orch:warm', (_e, sessionId: string) => {
    const b = sessionId ? bindings.get(sessionId) : undefined;
    if (!b || agentSpec(b.agent)?.transport !== 'codex-app-server') return { ok: false };
    if (b.warmAt && Date.now() - b.warmAt < 60_000) return { ok: true };
    bindings.patch(sessionId, { warmAt: Date.now() });
    return { ok: true };
  });

  /** 主会话被删: 连同拉进来的各家一起忘掉 (Agent 线程见绑定没了会关掉后台进程; 对方 CLI 自己的会话记录不动) */
  ipcMain.handle('orch:forget', (_e, sessionIds: string[]) => {
    const gone = new Set(Array.isArray(sessionIds) ? sessionIds : []);
    let n = 0;
    for (const b of bindings.list()) {
      if (gone.has(b.sessionId) || (b.parentSessionId && gone.has(b.parentSessionId))) { bindings.remove(b.sessionId); n++; }
    }
    return { ok: true, removed: n };
  });

  /** 切到终端: 返回续上同一会话的命令; 标记 terminalAt, Agent 线程下一轮前会关掉自己的后台进程 */
  ipcMain.handle('orch:terminal', (_e, sessionId: string) => {
    const b = bindings.get(sessionId);
    if (!b) return { ok: false, error: '这个会话不是 Orch 会话' };
    const spec = agentSpec(b.agent);
    if (!spec) return { ok: false, error: '不认识的 Agent' };
    bindings.patch(sessionId, { terminalAt: Date.now() });
    return { ok: true, command: spec.terminalCommand(b.agentSessionId), cwd: b.cwd ?? null };
  });
}
