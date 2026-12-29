
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { HubAgentId } from './catalog.js';
import { readTopLevelToml } from '../director/settingsProxy.js';

export type PermissionTier = 'readonly' | 'workspace' | 'full';
export const PERMISSION_TIERS: readonly PermissionTier[] = ['readonly', 'workspace', 'full'];
const RANK: Record<PermissionTier, number> = { readonly: 0, workspace: 1, full: 2 };
const lower = (a: PermissionTier, b?: PermissionTier): PermissionTier => (b && RANK[b] < RANK[a] ? b : a);

export function isPermissionTier(v: unknown): v is PermissionTier {
  return v === 'readonly' || v === 'workspace' || v === 'full';
}

/**
 * 会话审批模式 → 档位。
 *   manual (每步都问) 也是工作区档: 派活这一步本身已经问过用户 (「让它读写隔离副本中的文件」), 外部 CLI 非交互跑
 *   没法再逐条问; 副本外的事照样被拦。dangerous = 用户显式选了都不问 → 全自动。计划模式下一律只读。
 */
export function tierFromSession(mode: 'auto' | 'manual' | 'dangerous' | undefined, planMode = false): PermissionTier {
  if (planMode) return 'readonly';
  return mode === 'dangerous' ? 'full' : 'workspace';
}

/** 每家每档的参数; null = 这家非交互跑时做不到这一档 (不派) */
export const TIER_ARGS: Readonly<Record<HubAgentId, Readonly<Record<PermissionTier, readonly string[] | null>>>> = {
  claude_code: {
    readonly: ['--permission-mode', 'plan'],
    workspace: ['--permission-mode', 'auto'],
    full: ['--permission-mode', 'bypassPermissions'],
  },
  codex: {
    readonly: ['--sandbox', 'read-only'],
    workspace: ['--sandbox', 'workspace-write'],
    full: ['--dangerously-bypass-approvals-and-sandbox'],
  },
  antigravity: {
    readonly: ['--mode', 'plan'],
    workspace: ['--mode', 'auto', '--sandbox'],
    full: ['--dangerously-skip-permissions'],
  },
  kimi_code: { readonly: null, workspace: [], full: [] },
  zcode: {
    readonly: ['--mode', 'plan'],
    workspace: ['--mode', 'edit'],
    full: ['--mode', 'yolo'],
  },
  opencode: {
    readonly: ['--agent', 'plan'],
    workspace: [],
    full: ['--auto'],
  },
  /* WorkBuddy 的 CodeBuddy CLI: --permission-mode plan / auto / bypassPermissions (codebuddy --help 2.187.0), 跟 Claude Code 一样 -p 下要批的被拒 */
  workbuddy: {
    readonly: ['--permission-mode', 'plan'],
    workspace: ['--permission-mode', 'auto'],
    full: ['--permission-mode', 'bypassPermissions'],
  },
  deepseek_harness: { readonly: null, workspace: [], full: [] },
  pi: {
    readonly: ['--tools', 'read,grep,find,ls'],
    workspace: [],
    full: [],
  },
};

/**
 * 用户在那家自己配置里写的规则, 折成我们的说法:
 *   cap       最高只能到这一档 (例: Codex sandbox_mode = "read-only" → 只读)
 *   ownRank   它自己选的默认模式在「它那一家的模式梯子」上的位置; 比我们这一档要传的模式更严 → 不传模式参数, 让它用自己的
 *   from      哪个文件 (日志用)
 */
export type UserRules = { cap?: PermissionTier; ownRank?: number; from?: string };

export type RulesContext = {
  /** 任务所在的仓库 (项目级配置在这里; 隔离副本是它的拷贝, 提交进仓库的配置两边一样) */
  cwd: string;
  home?: string;
  env?: NodeJS.ProcessEnv;
  /** 这家的配置目录 (Codex: CODEX_HOME / 仓库钉的账号; Claude: CLAUDE_CONFIG_DIR) */
  configDir?: string;
  /** Codex 的配置档 (Hub 里选的 --profile) */
  profile?: string;
  /** Claude 的管理员配置 (测试里换成临时文件) */
  claudeManagedSettings?: string;
};

/* 读不了 = 没有; 文件在但解析不了 → 当它写了更严的 (cap 到工作区档), 宁可少放不能多放 */
type Read<T> = { ok: true; value: T } | { ok: false } | null;

function readText(file: string): string | null {
  try { return fs.readFileSync(file, 'utf8'); } catch { return null; }
}

/** JSONC: 去掉注释和结尾多余的逗号 (字符串里的不动) */
export function parseJsonc(text: string): unknown {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j;
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
    } else if (c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      i = end < 0 ? text.length : end + 1;
    } else out += c;
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'));
}

function readJson(file: string, jsonc = false): Read<Record<string, any>> {
  const text = readText(file);
  if (text === null) return null;
  if (!text.trim()) return { ok: true, value: {} };
  try {
    const v = jsonc ? parseJsonc(text) : JSON.parse(text);
    return v && typeof v === 'object' && !Array.isArray(v) ? { ok: true, value: v as Record<string, any> } : { ok: false };
  } catch { return { ok: false }; }
}

