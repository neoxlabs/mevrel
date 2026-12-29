
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { neoxHome } from '@mevrel/kernel/platform/neoxHome.js';
import { hubAgentSettings, saveHubAgentSettings } from '../agentHub/settings.js';
import { defaultConfigDir, type DirectorVendor } from './vendors.js';

export type SettingName = 'model' | 'reasoning_effort' | 'approval_policy' | 'sandbox_mode' | 'model_provider' | 'permission_mode' | 'output_style'
  /* 11-26 配置页「高级」: Codex */
  | 'context_window' | 'auto_compact_limit' | 'reasoning_summary' | 'verbosity' | 'service_tier' | 'hide_reasoning' | 'file_opener'
  /* Claude Code */
  | 'always_thinking' | 'co_authored_by' | 'cleanup_days' | 'max_thinking_tokens' | 'max_output_tokens' | 'base_url'
  /* Codex 当前配置档 (E-02); agy userSettings (E-12) */
  | 'codex_profile' | 'agy_permission' | 'agy_terminal_policy' | 'agy_outside_files' | 'agy_sandbox' | 'agy_verbose';

type FileTarget = 'codex-config' | 'claude-settings' | 'agy-config';
export type SettingSpec = {
  target: FileTarget | 'hub'; key: string; values?: readonly string[]; pattern?: RegExp; hubKey?: 'model' | 'effort';
  /** 值的类型: 不给 = 字符串; int / bool 写进文件时不带引号 (TOML) / 写成数字布尔 (JSON) */
  kind?: 'int' | 'bool';
  /** 在配置页「高级」里 (默认收起) */
  advanced?: boolean;
  /** 配置页可以「清掉」(传空串 = 从文件里删掉这一项); 高级项默认都可以 */
  unsettable?: boolean;
  /** 这些值写不进配置文件, 只能当启动参数 (存到 Hub 的 hubKey) */
  hubOnly?: readonly string[];
  /** 同一个设置在文件里的其他位置 (按模型分开写的那几项), 跟 key 一起改 */
  alsoKeys?: (text: string) => string[];
};

const MODEL_RE = /^[\w.:/@-]{1,120}$/;

