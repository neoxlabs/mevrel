/**
 * 外部 Agent 执行器
 *
 *   一次委派的完整生命周期都在这里: 探测 → 隔离 → 起进程 → 流式 → 收尾。
 *   插件只提供命令行映射表, 下面这些一条都不归它管:
 *
 *     · **隔离**   worktree, 默认开。外部 agent 和主 agent 同时改一个仓库 =
 *                  互相覆盖, 靠插件作者自觉是不行的
 *     · **流式**   走 shellUiCallbacks 那条现成的通道, 用户看到的是正常的进度卡,
 *                  不是一坨事后才出现的 shell 输出
 *     · **中断**   context.signal → SIGTERM, 宽限期后 SIGKILL
 *     · **超时**   到点当中断处理, 已产出的内容照样返回
 *     · **环境**   只给点名的变量 + 最小集, 不把整个 process.env 倒过去 ——
 *                  那里面有我们自己的密钥
 */

import { spawn, execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import type { ChildProcessByStdio } from 'node:child_process';
import type { Readable } from 'node:stream';

/* stdio 固定 ['ignore','pipe','pipe'] —— 我们不给外部 agent 喂 stdin:
 * 一个在等交互输入的子进程会挂到超时, 而 timeline 上什么都看不出来。 */
type PipedChild = ChildProcessByStdio<null, Readable, Readable>;
import * as path from 'node:path';
import {
  EXTERNAL_AGENT_DEFAULT_TIMEOUT_MS,
  type PluginExternalAgentDefinition,
} from '@mevrel/platform/shared/plugin-external-agent.js';
import { cliLogger } from '@mevrel/kernel/platform/cliLogger.js';
import { noteNetworkActivity } from '@mevrel/platform/platform/networkPolicy.js';
import { createStreamParser, type ParsedEvent } from './streamParsers.js';
import { buildAgentEnv, probeEndpoint, readDefaultModel, readEndpoint, resolveLaunch } from './launchEnv.js';
import { createFormatGuard, versionGate } from '../../director/capabilities.js';
import { vendorOfAgentId } from '../../director/vendors.js';
import { sanitizePrompt } from '@mevrel/platform/shared/piiFilter.js';
import { withResume } from '../../director/resume.js';
import { watchAwaitingInput } from './awaitingInput.js';
import { forgetLiveRun, recordLiveRun } from './liveRunRegistry.js';
import { startAcpSession, type AcpSession } from './acp/session.js';
import { createStderrReason } from './stderrReason.js';
import type { Writable } from 'node:stream';

export type DelegateOptions = {
  agent: PluginExternalAgentDefinition;
  pluginName: string;
  prompt: string;
  model?: string;
  workspaceRoot: string;
  /** 宿主给的 tool_use_id — 让流式事件的 toolId 跟 timeline 卡片对齐 */
  toolCallId?: string;
  signal?: AbortSignal;
  /** 每有一行进度就回调 (接 timeline) */
  onProgress?: (payload: {
    toolId: string;
    command: string;
    output: string;
    outputDelta?: string;
    elapsed: number;
    isComplete?: boolean;
    exitCode?: number;
  }) => void;
  /**
   * 把子进程登记进宿主的进程管理器 (服务面板 / pid / 停止按钮 / 日志)。
   *
   *   不接这个就会出现一个很怪的结果: 用 execute_shell 跑 codex 反而比用插件
   *   「集成得好」—— shell 那条路本来就登记, 服务面板里有卡、有 pid、能停;
   *   插件自己 spawn 就成了面板里看不见的孤儿进程。
   *
   *   由调用方注入而不是这里直接 import: plugins 层不该依赖 core 的 services 容器。
   */
  processTracker?: {
    register: (info: { pid: number; command: string; cwd: string; workspaceRoot: string; processRef?: unknown }) => void;
    appendOutput: (pid: number, text: string) => void;
    markCompleted: (pid: number, exitCode: number | null) => void;
  };
  /** worktree 钩子, 由调用方注入 (core 的 worktreeIsolation) */
  worktree?: {
    create: (workDir: string, agentId: string) => { path: string; branch: string } | null;
    cleanup: (info: any, workDir: string) => {
      hasChanges: boolean;
      changedFiles: string[];
      branch?: string;
      worktreePath?: string;
      commitError?: string;
    };
  };
  /**
   * 前台等待上限。到点还没跑完就**脱手转后台**: promise 立刻 resolve 一个
   * detached 结果, 子进程继续跑, 完成时走 onFinished。
   *
   *   为什么要有这个: 派一个真活出去动辄十几分钟, 同步等着等于把主对话冻住。
   *   但短任务 (跑个测试、改一个文件) 又该内联返回 —— 让用户为了 20 秒的活
   *   多绕一次「去后台看看」也是坏体验。所以是「先前台等一会, 超时才转后台」,
   *   跟内置 agent 工具的 auto_background_ms 同一套语义。
   */
  autoBackgroundMs?: number;
  /** 转后台之后, 真正结束时回调 (只在 detached 之后触发) */
  onFinished?: (result: DelegateResult) => void;
  /** 便于测试注入 */
  spawnImpl?: typeof spawn;
  onEvent?: (ev: ParsedEvent) => void;
  onRawLine?: (line: string, at: number) => void;
  networkGate?: () => Promise<string | null>;
  /**
   * 续上上一轮 (E-02): id = 它自己报的会话 id (Codex thread_id / Claude session_id …);
   * worktree = 上一轮留下的副本, 还在就回到那里接着改。
   */
  resume?: { id?: string; worktree?: { path: string; branch: string } };
  /**
   * 停在交互提示上 (V-18): 很久没输出且末行像在问人 → 末行原文; 又有输出 → null。
   * 由调用方接到主线 (团队成员路径), 不传 = 不盯。见 awaitingInput.ts。
   */
  onAwaitingInput?: (prompt: string | null) => void;
  /** 测试用: 多久没输出算停住 (默认 AWAITING_INPUT_IDLE_MS) */
  awaitingInputIdleMs?: number;
};

export type DelegateResult = {
  ok: boolean;
  /** true = 前台等待超时已转后台, 这不是最终结果 */
  detached?: boolean;
  /** 外部 agent 的正文输出 */
  text: string;
  /** 最后一步工具之后它说的话 (交付汇报); 看板卡片用 */
  lastWords?: string;
  exitCode: number | null;
  /** 被中断 / 超时 */
  aborted?: boolean;
  timedOut?: boolean;
  /** 隔离产物 */
  /** repo = 开副本的那个仓库 (可能不是会话目录, 见 isolationRoot); 合并要在它里面做 */
  worktree?: { path: string; branch: string; changedFiles: string[]; repo?: string; commitError?: string };
  /** 观察到的工具调用统计 */
  toolCounts: Record<string, number>;
  error?: string;
  elapsedMs: number;
  /** 探测到的 CLI 版本 (`--version` 第一行) */
  cliVersion?: string;
  formatChanged?: boolean;
  /** 它这一轮的会话 id (下次续上用) */
  resumeId?: string;
};

/** SIGTERM 之后给的收尾时间, 到点 SIGKILL */
const KILL_GRACE_MS = 5_000;
/** 用户点停: SIGTERM 后 1.5 秒还在就 SIGKILL */
const USER_STOP_GRACE_MS = 1_500;
/** ACP: 点停先发 session/cancel, 等它这么久再杀 (总共仍在 2 秒内); 一轮答完关 stdin 后这么久还不退就停 */
const ACP_CANCEL_WAIT_MS = 400;
const ACP_EXIT_GRACE_MS = 2_000;

/**
 * D-09: 外部 Agent 吐出来的东西先抹密钥 / 私钥 / 证件号再进时间线、进程日志、交回给统筹模型 ——
 * 它 cat 了一下 .env、打印了环境变量, 不能原样落进会话库和截图里。跟「发送前抹掉密码和密钥」同一套规则。
 */
export function redactSecrets(s: string): string {
  if (!s) return s;
  try { return sanitizePrompt(s).output; } catch { return s; }
}
function redactArgs(v: unknown): unknown {
  if (typeof v === 'string') return redactSecrets(v);
  if (Array.isArray(v)) return v.map(redactArgs);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, redactArgs(x)]));
  return v;
}
export function redactEvent(ev: ParsedEvent): ParsedEvent {
  const out: ParsedEvent = { ...ev };
  if (ev.text) out.text = redactSecrets(ev.text);
  if (ev.line) out.line = redactSecrets(ev.line);
  if (ev.error) out.error = redactSecrets(ev.error);
  if (ev.step) {
    out.step = { ...ev.step };
    if (typeof ev.step.output === 'string') out.step.output = redactSecrets(ev.step.output);
    if (ev.step.args !== undefined) out.step.args = redactArgs(ev.step.args) as typeof ev.step.args;
  }
  return out;
}
/** 单次委派回给模型的正文上限 — 再多也是噪音, 而且会撑爆上下文 */
const MAX_TEXT_CHARS = 60_000;
/** 一行最多攒这么多还没换行就强行切 (防一行几十 MB 的 JSON 把内存 / 界面拖死) */
const MAX_LINE_CHARS = 4_000_000;
/** CSI / OSC 控制序列 (颜色、光标、进度条、超链接) */
// eslint-disable-next-line no-control-regex
const ANSI_RE = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g;