const SANDBOX_CAP: Record<string, PermissionTier> = { 'read-only': 'readonly', 'workspace-write': 'workspace' };

/** Codex: config.toml / <profile>.config.toml / 仓库的 .codex/config.toml 顶层的 sandbox_mode、approval_policy */
function codexRules(ctx: RulesContext): UserRules {
  const home = ctx.home ?? os.homedir();
  const dir = ctx.configDir ?? path.join(home, '.codex');
  const files = [
    path.join(dir, 'config.toml'),
    ...(ctx.profile ? [path.join(dir, `${ctx.profile}.config.toml`)] : []),
    path.join(ctx.cwd, '.codex', 'config.toml'),
  ];
  const r: UserRules = {};
  for (const f of files) {
    const text = readText(f);
    if (text === null) continue;
    const sandbox = readTopLevelToml(text, 'sandbox_mode');
    const approval = readTopLevelToml(text, 'approval_policy');
    const cap = sandbox ? SANDBOX_CAP[sandbox] : undefined;
    /* 审批策略不是 never = 它希望危险的事先问 —— 绕过审批 + 沙箱的那一档就是放宽了 */
    const capApproval: PermissionTier | undefined = approval && approval !== 'never' ? 'workspace' : undefined;
    const next = lower(lower(r.cap ?? 'full', cap), capApproval);
    if (next !== (r.cap ?? 'full')) { r.cap = next; r.from = f; }
  }
  return r;
}

/* Claude 模式梯子 (越小越严) */
const CLAUDE_MODE_RANK: Record<string, number> = { plan: 0, dontAsk: 1, default: 2, manual: 2, acceptEdits: 3, auto: 4, bypassPermissions: 5 };
const CLAUDE_TIER_RANK: Record<PermissionTier, number> = { readonly: 0, workspace: 4, full: 5 };

function claudeManagedFile(): string {
  if (process.platform === 'darwin') return '/Library/Application Support/ClaudeCode/managed-settings.json';
  if (process.platform === 'win32') return 'C:\\Program Files\\ClaudeCode\\managed-settings.json';
  return '/etc/claude-code/managed-settings.json';
}

/** Claude: 各层 settings.json 的 permissions.defaultMode / disableBypassPermissionsMode (deny / ask 规则它自己每一档都认) */
function claudeRules(ctx: RulesContext): UserRules {
  const home = ctx.home ?? os.homedir();
  const dir = ctx.configDir ?? path.join(home, '.claude');
  const files = [
    path.join(dir, 'settings.json'),
    path.join(ctx.cwd, '.claude', 'settings.json'),
    path.join(ctx.cwd, '.claude', 'settings.local.json'),
    ctx.claudeManagedSettings ?? claudeManagedFile(),
  ];
  const r: UserRules = {};
  for (const f of files) {
    const j = readJson(f);
    if (!j) continue;
    if (!j.ok) { r.cap = lower(r.cap ?? 'full', 'workspace'); r.from = f; continue; }
    const p = j.value.permissions ?? {};
    const rank = CLAUDE_MODE_RANK[String(p.defaultMode ?? '')];
    if (rank !== undefined && (r.ownRank === undefined || rank < r.ownRank)) { r.ownRank = rank; r.from = f; }
    if (p.disableBypassPermissionsMode === 'disable') { r.cap = lower(r.cap ?? 'full', 'workspace'); r.from = f; }
  }
  return r;
}

/* agy 模式梯子: plan < default (agentMode 空串) < accept-edits < auto < 全放行 */
const AGY_MODE_RANK: Record<string, number> = { plan: 0, '': 1, default: 1, 'accept-edits': 2, auto: 3 };
const AGY_TIER_RANK: Record<PermissionTier, number> = { readonly: 0, workspace: 3, full: 4 };

/** agy: ~/.gemini/antigravity-cli/settings.json 的 agentMode 和 permissions.ask / deny */
function agyRules(ctx: RulesContext): UserRules {
  const home = ctx.home ?? os.homedir();
  const f = path.join(home, '.gemini', 'antigravity-cli', 'settings.json');
  const j = readJson(f, true);
  if (!j) return {};
  if (!j.ok) return { cap: 'workspace', from: f };
  const r: UserRules = {};
  if (typeof j.value.agentMode === 'string' && AGY_MODE_RANK[j.value.agentMode] !== undefined) {
    r.ownRank = AGY_MODE_RANK[j.value.agentMode];
    r.from = f;
  }
  /* 全放行会盖过 auto, 文档没说盖不盖用户的 ask / deny —— 写了就不给全放行 */
  const p = j.value.permissions ?? {};
  if ((Array.isArray(p.ask) && p.ask.length) || (Array.isArray(p.deny) && p.deny.length)) { r.cap = 'workspace'; r.from = f; }
  return r;
}

