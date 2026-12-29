
import { approvalModeForScope, isPlanMode } from '@mevrel/core';
import { cliLogger } from '@mevrel/kernel/platform/cliLogger.js';
import type { HubAgent, HubAgentSettings } from './catalog.js';
import { permissionArgs, readUserRules, tierFromSession, type PermissionResult } from './permissionTier.js';
import { defaultConfigDir, vendorOfAgentId } from '../director/vendors.js';
import { projectAccountFor } from '../director/lineupTool.js';

export function dispatchPermission(
  agent: HubAgent,
  s: HubAgentSettings,
  ctx: { sessionId?: string; cwd: string },
): PermissionResult {
  const plan = (() => { try { return isPlanMode(); } catch { return false; } })();
  const want = plan ? 'readonly' : (s.permission ?? tierFromSession(approvalModeForScope(ctx.sessionId)));
  /* 仓库钉了这家的另一个账号 (V-05): 读那个账号的配置目录 */
  const vendor = vendorOfAgentId(agent.id);
  const pinned = vendor === 'codex' || vendor === 'claude' ? projectAccountFor(ctx.cwd, vendor) : null;
  const configDir = vendor === 'codex' || vendor === 'claude'
    ? (pinned && !pinned.isDefault ? pinned.configDir : defaultConfigDir(vendor))
    : undefined;
  const rules = readUserRules(agent.id, { cwd: ctx.cwd, configDir, profile: agent.supportsProfile ? s.profile?.trim() || undefined : undefined });
  const r = permissionArgs(agent.id, want, rules, agent.def.displayName.zh ?? agent.def.displayName.en);
  if ('capped' in r && r.capped) cliLogger.info('EXT_AGENT', `${agent.id}: 用户自己的配置更严 (${r.capped.from}), 权限档 ${want} → ${r.capped.to}`);
  return r;
}