/** 杀进程树: POSIX 上它是进程组长 (spawn detached), 发给 -pid; Windows 用 taskkill /T。都不行再退回只杀它自己 */
function killTree(child: { pid?: number; kill: (sig?: NodeJS.Signals) => boolean }, sig: NodeJS.Signals, wholeTree: boolean): void {
  const pid = child.pid;
  /* wholeTree 只在真 spawn 出来的进程上开: 测试里的假进程 pid 是编的, 往 -pid 发信号会打到机器上别的进程组 */
  if (pid && wholeTree) {
    try {
      if (process.platform === 'win32') {
        spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on('error', () => { /* 没有 taskkill */ });
        return;
      }
      process.kill(-pid, sig);
      return;
    } catch { /* 组已经没了 / 不是组长 (测试里的假进程) */ }
  }
  try { child.kill(sig); } catch { /* gone */ }
}

/* 正在跑的外部成员 —— 应用退出时一起停 (成员路径不进服务面板, processManager.killAllTracked 管不到它们) */
const liveChildren = new Set<() => void>();
function trackLiveChild(stop: () => void): () => void {
  liveChildren.add(stop);
  return () => { liveChildren.delete(stop); };
}

/** 应用退出时调用: 停掉所有还在跑的外部 Agent (连同它们起的子进程) */
export function stopAllExternalAgentRuns(): number {
  const n = liveChildren.size;
  for (const stop of [...liveChildren]) { try { stop(); } catch { /* 继续停别的 */ } }
  liveChildren.clear();
  return n;
}