/** OpenCode 的 permission (v1: { edit: "ask", bash: { "git push": "ask" } }) / permissions (v2: [{ effect: "ask" }]) 里有没有「问」 */
export function opencodeHasAsk(v: unknown): boolean {
  if (v === 'ask') return true;
  if (Array.isArray(v)) return v.some((x) => opencodeHasAsk(x));
  if (v && typeof v === 'object') return Object.values(v as Record<string, unknown>).some((x) => opencodeHasAsk(x));
  return false;
}

function opencodeConfigAsks(cfg: Record<string, any>): boolean {
  if (opencodeHasAsk(cfg.permission) || opencodeHasAsk(cfg.permissions)) return true;
  for (const agents of [cfg.agent, cfg.agents]) {
    if (!agents || typeof agents !== 'object') continue;
    for (const a of Object.values(agents as Record<string, any>)) {
      if (a && typeof a === 'object' && (opencodeHasAsk(a.permission) || opencodeHasAsk(a.permissions))) return true;
    }
  }
  return false;
}

/**
 * OpenCode: 全局 / 项目配置和 OPENCODE_PERMISSION 里写了「问」→ 不给 --auto (它会把「问」一律批掉);
 * deny 它自己在每一档都认, 工作区档不带 --auto, 「问」会被自动拒绝 —— 都不放宽。
 */
function opencodeRules(ctx: RulesContext): UserRules {
  const home = ctx.home ?? os.homedir();
  const env = ctx.env ?? process.env;
  const globalDir = ctx.configDir ?? path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'opencode');
  const files = [
    ...['opencode.json', 'opencode.jsonc', 'config.json'].map((n) => path.join(globalDir, n)),
    ...(env.OPENCODE_CONFIG ? [env.OPENCODE_CONFIG] : []),
    ...['opencode.json', 'opencode.jsonc'].flatMap((n) => [path.join(ctx.cwd, n), path.join(ctx.cwd, '.opencode', n)]),
  ];
  for (const f of files) {
    const j = readJson(f, true);
    if (!j) continue;
    if (!j.ok || opencodeConfigAsks(j.value)) return { cap: 'workspace', from: f };
  }
  for (const k of ['OPENCODE_CONFIG_CONTENT', 'OPENCODE_PERMISSION'] as const) {
    const raw = env[k];
    if (!raw?.trim()) continue;
    try {
      const v = JSON.parse(raw);
      if (k === 'OPENCODE_PERMISSION' ? opencodeHasAsk(v) : opencodeConfigAsks(v ?? {})) return { cap: 'workspace', from: k };
    } catch { return { cap: 'workspace', from: k }; }
  }
  return {};
}

const RULES: Partial<Record<HubAgentId, (ctx: RulesContext) => UserRules>> = {
  codex: codexRules,
  claude_code: claudeRules,
  antigravity: agyRules,
  opencode: opencodeRules,
};

/** 读这家用户自己的规则 (只读, 不改); 没有读规则的那几家 (Kimi / Pi / DSH / ZCode) 返回空 */
export function readUserRules(agentId: HubAgentId, ctx: RulesContext): UserRules {
  try { return RULES[agentId]?.(ctx) ?? {}; } catch { return { cap: 'workspace' }; }
}

/** 「它自己的模式更严就不传模式参数」用到的: 模式参数名, 和它在模式梯子上对应我们每一档的位置 */
const OWN_MODE: Partial<Record<HubAgentId, { flag: string; tierRank: Record<PermissionTier, number>; full: string }>> = {
  claude_code: { flag: '--permission-mode', tierRank: CLAUDE_TIER_RANK, full: '--permission-mode' },
  antigravity: { flag: '--mode', tierRank: AGY_TIER_RANK, full: '--dangerously-skip-permissions' },
};

export type PermissionResult =
  | { tier: PermissionTier; args: string[]; capped?: { from: string; to: PermissionTier } }
  | { refused: string };

export function permissionArgs(agentId: HubAgentId, want: PermissionTier, rules: UserRules = {}, name: string = agentId): PermissionResult {
  const table = TIER_ARGS[agentId];
  if (!table) return { tier: want, args: [] };
  const tier = lower(want, rules.cap);
  const base = table[tier];
  if (base === null) {
    return { refused: `${name} 不支持只读运行，这次没派。` };
  }
  let args = [...base];
  const own = OWN_MODE[agentId];
  if (own && tier !== 'readonly' && rules.ownRank !== undefined && rules.ownRank < own.tierRank[tier]) {
    /* 去掉放宽用的那个参数 (连同取值), 只收紧的 (agy 的 --sandbox) 留着 */
    const drop = tier === 'full' ? own.full : own.flag;
    const at = args.indexOf(drop);
    if (at >= 0) args.splice(at, drop.startsWith('--dangerously') ? 1 : 2);
  }
  return { tier, args, ...(tier !== want && rules.from ? { capped: { from: rules.from, to: tier } } : {}) };
}