/** 白名单 (H-04): 不在这里的一律不改 */
export const SETTINGS_WHITELIST: Readonly<Partial<Record<DirectorVendor, Partial<Record<SettingName, SettingSpec>>>>> = {
  codex: {
    model: { target: 'codex-config', key: 'model', pattern: MODEL_RE, hubKey: 'model' },
    /* 取值照 Codex 源码 openai_models.rs ReasoningEffort */
    reasoning_effort: { target: 'codex-config', key: 'model_reasoning_effort', values: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'ultra'], hubKey: 'effort' },
    /* protocol.rs AskForApproval (kebab-case; on-failure 是 on-request 的别名) */
    approval_policy: { target: 'codex-config', key: 'approval_policy', values: ['untrusted', 'on-request', 'on-failure', 'never'] },
    /* 11-26 Agent Hub 配置页: protocol.rs SandboxMode (kebab-case) */
    sandbox_mode: { target: 'codex-config', key: 'sandbox_mode', values: ['read-only', 'workspace-write', 'danger-full-access'] },
    /* 用哪个 [model_providers.x] (openai = 官方) */
    model_provider: { target: 'codex-config', key: 'model_provider', pattern: /^[\w.-]{1,64}$/ },
    /* 高级 (Codex config.md 的顶层键) */
    context_window: { target: 'codex-config', key: 'model_context_window', kind: 'int', advanced: true },
    auto_compact_limit: { target: 'codex-config', key: 'model_auto_compact_token_limit', kind: 'int', advanced: true },
    reasoning_summary: { target: 'codex-config', key: 'model_reasoning_summary', values: ['auto', 'concise', 'detailed', 'none'], advanced: true },
    verbosity: { target: 'codex-config', key: 'model_verbosity', values: ['low', 'medium', 'high'], advanced: true },
    service_tier: { target: 'codex-config', key: 'service_tier', values: ['fast', 'flex'], advanced: true },
    hide_reasoning: { target: 'codex-config', key: 'hide_agent_reasoning', kind: 'bool', advanced: true },
    file_opener: { target: 'codex-config', key: 'file_opener', values: ['vscode', 'vscode-insiders', 'windsurf', 'cursor', 'none'], advanced: true },
    /* E-02 顶层 profile = 用哪个 [profiles.x]; 可清掉 (不用配置档) */
    codex_profile: { target: 'codex-config', key: 'profile', pattern: /^[\w.-]{1,64}$/, unsettable: true },
  },
  antigravity: {
    model: { target: 'hub', key: 'model', pattern: MODEL_RE },
    /* agy --help: --effort low|medium|high|xhigh|max */
    reasoning_effort: { target: 'hub', key: 'effort', values: ['low', 'medium', 'high', 'xhigh', 'max'] },
    /* E-12 agy 自己的用户设置 (取值是它二进制里的枚举名, 11-26 本机 1.5.18) */
    agy_permission: { target: 'agy-config', key: 'userSettings/permissionPreset', values: ['AGENT_PERMISSION_PRESET_DEFAULT', 'AGENT_PERMISSION_PRESET_REQUEST_REVIEW', 'AGENT_PERMISSION_PRESET_VETTED', 'AGENT_PERMISSION_PRESET_AUTO', 'AGENT_PERMISSION_PRESET_TURBO'] },
    /* 本机实际存的是 CASCADE_COMMANDS_AUTO_EXECUTION_* 这一组 (不是 TERMINAL_COMMAND_… 那组) */
    agy_terminal_policy: { target: 'agy-config', key: 'userSettings/autoExecutionPolicy', values: ['CASCADE_COMMANDS_AUTO_EXECUTION_OFF', 'CASCADE_COMMANDS_AUTO_EXECUTION_AUTO', 'CASCADE_COMMANDS_AUTO_EXECUTION_PROCEED_IN_SANDBOX', 'CASCADE_COMMANDS_AUTO_EXECUTION_EAGER'], advanced: true },
    agy_outside_files: { target: 'agy-config', key: 'userSettings/nonWorkspaceFileAccessPolicy', values: ['AGENT_SETTING_POLICY_ASK', 'AGENT_SETTING_POLICY_ALLOW', 'AGENT_SETTING_POLICY_DENY'], advanced: true },
    agy_sandbox: { target: 'agy-config', key: 'userSettings/enableTerminalSandbox', kind: 'bool', advanced: true },
    agy_verbose: { target: 'agy-config', key: 'userSettings/verboseConversationSteps', kind: 'bool', advanced: true },
  },
  claude: {
    /* 别名 (sonnet / opus / haiku / opusplan) 或全名 (claude-opus-5-5, 可带 [1m]) */
    model: { target: 'claude-settings', key: 'model', pattern: /^[\w.:/@[\]-]{1,120}$/, hubKey: 'model' },
    /* claude --effort: low|medium|high|xhigh|max (本机 2.1.322 帮助串); settings.json 的 effortLevel 存不了 max */
    reasoning_effort: {
      target: 'claude-settings', key: 'effortLevel', values: ['low', 'medium', 'high', 'xhigh', 'max'], hubKey: 'effort', hubOnly: ['max'],
      alsoKeys: (text) => claudePerModelEffortKeys(text),
    },
    /* 11-26 Agent Hub 配置页: settings.json permissions.defaultMode (Claude Code 文档的四档) */
    permission_mode: { target: 'claude-settings', key: 'permissions/defaultMode', values: ['default', 'acceptEdits', 'plan', 'bypassPermissions'] },
    output_style: { target: 'claude-settings', key: 'outputStyle', pattern: /^[\w .-]{1,60}$/ },
    /* 高级 (Claude Code settings 文档的键; env.* 是它启动时读的环境变量) */
    always_thinking: { target: 'claude-settings', key: 'alwaysThinkingEnabled', kind: 'bool', advanced: true },
    co_authored_by: { target: 'claude-settings', key: 'includeCoAuthoredBy', kind: 'bool', advanced: true },
    cleanup_days: { target: 'claude-settings', key: 'cleanupPeriodDays', kind: 'int', advanced: true },
    max_thinking_tokens: { target: 'claude-settings', key: 'env/MAX_THINKING_TOKENS', pattern: /^\d{1,7}$/, advanced: true },
    max_output_tokens: { target: 'claude-settings', key: 'env/CLAUDE_CODE_MAX_OUTPUT_TOKENS', pattern: /^\d{1,7}$/, advanced: true },
    base_url: { target: 'claude-settings', key: 'env/ANTHROPIC_BASE_URL', pattern: /^https?:\/\/\S{3,200}$/, advanced: true },
  },
};