/**
 * 探测外部 CLI 装没装。
 *
 *   结果缓存在进程内: 每次委派都 spawn 一次 `--version` 是白白多一次进程启动,
 *   而用户在一次会话里装上/卸掉一个 CLI 的概率极低。
 */
const detectCache = new Map<string, { ok: boolean; version?: string; reason?: string; at: number }>();
const DETECT_TTL_MS = 5 * 60 * 1000;
/* 没装 / 探测超时只记 20 秒: 用户刚装好、刚登录, 或者启动时机器忙 8 秒没回 —— 不能整整 5 分钟都当没装 */
const DETECT_MISS_TTL_MS = 20 * 1000;

export async function detectExternalAgent(
  agent: PluginExternalAgentDefinition,
  spawnImpl: typeof spawn = spawn,
): Promise<{ ok: boolean; version?: string; reason?: string }> {
  const cached = detectCache.get(agent.id);
  if (cached && Date.now() - cached.at < (cached.ok ? DETECT_TTL_MS : DETECT_MISS_TTL_MS)) {
    return { ok: cached.ok, version: cached.version, reason: cached.reason };
  }

  /* 用跟真跑一样的环境和启动方式探测 —— 否则 dsh 这种「默认 node 太旧」的会被判成没装,
   * 或者反过来: 探测用了新 node 判成装好, 真跑却用旧 node 静默退出 */
  const env = buildAgentEnv(agent);
  const launch = resolveLaunch(agent, env);
  if (!launch.ok) {
    detectCache.set(agent.id, { ok: false, reason: launch.reason, at: Date.now() });
    return { ok: false, reason: launch.reason };
  }

  const probe = (limitMs: number) => new Promise<{ ok: boolean; version?: string; timedOut?: boolean }>(resolve => {
    let child: PipedChild;
    try {
      child = spawnImpl(launch.file, [...launch.prefixArgs, ...agent.detect.args], {
        stdio: ['ignore', 'pipe', 'pipe'],
        env,
        shell: false,
      }) as unknown as PipedChild;
    } catch {
      resolve({ ok: false });
      return;
    }

    let out = '';
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; try { child.kill('SIGKILL'); } catch { /* gone */ } }, limitMs);
    child.stdout?.on('data', (d: Buffer) => { out += d.toString(); });
    child.stderr?.on('data', (d: Buffer) => { out += d.toString(); });
    child.on('error', () => { clearTimeout(timer); resolve({ ok: false }); });
    child.on('close', code => {
      clearTimeout(timer);
      const version = out.trim().split('\n')[0]?.slice(0, 80);
      resolve({ ok: code === 0 && !!version, version, timedOut });
    });
  });
  /* 11-28: 启动时十来家一起探, ZCode 那个 15MB 的 cjs 8 秒没回就被判成「没装、去下载」, 列表一直挂着 ——
   * 文件在、只是超时的, 当场再给一次 (20 秒), 不拿超时当没装 */
  let result = await probe(8000);
  if (!result.ok && result.timedOut) result = await probe(20_000);

  /* 版本闸 (A-24): 已知太旧、输出格式对不上的版本直接说升级, 不起进程去乱解析 */
  let final: { ok: boolean; version?: string; reason?: string } = { ok: result.ok, version: result.version };
  const vendor = vendorOfAgentId(agent.id);
  if (result.ok && vendor) {
    const gate = versionGate(vendor, result.version);
    if (!gate.ok) final = { ok: false, version: result.version, reason: gate.message };
  }

  detectCache.set(agent.id, { ...final, at: Date.now() });
  return final;
}

export function __resetDetectCache(): void {
  detectCache.clear();
}

/** 忘掉一家的探测结果 (升级完要重新读版本号) */
export function forgetDetect(id: string): void {
  detectCache.delete(id);
}

export function withAgyWorkspaceWrites(agentId: string, args: string[], prompt: string, workdir: string): string[] {
  if (agentId !== 'antigravity') return args;
  const mode = args[args.indexOf('--mode') + 1];
  if (args.includes('--dangerously-skip-permissions') || mode === 'plan' || args.includes('--settings')) return args;
  if (mode !== 'auto' && mode !== 'accept-edits') return args;
  const settings = JSON.stringify({ permissions: { allow: [`write_file(${workdir.replace(/\/+$/, '')}/**)`] } });
  let at = args.indexOf(prompt);
  if (at < 0) return [...args, '--settings', settings];
  if (at > 0 && args[at - 1] === '-p') at -= 1;
  return [...args.slice(0, at), '--settings', settings, ...args.slice(at)];
}

/** 认 --add-dir 的家 (agy 1.5.17 / Codex 0.144 `exec` 的 --help 里都有) */
const ADD_DIR_FLAG: Record<string, string> = { antigravity: '--add-dir', codex: '--add-dir' };

