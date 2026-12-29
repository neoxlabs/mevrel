/**
 * agent_cli_settings —— 让用户在对话里说「Codex 推理开高」「agy 换 3.8 Flash」「刚才那个改回去」
 *
 *   只是 settingsProxy 的一层壳: 白名单、改前备份、一句话回报、一键还原都在那边。
 *   改别人的配置文件要用户点头 (ASK); 只看 (get / backups) 不用问。
 */

import type { Tool } from '@mevrel/kernel/types/index.js';
import { ToolCategory, ToolPermission } from '@mevrel/kernel/types/permissions.js';
import {
  applyAgentSettings, listSettingsBackups, readAgentSettings, restoreAgentSettings, SETTINGS_WHITELIST,
  type SettingName,
} from './settingsProxy.js';
import type { DirectorVendor } from './vendors.js';

export const AGENT_SETTINGS_TOOL_NAME = 'agent_cli_settings';

const AGENTS: Record<string, DirectorVendor> = {
  codex: 'codex', antigravity: 'antigravity', agy: 'antigravity',
  claude: 'claude', claude_code: 'claude', 'claude-code': 'claude', 'claude code': 'claude',
};

type Args = {
  agent?: string;
  action?: 'get' | 'set' | 'restore' | 'backups';
  model?: string;
  reasoning_effort?: string;
  approval_policy?: string;
  /** Codex / Claude 配置目录 (多账号时); 不给 = CODEX_HOME / CLAUDE_CONFIG_DIR / 默认目录 */
  config_dir?: string;
  /** Codex 配置档 (<profile>.config.toml) */
  profile?: string;
  backup_id?: string;
};

export async function runAgentSettingsTool(args: Args): Promise<string> {
  const vendor = AGENTS[String(args?.agent ?? '').toLowerCase()];
  if (!vendor) return `agent 只能是 codex、claude 或 antigravity（其余几家的设置 Mevrel 不代改）。`;  const target = { vendor, ...(args.config_dir ? { configDir: args.config_dir } : {}), ...(args.profile ? { profile: args.profile } : {}) };
  const action = args.action ?? (args.model || args.reasoning_effort || args.approval_policy ? 'set' : 'get');
  try {
    if (action === 'get') {
      const r = readAgentSettings(target);
      return JSON.stringify({ agent: vendor, ...r, editable: Object.keys(SETTINGS_WHITELIST[vendor] ?? {}) });
    }
    if (action === 'backups') {
      return JSON.stringify(listSettingsBackups(vendor).slice(0, 10).map((b) => ({ id: b.id, at: new Date(b.at).toISOString(), changes: b.changes, restoreOf: b.restoreOf })));
    }
    if (action === 'restore') {
      const r = restoreAgentSettings(vendor, args.backup_id);
      return r.ok ? `${r.message}（备份 ${r.backupId}）` : `没还原：${r.error}`;
    }
    const patch: Partial<Record<SettingName, string>> = {};
    if (args.model) patch.model = args.model;
    if (args.reasoning_effort) patch.reasoning_effort = args.reasoning_effort;
    if (args.approval_policy) patch.approval_policy = args.approval_policy;
    const r = applyAgentSettings(target, patch);
    if (!r.ok) return `没改：${r.error}`;
    return r.backupId
      ? `${r.message}。改前已备份（${r.backupId}），说「改回去」就能还原。下一次派活生效。`
      : r.message;
  } catch (err: any) {
    return `没改成：${err?.message ?? err}`;
  }
}

export function createAgentSettingsTool(): Tool {
  return {
    name: AGENT_SETTINGS_TOOL_NAME,
    description:
      'Read or change a few whitelisted settings of the coding agents Mevrel dispatches to: Codex (model, reasoning_effort, approval_policy — written to its config.toml), '
      + 'Claude Code (model, reasoning_effort — written to its user settings.json as model / effortLevel; effort "max" is session-only so it becomes a launch flag) '
      + 'and Antigravity/agy (model, reasoning_effort — used as launch flags). Every change is backed up first and can be undone with action="restore". '
      + 'Use when the user says things like "Codex 推理开高", "Claude Code 换 opus", "Claude effort 调到 xhigh", "让 agy 用 gemini-3.8-flash-high", "Codex 审批改成 never", "刚才那个改回去". Other settings are not editable.',
    parameters: {
      type: 'object',
      properties: {
        agent: { type: 'string', enum: ['codex', 'claude', 'antigravity'], description: 'Which agent.' },
        action: { type: 'string', enum: ['get', 'set', 'restore', 'backups'], description: 'get = show current values; set = change; restore = undo the latest (or backup_id) change; backups = list recent changes.' },
        model: { type: 'string', description: 'Model id exactly as the agent names it (e.g. gemini-3.8-flash-high for agy; opus / sonnet / claude-opus-5-5 for Claude Code). Use action="get" first if unsure.' },
        reasoning_effort: { type: 'string', description: 'Codex: none|minimal|low|medium|high|xhigh|ultra. Claude Code: low|medium|high|xhigh|max. Antigravity: low|medium|high|xhigh|max.' },
        approval_policy: { type: 'string', enum: ['untrusted', 'on-request', 'on-failure', 'never'], description: 'Codex only.' },
        config_dir: { type: 'string', description: 'Config dir of a non-default account (Codex CODEX_HOME / Claude CLAUDE_CONFIG_DIR). Omit for the default.' },
        profile: { type: 'string', description: 'Codex profile name (<profile>.config.toml). Omit for config.toml.' },
        backup_id: { type: 'string', description: 'For restore: which change to undo. Omit = the latest.' },
      },
      required: ['agent'],
      additionalProperties: false,
    },
    group: 'agent',
    isReadOnly: false,
    parallelSafety: 'unsafe',
    resultType: 'contextual',
    timeoutMs: 10_000,
    permission: {
      category: ToolCategory.SYSTEM,
      defaultPermission: ToolPermission.ASK,
      permissionReason: '修改本机编码 Agent 的配置 (改前自动备份, 可一键还原)',
      allowInAskMode: false,
    },
    function: (args: Args) => runAgentSettingsTool(args),
  };
}