const HUB_AGENT_ID: Partial<Record<DirectorVendor, string>> = { codex: 'codex', antigravity: 'antigravity', claude: 'claude_code' };

// ── settings.json 顶层键 (只动这一个键, 别的原样) ───────────────────────────

function parseJsonObject(text: string): Record<string, unknown> {
  if (!text.trim()) return {};
  const obj = JSON.parse(text);
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error('settings.json 不是一个 JSON 对象，Mevrel 不改它');
  return obj as Record<string, unknown>;
}

/** 键路径: 顶层键 "model", 或按模型的 "modelSettings/<模型>/effortLevel" (模型名里没有 /) */
const keyPath = (key: string) => key.split('/');

export function readTopLevelJson(text: string, key: string): string | null {
  try {
    let v: unknown = parseJsonObject(text);
    for (const k of keyPath(key)) v = v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>)[k] : undefined;
    return typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'boolean' ? String(v) : null;
  } catch {
    return null;
  }
}

export function setTopLevelJson(text: string, key: string, value: string | null, kind?: 'int' | 'bool'): string {
  let obj: Record<string, unknown>;
  try { obj = parseJsonObject(text); } catch (err: any) { throw new Error(err instanceof SyntaxError ? 'settings.json 不是合法 JSON，Mevrel 不改它' : err.message); }
  const parts = keyPath(key);
  const leaf = parts.pop()!;
  let node: Record<string, unknown> = obj;
  for (const k of parts) {
    const next = node[k];
    if (next === undefined && value !== null) { node[k] = {}; node = node[k] as Record<string, unknown>; continue; }
    if (!next || typeof next !== 'object' || Array.isArray(next)) { if (value === null) return text; throw new Error(`${key} 在 settings.json 里的结构不对，Mevrel 不改它`); }
    node = next as Record<string, unknown>;
  }
  const cur = node[leaf];
  const want = kind === 'int' ? 'number' : kind === 'bool' ? 'boolean' : 'string';
  if (cur !== undefined && typeof cur !== want) throw new Error(`${key} 在 settings.json 里的类型不对，Mevrel 不改它`);
  if (value === null) { if (!(leaf in node)) return text; delete node[leaf]; }
  else node[leaf] = kind === 'int' ? Number(value) : kind === 'bool' ? value === 'true' : value;
  const indent = /^\{\s*\n([ \t]+)"/.exec(text)?.[1] ?? '  ';
  return `${JSON.stringify(obj, null, indent)}${text.endsWith('\n') || !text.trim() ? '\n' : ''}`;
}

function claudePerModelEffortKeys(text: string): string[] {
  try {
    const ms = parseJsonObject(text).modelSettings;
    if (!ms || typeof ms !== 'object' || Array.isArray(ms)) return [];
    return Object.entries(ms as Record<string, unknown>)
      .filter(([m, v]) => !m.includes('/') && v && typeof v === 'object' && typeof (v as Record<string, unknown>).effortLevel === 'string')
      .map(([m]) => `modelSettings/${m}/effortLevel`);
  } catch {
    return [];
  }
}

const FILE_OPS: Record<FileTarget, { get(text: string, key: string): string | null; set(text: string, key: string, value: string | null, kind?: 'int' | 'bool'): string }> = {
  'codex-config': { get: readTopLevelToml, set: setTopLevelToml },
  'claude-settings': { get: readTopLevelJson, set: setTopLevelJson },
  'agy-config': { get: readTopLevelJson, set: setTopLevelJson },
};

// ── TOML 顶层键 (逐行改, 别的行原样) ─────────────────────────────────────

type TopLevelKey = { line: number; value: string | null; multiline: boolean };

/** 找顶层 (第一个 [table] 之前) 的 key; 跳过多行字符串 / 多行数组里的内容 */
function scanTopLevel(lines: string[], key: string): { hit: TopLevelKey | null; firstTable: number } {
  let inStr: '"""' | "'''" | null = null;
  let depth = 0;
  let hit: TopLevelKey | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (inStr) { if (line.includes(inStr)) inStr = null; continue; }
    if (depth > 0) { depth += (line.match(/\[/g)?.length ?? 0) - (line.match(/\]/g)?.length ?? 0); continue; }
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    if (/^\[/.test(t)) return { hit, firstTable: i };
    const kv = /^([A-Za-z0-9_-]+|"[^"]+")\s*=\s*(.*)$/.exec(t);
    if (!kv) continue;
    const rest = kv[2];
    const multi = /^("""|''')/.exec(rest);
    if (multi && !rest.slice(3).includes(multi[1])) inStr = multi[1] as '"""' | "'''";
    if (rest.startsWith('[')) {
      const d = (rest.match(/\[/g)?.length ?? 0) - (rest.match(/\]/g)?.length ?? 0);
      if (d > 0) depth = d;
    }
    if (kv[1].replace(/"/g, '') === key) {
      const q = /^"((?:[^"\\]|\\.)*)"/.exec(rest) ?? /^'([^']*)'/.exec(rest);
      hit = { line: i, value: q ? q[1] : rest.replace(/\s+#.*$/, '').trim(), multiline: !!multi || (rest.startsWith('[') && depth > 0) };
    }
  }
  return { hit, firstTable: lines.length };
}

export function readTopLevelToml(text: string, key: string): string | null {
  return scanTopLevel(text.split('\n'), key).hit?.value ?? null;
}

const tomlString = (v: string) => `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

/** 设置 / 删除 (value=null) 一个顶层字符串键; 新键插在第一个 [table] 之前 */
export function setTopLevelToml(text: string, key: string, value: string | null, kind?: 'int' | 'bool'): string {
  const lines = text.split('\n');
  const { hit, firstTable } = scanTopLevel(lines, key);
  if (hit?.multiline) throw new Error(`${key} 在配置里是多行写法，Mevrel 不改它`);
  /* 数字 / 布尔不加引号 (加了 Codex 会读成字符串报错) */
  const lit = (v: string) => (kind ? v : tomlString(v));
  if (hit) {
    if (value === null) lines.splice(hit.line, 1);
    else lines[hit.line] = `${key} = ${lit(value)}`;
    return lines.join('\n');
  }
  if (value === null) return text;
  /* 插在最后一个顶层键之后、第一个表之前 (空行留给表) */
  let at = firstTable;
  while (at > 0 && !lines[at - 1].trim()) at--;
  lines.splice(at, 0, `${key} = ${lit(value)}`);
  return lines.join('\n');
}

// ── 读 / 改 / 备份 / 还原 ─────────────────────────────────────────────

export type SettingsTarget = { vendor: DirectorVendor; configDir?: string; profile?: string };

export type SettingChange = {
  setting: SettingName;
  where: FileTarget | 'hub';
  key: string;
  from: string | null;
  to: string | null;
};

export type SettingsBackup = {
  id: string;
  at: number;
  vendor: DirectorVendor;
  /** codex / claude: 改的哪个文件 */
  file?: string;
  changes: SettingChange[];
  /** 这是一次「还原」留下的备份 (还原也能再还原回去) */
  restoreOf?: string;
};

const backupsDir = () => neoxHome('director', 'settings-backups');

/** 改哪个文件: Codex 的 config.toml / <profile>.config.toml; Claude 的 settings.json (都尊重 CODEX_HOME / CLAUDE_CONFIG_DIR) */
function fileFor(t: SettingsTarget, target: FileTarget): string {
  if (target === 'claude-settings') return path.join(t.configDir ?? defaultConfigDir('claude'), 'settings.json');
  /* agy 的用户设置: <~/.gemini>/config/config.json 的 userSettings */
  if (target === 'agy-config') return path.join(t.configDir ?? defaultConfigDir('antigravity'), 'config', 'config.json');
  const dir = t.configDir ?? defaultConfigDir('codex');
  return path.join(dir, t.profile ? `${t.profile}.config.toml` : 'config.toml');
}

function readFileOr(file: string): string | null {
  try { return fs.readFileSync(file, 'utf8'); } catch { return null; }
}

/** 原子写, 保留原文件权限 */
function writeKeepingMode(file: string, text: string): void {
  let mode = 0o600;
  try { mode = fs.statSync(file).mode & 0o777; } catch { /* 新文件 */ }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.neox-tmp-${process.pid}`;
  fs.writeFileSync(tmp, text, { mode });
  fs.renameSync(tmp, file);
}

export function readAgentSettings(t: SettingsTarget): { values: Partial<Record<SettingName, string | null>>; file?: string; hubOverrides: Partial<Record<SettingName, string>> } {
  const spec = SETTINGS_WHITELIST[t.vendor];
  if (!spec) return { values: {}, hubOverrides: {} };
  const hubId = HUB_AGENT_ID[t.vendor];
  const hub = hubId ? hubAgentSettings(hubId) : {};
  const values: Partial<Record<SettingName, string | null>> = {};
  const hubOverrides: Partial<Record<SettingName, string>> = {};
  let file: string | undefined;
  let text: string | null = null;
  for (const [name, s] of Object.entries(spec) as Array<[SettingName, SettingSpec]>) {
    if (s.target !== 'hub') {
      file ??= fileFor(t, s.target);
      text ??= readFileOr(file) ?? '';
      const ops = FILE_OPS[s.target];
      const src = text;
      values[name] = ops.get(src, s.key) ?? (s.alsoKeys?.(src) ?? []).map((k) => ops.get(src, k)).find((v) => v !== null) ?? null;
      const ov = s.hubKey ? hub[s.hubKey] : undefined;
      if (ov) hubOverrides[name] = ov;
    } else {
      values[name] = (hub as Record<string, string | undefined>)[s.key] ?? null;
    }
  }
  return { values, ...(file ? { file } : {}), hubOverrides };
}

function normalizeValue(spec: SettingSpec, raw: string): string | null {
  const v = raw.trim();
  if (spec.kind === 'int') return /^\d{1,10}$/.test(v) && Number(v) > 0 ? String(Number(v)) : null;
  if (spec.kind === 'bool') return /^(true|false)$/i.test(v) ? v.toLowerCase() : null;
  if (spec.values) {
    /* 不分大小写比, 写回白名单里的原样 (agy 的枚举全大写) */
    const lower = v.toLowerCase();
    return spec.values.find((x) => x.toLowerCase() === lower) ?? null;
  }
  return spec.pattern && !spec.pattern.test(v) ? null : v;
}

export type ApplyResult =
  | { ok: true; changes: SettingChange[]; backupId: string | null; file?: string; message: string }
  | { ok: false; error: string };

export function applyAgentSettings(t: SettingsTarget, patch: Partial<Record<SettingName, string>>, now = Date.now()): ApplyResult {
  const spec = SETTINGS_WHITELIST[t.vendor];
  if (!spec) return { ok: false, error: `${t.vendor} 的设置 Mevrel 不代改` };
  /* 空串 = 恢复默认 (从配置文件里删掉这一项) —— 只给配置页「高级」里那些用, 对话里说的仍要给值 */
  const unset = new Set(Object.entries(patch).filter(([n, v]) => v === '' && (spec[n as SettingName]?.advanced || spec[n as SettingName]?.unsettable) && spec[n as SettingName]?.target !== 'hub').map(([n]) => n as SettingName));
  const entries = Object.entries(patch).filter(([n, v]) => typeof v === 'string' && (v.trim() || unset.has(n as SettingName))) as Array<[SettingName, string]>;
  if (!entries.length) return { ok: false, error: '没有要改的项' };
  for (const [name, v] of entries) {
    const s = spec[name];
    if (!s) return { ok: false, error: `${name} 不在可代改的白名单里（${Object.keys(spec).join(' / ')}）` };
    if (!unset.has(name) && normalizeValue(s, v) === null) return { ok: false, error: `${name} 不能设成「${v}」${s.values ? `，可选：${s.values.join(' / ')}` : ''}` };
  }

  const hubId = HUB_AGENT_ID[t.vendor];
  const hubBefore = hubId ? hubAgentSettings(hubId) : {};
  const changes: SettingChange[] = [];
  const fileTarget = entries.map(([n]) => spec[n]!.target).find((x): x is FileTarget => x !== 'hub');
  const file = fileTarget ? fileFor(t, fileTarget) : undefined;
  let text = file ? (readFileOr(file) ?? '') : '';
  const original = text;
  const hubPatch: Record<string, string> = {};

  for (const [name, raw] of entries) {
    const s = spec[name]!;
    const to = unset.has(name) ? null : normalizeValue(s, raw)!;
    if (to === null) {
      if (s.target === 'hub') continue;
      const ops = FILE_OPS[s.target];
      const from = ops.get(text, s.key);
      if (from === null) continue;
      try { text = ops.set(text, s.key, null, s.kind); } catch (err: any) { return { ok: false, error: err.message }; }
      changes.push({ setting: name, where: s.target, key: s.key, from, to: null });
      continue;
    }
    if (s.target !== 'hub' && s.hubKey && s.hubOnly?.includes(to)) {
      /* 配置文件存不了的值 (Claude 的 effort max): 记成 Hub 的启动参数, 配置文件不动 */
      const from = (hubBefore as Record<string, string | undefined>)[s.hubKey] ?? null;
      if (from !== to) { hubPatch[s.hubKey] = to; changes.push({ setting: name, where: 'hub', key: s.hubKey, from, to }); }
    } else if (s.target !== 'hub') {
      const ops = FILE_OPS[s.target];
      for (const key of [s.key, ...(s.alsoKeys?.(text) ?? [])]) {
        const from = ops.get(text, key);
        if (from === to) continue;
        try { text = ops.set(text, key, to, s.kind); } catch (err: any) { return { ok: false, error: err.message }; }
        changes.push({ setting: name, where: s.target, key, from, to });
      }
      /* Hub 里钉的同一项会盖过配置文件 —— 一起清掉 */
      const ov = s.hubKey ? (hubBefore as Record<string, string | undefined>)[s.hubKey] : undefined;
      if (ov && ov !== to) { hubPatch[s.hubKey!] = ''; changes.push({ setting: name, where: 'hub', key: s.hubKey!, from: ov, to: null }); }
    } else {
      const from = (hubBefore as Record<string, string | undefined>)[s.key] ?? null;
      if (from !== to) { hubPatch[s.key] = to; changes.push({ setting: name, where: 'hub', key: s.key, from, to }); }
    }
  }
  if (!changes.length) return { ok: true, changes, backupId: null, ...(file ? { file } : {}), message: '已经是这个设置了，没改动' };

  const at = nextBackupAt(now);
  const backup: SettingsBackup = { id: `${at.toString(36)}-${crypto.randomBytes(3).toString('hex')}`, at, vendor: t.vendor, ...(file ? { file } : {}), changes };
  writeBackup(backup);
  if (file && text !== original) writeKeepingMode(file, text);
  if (hubId && Object.keys(hubPatch).length) saveHubAgentSettings(hubId, hubPatch);
  return { ok: true, changes, backupId: backup.id, ...(file ? { file } : {}), message: describeChanges(t.vendor, changes) };
}

function writeBackup(b: SettingsBackup): void {
  const dir = backupsDir();
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${b.id}.json`), JSON.stringify(b, null, 2), { mode: 0o600 });
}

let lastBackupAt = 0;
function nextBackupAt(now: number): number {
  lastBackupAt = Math.max(now, lastBackupAt + 1);
  return lastBackupAt;
}

export function listSettingsBackups(vendor?: DirectorVendor): SettingsBackup[] {
  let names: string[] = [];
  try { names = fs.readdirSync(backupsDir()); } catch { return []; }
  const out: SettingsBackup[] = [];
  for (const n of names) {
    if (!n.endsWith('.json')) continue;
    try {
      const b = JSON.parse(fs.readFileSync(path.join(backupsDir(), n), 'utf8')) as SettingsBackup;
      if (b && Array.isArray(b.changes) && (!vendor || b.vendor === vendor)) out.push(b);
    } catch { /* 坏文件跳过 */ }
  }
  return out.sort((a, b) => b.at - a.at);
}

export function restoreAgentSettings(vendor: DirectorVendor, id?: string, now = Date.now()): ApplyResult {
  const b = id ? listSettingsBackups(vendor).find((x) => x.id === id) : listSettingsBackups(vendor)[0];
  if (!b) return { ok: false, error: id ? `没找到备份 ${id}` : '没有可以还原的改动' };
  const hubId = HUB_AGENT_ID[vendor];
  const hubNow = hubId ? hubAgentSettings(hubId) : {};
  let text = b.file ? (readFileOr(b.file) ?? '') : '';
  const original = text;
  const reverse: SettingChange[] = [];
  const hubPatch: Record<string, string> = {};
  for (const c of [...b.changes].reverse()) {
    if (c.where !== 'hub') {
      const ops = FILE_OPS[c.where];
      const cur = ops.get(text, c.key);
      const kind = SETTINGS_WHITELIST[vendor]?.[c.setting]?.kind;
      try { text = ops.set(text, c.key, c.from, kind); } catch (err: any) { return { ok: false, error: err.message }; }
      reverse.push({ ...c, from: cur, to: c.from });
    } else {
      const cur = (hubNow as Record<string, string | undefined>)[c.key] ?? null;
      hubPatch[c.key] = c.from ?? '';
      reverse.push({ ...c, from: cur, to: c.from });
    }
  }
  const rat = nextBackupAt(now);
  const rb: SettingsBackup = { id: `${rat.toString(36)}-${crypto.randomBytes(3).toString('hex')}`, at: rat, vendor, ...(b.file ? { file: b.file } : {}), changes: reverse, restoreOf: b.id };
  writeBackup(rb);
  if (b.file && text !== original) writeKeepingMode(b.file, text);
  if (hubId && Object.keys(hubPatch).length) saveHubAgentSettings(hubId, hubPatch);
  return { ok: true, changes: reverse, backupId: rb.id, ...(b.file ? { file: b.file } : {}), message: `已还原：${describeChanges(vendor, reverse)}` };
}

export const SETTING_LABEL: Record<SettingName, string> = {
  model: '模型', reasoning_effort: '推理强度', approval_policy: '审批级别',
  sandbox_mode: '沙箱', model_provider: '渠道', permission_mode: '权限模式', output_style: '输出风格',
  context_window: '上下文窗口', auto_compact_limit: '自动压缩阈值', reasoning_summary: '推理摘要', verbosity: '回答详略',
  service_tier: '服务档', hide_reasoning: '隐藏推理过程', file_opener: '文件链接打开方式',
  always_thinking: '始终思考', co_authored_by: '提交署名', cleanup_days: '会话保留天数',
  max_thinking_tokens: '思考 token 上限', max_output_tokens: '输出 token 上限', base_url: '接口地址',
  codex_profile: '当前配置档', agy_permission: '权限档', agy_terminal_policy: '命令自动执行', agy_outside_files: '工作区外的文件', agy_sandbox: '终端沙箱', agy_verbose: '显示详细步骤',
};
const LABEL = SETTING_LABEL;

export function describeChanges(vendor: DirectorVendor, changes: SettingChange[]): string {
  const who = vendor === 'codex' ? 'Codex' : vendor === 'antigravity' ? 'Antigravity' : vendor === 'claude' ? 'Claude Code' : vendor;
  const parts = changes
    .filter((c) => !(c.where === 'hub' && c.to === null && changes.some((o) => o.setting === c.setting && o.where !== 'hub')))
    .map((c) => `${LABEL[c.setting]}${c.where !== 'hub' && c.key.includes('/') ? `（${c.key.split('/')[1]}）` : ''} ${c.from ?? '默认'} → ${c.to ?? '默认'}`);
  return parts.length ? `${who} ${parts.join('，')}` : `${who} 没有改动`;
}