/**
 * 隔离副本 (git worktree) 里跑沙箱档时, 把主仓库的 git 目录加进可访问范围, 插在任务书前面
 * (agy 的任务书是 `-p` 的值, 插在 `-p` 之前)。拿不到 git 目录 / 这家不认 --add-dir 就原样返回。
 */
export function withGitDirAccess(
  agentId: string, args: string[], prompt: string, workdir: string,
  gitCommonDir: (dir: string) => string | null = (dir) => {
    try {
      const out = execFileSync('git', ['-C', dir, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
      return out || null;
    } catch { return null; }
  },
): string[] {
  const flag = ADD_DIR_FLAG[agentId];
  if (!flag) return args;
  const gitDir = gitCommonDir(workdir);
  /* 副本自己目录下的 .git (不是 worktree) 本来就在范围里, 不用加 */
  if (!gitDir || path.resolve(gitDir).startsWith(path.resolve(workdir) + path.sep)) return args;
  let at = args.indexOf(prompt);
  if (at < 0) return [...args, flag, gitDir];
  if (at > 0 && args[at - 1] === '-p') at -= 1;
  return [...args.slice(0, at), flag, gitDir, ...args.slice(at)];
}

/**
 * 建 argv。
 *
 *   占位符只整串替换 —— 校验器已经保证了这一点, 这里再依赖一次那个前提:
 *   `{{model}}` 没给值时**整条参数被丢掉**, 不是替换成空串。
 *   `--model ""` 在多数 CLI 上是非法值而不是「没传」。
 */
export function buildArgs(
  template: string[],
  scope: { prompt: string; model?: string; workdir: string },
): string[] {
  const out: string[] = [];
  for (const raw of template) {
    const m = /^\{\{\s*([a-zA-Z0-9_]+)\s*\}\}$/.exec(raw);
    if (!m) { out.push(raw); continue; }

    const key = m[1] as 'prompt' | 'model' | 'workdir';
    const value = scope[key];
    if (value === undefined || value === '') {
      /* 丢掉占位符本身, 同时丢掉紧邻它的前一个 flag ——
       * `['--model', '{{model}}']` 少了值就必须整对消失 */
      const prev = out[out.length - 1];
      if (prev !== undefined && prev.startsWith('-')) out.pop();
      continue;
    }
    out.push(value);
  }
  return out;
}

/** 这个目录所在 git 仓库的根; 不在仓库里返回 null */
function gitTopLevel(dir: string): string | null {
  try {
    const out = execFileSync('git', ['-C', dir, 'rev-parse', '--show-toplevel'], { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    return out || null;
  } catch { return null; }
}

/**
 * 外部 Agent 在哪个仓库上开隔离副本: 会话目录是仓库就用它; 否则用任务书里第一个落在 git 仓库里的绝对路径。
 * 都没有就原样返回 (runner 会说「不是 git 仓库, 不隔离」)。
 */
export function isolationRoot(workspaceRoot: string, prompt: string): string {
  const own = gitTopLevel(workspaceRoot);
  if (own) return own;
  const home = os.homedir();
  const seen = new Set<string>();
  for (const m of prompt.matchAll(/(?:^|[\s`'"(（：:，,])((?:~|\/)[^\s`'"()（）：，,;；。]+)/g)) {
    let p = m[1].replace(/[.。]+$/, '');
    if (p.startsWith('~')) p = path.join(home, p.slice(1));
    for (let dir = p; dir && dir !== '/' && !seen.has(dir); dir = path.dirname(dir)) {
      seen.add(dir);
      if (!fs.existsSync(dir)) continue;
      const top = gitTopLevel(fs.statSync(dir).isDirectory() ? dir : path.dirname(dir));
      if (top) return top;
      break;
    }
  }
  return workspaceRoot;
}

/** 任务书里出现的仓库路径 (含 macOS 的 /private 前缀和 realpath 两种写法) → 副本路径 */
export function rewriteRepoPaths(prompt: string, repoRoot: string, copyRoot: string): string {
  const forms = new Set<string>([repoRoot]);
  try { forms.add(fs.realpathSync(repoRoot)); } catch { /* 不存在就只换原样 */ }
  for (const f of [...forms]) {
    if (f.startsWith('/private/')) forms.add(f.slice('/private'.length));
    else forms.add(`/private${f}`);
  }
  let out = prompt;
  /* 长的先换: /private/tmp/x 不能被 /tmp/x 先换掉一半 */
  /* 只换整段路径: …/demo/Project 不能把兄弟目录 …/demo/ProjectCloud 换成「副本Cloud」 */
  for (const f of [...forms].sort((a, b) => b.length - a.length)) {
    const esc = f.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    out = out.replace(new RegExp(`${esc}(?=$|[\\s/\\\\'"\`)\\]}>,;:，。；：）」』]|\\.(?:\\s|$))`, 'g'), () => copyRoot);
  }
  return out;
}

export async function delegateToExternalAgent(opts: DelegateOptions): Promise<DelegateResult> {
  const {
    agent, pluginName, prompt, model, workspaceRoot,
    toolCallId, signal, onProgress, worktree,
    spawnImpl = spawn,
  } = opts;

  const startedAt = Date.now();
  const toolCounts: Record<string, number> = {};
  const toolId = toolCallId || `extagent_${agent.id}_${startedAt}`;
  const timeoutMs = agent.timeoutMs ?? EXTERNAL_AGENT_DEFAULT_TIMEOUT_MS;

  // ── 1. 探测 ──────────────────────────────────────────────────────────
  const detected = await detectExternalAgent(agent, spawnImpl);
  if (!detected.ok) {
    return {
      ok: false,
      text: '',
      exitCode: null,
      toolCounts,
      elapsedMs: Date.now() - startedAt,
      error: detected.reason
        ?? `未检测到 \`${agent.command}\`。${agent.detect.installHint.zh ?? agent.detect.installHint.en}`,
    };
  }

  /* 起得来吗 / 接口通吗 —— 必须在建 worktree **之前**判, 否则提前返回会留下一个没人清理的 worktree */
  const launch = resolveLaunch(agent, buildAgentEnv(agent));
  if (!launch.ok) {
    return { ok: false, text: '', exitCode: null, toolCounts, elapsedMs: Date.now() - startedAt, error: launch.reason };
  }
  /* 它配置的接口确定连不上就不起进程 (cline 连不上时一行不吐, 62 秒才报错) */
  const endpoint = readEndpoint(agent);
  const unreachable = endpoint ? await probeEndpoint(endpoint, buildAgentEnv(agent)) : null;
  if (unreachable) {
    return {
      ok: false, text: '', exitCode: null, toolCounts, elapsedMs: Date.now() - startedAt,
      error: `${unreachable}。改 ${agent.endpointFrom!.file} 里的地址，或先把那个服务开起来。`,
    };
  }
  /* 不在常用网络: 订阅账号换出口容易被平台风控, 先问用户 (同样要在建 worktree 之前) */
  const gateMsg = opts.networkGate ? await opts.networkGate().catch(() => null) : null;
  if (gateMsg) {
    return { ok: false, text: '', exitCode: null, toolCounts, elapsedMs: Date.now() - startedAt, error: gateMsg };
  }

  // ── 2. 隔离 ──────────────────────────────────────────────────────────
  const wantsWorktree = (agent.isolation ?? 'worktree') === 'worktree';
  let worktreeInfo: any = null;
  const isoRoot = wantsWorktree ? isolationRoot(workspaceRoot, prompt) : workspaceRoot;
  let workdir = isoRoot;
  let taskPrompt = prompt;

  /* 续上 (E-02): 上一轮的副本还在就回到同一个副本里接着改 —— 新开一个会丢掉它上一轮没合的改动 */
  const prevWt = opts.resume?.worktree;
  if (wantsWorktree && worktree && prevWt?.path && fs.existsSync(path.join(prevWt.path, '.git'))) {
    let baseCommit = '';
    try { baseCommit = execFileSync('git', ['-C', isoRoot, 'merge-base', 'HEAD', prevWt.branch], { encoding: 'utf8', timeout: 5000 }).trim(); } catch { /* 找不到起点: 只按未提交的算改动 */ }
    worktreeInfo = { path: prevWt.path, branch: prevWt.branch, baseCommit, createdAt: Date.now(), agentId: `ext-${agent.id}` };
    workdir = prevWt.path;
    taskPrompt = rewriteRepoPaths(prompt, isoRoot, workdir);
  } else if (wantsWorktree && worktree) {
    worktreeInfo = worktree.create(isoRoot, `ext-${agent.id}`);
    if (worktreeInfo?.path) {
      workdir = worktreeInfo.path;
      /* 任务书里的仓库绝对路径换成副本路径, 否则它照着原路径改, 隔离形同虚设 */
      taskPrompt = rewriteRepoPaths(prompt, isoRoot, workdir);
    } else if (gitTopLevel(isoRoot)) {
      /* 是仓库却开不出副本 (还没有任何提交 / 上级目录只读 / 分支名冲突…): 不能退回去直接在用户的仓库里
       * --full-auto 地改 —— 工具说明承诺过「当前工作区一个字都不会改」。不派, 原因说清楚。 */
      const unborn = (() => { try { execFileSync('git', ['-C', isoRoot, 'rev-parse', '--verify', 'HEAD'], { stdio: 'ignore', timeout: 3000 }); return false; } catch { return true; } })();
      return {
        ok: false, text: '', exitCode: null, toolCounts, elapsedMs: Date.now() - startedAt,
        error: unborn
          ? `${path.basename(isoRoot)} 还没有任何提交，开不出隔离副本。先提交一次（git commit）再派给 ${agent.command}。`
          : `没能在 ${path.basename(isoRoot)} 旁边开出隔离副本（git worktree），为了不直接改你的仓库，这次没派出去。`,
      };
    } else {
      /* 不是 git 仓库 —— 说明白, 别让用户以为隔离生效了 */
      cliLogger.warn(
        'EXT_AGENT',
        `[${pluginName}] ${agent.id}: workspace is not a git repo, running without isolation`,
      );
    }
  }

  const env = buildAgentEnv(agent, workdir);
  /* 调用方没点名模型时, 用 CLI 配置里用户自己写的 (droid: 自定义模型不需要登录 Factory) */
  const effectiveModel = model || agent.defaultModel || readDefaultModel(agent);
  const baseArgs = buildArgs(agent.argsTemplate, { prompt: taskPrompt, model: effectiveModel, workdir });
  /* 续上它自己的会话; 这家不支持就照常新起 (调用方的任务书得自足) */
  const resumedArgs = (opts.resume?.id && withResume(agent.id, baseArgs, opts.resume.id)) || baseArgs;
  const args = worktreeInfo
    ? withAgyWorkspaceWrites(agent.id, withGitDirAccess(agent.id, resumedArgs, taskPrompt, workdir), taskPrompt, workdir)
    : resumedArgs;
  const commandLine = `${agent.command} ${args.map(a => (a.length > 60 ? `${a.slice(0, 57)}…` : a)).join(' ')}`;

  cliLogger.info('EXT_AGENT', `[${pluginName}] ${agent.id} → ${path.basename(workdir)} (${args.length} args${launch.note ? `, ${launch.note}` : ''}${effectiveModel && !model ? `, model=${effectiveModel}` : ''})`);

  // ── 3. 跑 ────────────────────────────────────────────────────────────
  const parser = createStreamParser(agent.streamFormat);
  /* ACP (V-02): 任务书不在 argv 里, 走 stdin 上的 session/prompt; stdout 每行交给 ACP 会话 (它要回请求) */
  const isAcp = agent.streamFormat === 'acp';
  let acp: AcpSession | null = null;
  /* 一串 JSON 一条都没认出来 = 它换了输出格式 (A-24); 纯文本格式不适用 */
  const formatGuard = createFormatGuard();
  let display = '';
  let text = '';
  let lastWords = '';
  let stderrTail = '';
  const stderrReason = createStderrReason();
  let aborted = false;
  let timedOut = false;
  /* 被外部信号杀掉 (用户从服务面板点了停止) —— 跟「进程没起来」是两回事,
   * 报错文案不能混, 否则用户自己点的停止会显示成一句莫名其妙的失败 */
  let killedSignal: string | null = null;
  let sawDone = false;
  let resumeId: string | undefined;
  let streamError: string | undefined;
  let fatalStopped = false;

  const emit = (delta: string, complete?: boolean, exitCode?: number) => {
    onProgress?.({
      toolId,
      command: commandLine,
      output: display,
      outputDelta: delta || undefined,
      elapsed: Math.round((Date.now() - startedAt) / 1000),
      isComplete: complete,
      exitCode,
    });
  };

  const runPromise = new Promise<number | null>(resolve => {
    let child: PipedChild;
    try {
      /* 设置 →「网络活动」: 这类连接由外部工具自己发起, 记它的命令名 */
      noteNetworkActivity('external-agent', agent.command);
      child = spawnImpl(launch.file, [...launch.prefixArgs, ...args], {
        cwd: workdir,
        env,
        stdio: [isAcp ? 'pipe' : 'ignore', 'pipe', 'pipe'],
        /* 绝不过 shell —— prompt 里有什么字符都只是内容 */
        shell: false,
        /* 自成进程组, 停的时候能连孙进程一起杀 (见 killTree) */
        detached: process.platform !== 'win32' && spawnImpl === spawn,
      }) as unknown as PipedChild;
    } catch (err: any) {
      streamError = err?.message ?? 'spawn failed';
      resolve(null);
      return;
    }

    /* 落盘登记 (V-13): 崩溃 / 强杀 / 更新退出超时后, 下次启动按这个把孤儿停掉 */
    if (child.pid && spawnImpl === spawn) recordLiveRun({ pid: child.pid, command: launch.file });

    /* 登记进服务面板 —— 跟 execute_shell 后台跑的进程同一个货架 */
    if (child.pid) {
      try {
        opts.processTracker?.register({
          pid: child.pid,
          command: commandLine,
          cwd: workdir,
          workspaceRoot,
          processRef: child,
        });
      } catch { /* 面板登记失败不该拖垮真正的委派 */ }
    }

    /* 停在交互提示上 (V-18): stdout / stderr 都喂, 很久没动静且末行像在问人 → 告诉调用方挂到主线 */
    const onAwaitingInput = opts.onAwaitingInput;
    const awaiting = onAwaitingInput
      ? watchAwaitingInput({ onChange: (p) => onAwaitingInput(p === null ? null : redactSecrets(p)), idleMs: opts.awaitingInputIdleMs })
      : null;

    let settled = false;
    const finish = (code: number | null) => {
      if (child.pid) {
        try { opts.processTracker?.markCompleted(child.pid, code); } catch { /* 同上 */ }
        if (spawnImpl === spawn) forgetLiveRun(child.pid);
      }
      if (settled) return;
      settled = true;
      awaiting?.stop();
      unregisterLive();
      clearTimeout(timeoutTimer);
      signal?.removeEventListener('abort', onAbort);
      resolve(code);
    };

    /* SIGTERM 给收尾机会 (外部 agent 通常要落盘/关会话), 到点再 SIGKILL。
     * 杀整棵树 (BACKLOG A12): 它起的 dev server / 测试 watcher 是孙进程, 只杀直接子进程会全变孤儿 ——
     * POSIX 上子进程自成一个进程组 (detached), 往 -pid 发; Windows 用 taskkill /T */
    const wholeTree = spawnImpl === spawn;
    const hardKill = () => killTree(child, 'SIGKILL', wholeTree);
    const stop = (graceMs = KILL_GRACE_MS) => {
      killTree(child, 'SIGTERM', wholeTree);
      setTimeout(hardKill, graceMs).unref?.();
    };
    const unregisterLive = trackLiveChild(() => stop());

    /* ACP: 一轮答完 (或握手失败 / 取消后回了) 关 stdin, 它读到 EOF 自己退; 到点还在就按超时那套停 */
    if (isAcp) {
      acp = startAcpSession((child as unknown as { stdin?: Writable }).stdin, {
        cwd: workdir,
        prompt: taskPrompt,
        onTurnEnd: () => {
          acp?.close();
          setTimeout(() => { if (!settled) stop(); }, ACP_EXIT_GRACE_MS).unref?.();
        },
      });
    }

    /* 用户点停 (V-15): 2 秒内必须真停 —— 竞品「点了停不下来」是头号抱怨; 超时 / 退出清理才给 5 秒收尾。
     * ACP 先发 session/cancel 给它收尾的机会, 稍等再杀 (仍在 2 秒内) */
    const onAbort = () => {
      aborted = true;
      if (acp?.cancel()) setTimeout(() => { if (!settled) stop(USER_STOP_GRACE_MS); }, ACP_CANCEL_WAIT_MS).unref?.();
      else stop(USER_STOP_GRACE_MS);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) onAbort();

    const timeoutTimer = setTimeout(() => { timedOut = true; acp?.cancel(); stop(); }, timeoutMs);
    timeoutTimer.unref?.();

    /* 按 utf8 流式解码: 一个汉字的三个字节被切在两块里时, 各自 toString 会变成「修���了」 */
    child.stdout.setEncoding?.('utf8');
    child.stderr.setEncoding?.('utf8');

    let buffer = '';
    let skippingLongLine = false;
    const onLine = (rawLine: string) => {
        /* 颜色 / 光标控制码剥掉再解析 (BACKLOG A10), 时间线不出乱码 */
        const line = rawLine.includes('\x1b') ? rawLine.replace(ANSI_RE, '') : rawLine;
        if (!line.trim()) return;

        if (child.pid) {
          /* 服务面板的日志要的是原始行, 不是我解析后的摘要 —— 用户点开面板就是想看
           * 外部 agent 到底吐了什么 (密钥 / 证件号照样抹掉, D-09) */
          try { opts.processTracker?.appendOutput(child.pid, `${redactSecrets(line)}\n`); } catch { /* ignore */ }
        }
        /* 记账只取用量数字, 拿原样的行 (抹过的 JSON 可能解析不了) */
        if (opts.onRawLine) { try { opts.onRawLine(line, Date.now()); } catch { /* 记账出错不影响读输出 */ } }
        const events = (acp ?? parser).feed(line).map(redactEvent);
        formatGuard.note(
          line.trimStart().startsWith('{'),
          events.some((e) => !!(e.text || e.step || e.usage || e.done || e.error || e.resumeId || e.toolName || e.line)),
        );
        for (const ev of events) {
          /* 团队成员要结构化的一步 / 用量 / 会话 id —— 原样交出去 (onEvent 只有成员路径会传) */
          if (opts.onEvent) { try { opts.onEvent(ev); } catch { /* 下游出错不影响读输出 */ } }
          if (ev.toolName) toolCounts[ev.toolName] = (toolCounts[ev.toolName] ?? 0) + 1;
          if (ev.text) {
            text = ev.replacesText ? ev.text : text + ev.text;
            lastWords = ev.replacesText ? ev.text : lastWords + ev.text;
          }
          /* 最后一步工具之后说的话 = 它的交付汇报 (看板卡片放这句, 不放开工时那句「I'll start by…」) */
          if (ev.step) lastWords = '';
          if (ev.done) sawDone = true;
          if (ev.resumeId) resumeId = ev.resumeId;
          if (ev.recovered && !fatalStopped) streamError = undefined;
          if (ev.error) streamError = ev.error;
          /* 额度 / 鉴权这类重试不会好的错误: 立刻停, 原因原样交回 (不等它重连满 5 轮) */
          if (ev.fatal && !fatalStopped) {
            fatalStopped = true;
            streamError = ev.error?.replace(/^Reconnecting\.\.\.\s*\d+\/\d+\s*\(?/, '').replace(/\)$/, '') || streamError;
            stop();
          }
          if (ev.line) {
            const delta = `${ev.line}\n`;
            display += delta;
            emit(delta);
          }
        }
    };
    child.stdout.on('data', (chunk: Buffer | string) => {
      const piece = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      awaiting?.note(piece);
      buffer += piece;
      let idx: number;
      while ((idx = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 1);
        /* 超长行的尾巴: 半截 JSON 解析不了, 当文本倒到界面上更糟 —— 整行略过 */
        if (skippingLongLine) { skippingLongLine = false; continue; }
        onLine(line);
      }
      /* 一行几 MB 还没换行 (BACKLOG A11): 不无限攒, 这一行略过、留一句话 */
      if (buffer.length > MAX_LINE_CHARS) {
        buffer = '';
        if (!skippingLongLine) { skippingLongLine = true; display += '· (一行输出过长, 已略过)\n'; emit('· (一行输出过长, 已略过)\n'); }
      }
    });
    /* 最后一行没带换行符也要解析 —— 不然「error: 403 insufficient quota」这种结尾一句被丢掉, 退出码 0 就记成做成了 */
    child.stdout.on('end', () => { const rest = buffer; buffer = ''; if (rest.trim() && !skippingLongLine) onLine(rest); });

    child.stderr.on('data', (chunk: Buffer | string) => {
      /* stderr 大多是进度噪音, 只留尾巴用于失败时解释原因 */
      const text = redactSecrets(typeof chunk === 'string' ? chunk : chunk.toString('utf8'));
      awaiting?.note(text);
      stderrTail = (stderrTail + text).slice(-2000);
      stderrReason.feed(text);
      if (child.pid) {
        try { opts.processTracker?.appendOutput(child.pid, text); } catch { /* ignore */ }
      }
    });

    child.on('error', (err: any) => {
      streamError = err?.message ?? 'process error';
      finish(null);
    });
    child.on('close', (code, signal) => {
      if (signal && !aborted && !timedOut) killedSignal = String(signal);
      finish(code);
    });
  });

  // ── 4. 收尾 ──────────────────────────────────────────────────────────
  const finalize = (exitCode: number | null): DelegateResult => {
    let worktreeResult: DelegateResult['worktree'];
    if (worktreeInfo && worktree) {
      const cleaned = worktree.cleanup(worktreeInfo, isoRoot);
      if (cleaned.hasChanges) {
        worktreeResult = {
          path: cleaned.worktreePath ?? worktreeInfo.path,
          branch: cleaned.branch ?? worktreeInfo.branch,
          changedFiles: cleaned.changedFiles,
          repo: isoRoot,
          ...(cleaned.commitError ? { commitError: cleaned.commitError } : {}),
        };
      }
    }

    /* sawDone: 结构化事件明确说了「完成」。有些 CLI 完成后退出码非 0 (例如带
     * 警告), 有了这个信号就不必把它误判成失败。 */
    const formatChanged = agent.streamFormat !== 'text' && !isAcp ? formatGuard.verdict(agent.command, detected.version) : null;
    /* ACP 只认 prompt 的回包: 没答完就退出 (哪怕退出码 0) 不算做完 */
    if (isAcp && !sawDone && !streamError && !aborted && !timedOut && exitCode !== null) {
      streamError = `${agent.command} 没答完就退出了 (退出码 ${exitCode})${stderrTail ? `: ${stderrReason.reason(stderrTail)}` : ''}`;
    }
    const ok = !formatChanged && !aborted && !timedOut && !streamError && (isAcp ? sawDone : (exitCode === 0 || sawDone));
    /* 模型是宿主从 CLI 配置里替用户挑的 —— 失败时得说出来, 用户才知道去哪改 */
    if (!ok && streamError && effectiveModel && !model && agent.defaultModelFrom) {
      streamError += `（用的模型 ${effectiveModel} 取自 ${agent.defaultModelFrom.file}；换一个可用的自定义模型，或派活时点名模型）`;
    }
    emit('', true, exitCode ?? undefined);

    let finalText = text;
    if (finalText.length > MAX_TEXT_CHARS) {
      finalText = `${finalText.slice(0, MAX_TEXT_CHARS)}\n…(输出已截断)`;
    }
    /* 结构化事件一条没认出来时, 至少把展示流当正文 —— 总比返回空好 */
    if (!finalText.trim() && display.trim()) finalText = display;

    return {
      ok,
      text: finalText,
      ...(lastWords.trim() ? { lastWords: lastWords.trim().slice(0, 2000) } : {}),
      exitCode,
      aborted: aborted || undefined,
      timedOut: timedOut || undefined,
      worktree: worktreeResult,
      toolCounts,
      elapsedMs: Date.now() - startedAt,
      ...(detected.version ? { cliVersion: detected.version } : {}),
      ...(formatChanged ? { formatChanged: true } : {}),
      ...(resumeId ? { resumeId } : {}),
      error: ok
        ? undefined
        : formatChanged
        ?? streamError
          ?? (timedOut ? `超过 ${Math.round(timeoutMs / 60000)} 分钟上限, 已中止`
            : aborted ? '已被中断'
              : killedSignal ? `已被停止 (${killedSignal}) —— 从服务面板或外部终止`
                : exitCode === null ? '进程未能启动'
                : `退出码 ${exitCode}${stderrTail ? `: ${stderrReason.reason(stderrTail)}` : ''}`),
    };
  };

  /* 前台等一会儿; 到点还没完就脱手转后台 —— 子进程继续跑, 完成时走 onFinished。
   * 见 DelegateOptions.autoBackgroundMs 的说明。 */
  const autoBg = opts.autoBackgroundMs ?? 0;
  if (autoBg > 0) {
    let detached = false;
    const finished = runPromise.then(code => {
      const result = finalize(code);
      if (detached) opts.onFinished?.(result);
      return result;
    });

    const raced = await Promise.race([
      finished,
      new Promise<'timeout'>(r => { setTimeout(() => r('timeout'), autoBg).unref?.(); }),
    ]);

    if (raced !== 'timeout') return raced;

    detached = true;
    cliLogger.info('EXT_AGENT', `[${pluginName}] ${agent.id} 转入后台 (前台等待 ${autoBg}ms 未完成)`);
    return {
      ok: true,
      detached: true,
      text: '',
      exitCode: null,
      toolCounts,
      elapsedMs: Date.now() - startedAt,
    };
  }

  return finalize(await runPromise);

}
