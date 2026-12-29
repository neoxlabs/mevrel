/**
 * 把 Agent Hub 目录登记成团队可派的外部执行者 (跟插件声明的外部 Agent 同一条路, 来源名 `neox:agent-hub`)。
 * 派活那一刻再按 ~/.neox/agent-hub.json 套用户设置 (模型 / 配置档 / 关掉 / 权限档)。
 */

import { externalAgentRegistry } from '../plugins/externalAgent/externalAgentRegistry.js';
import { registerExternalAgentPack } from '../plugins/pluginIntegration.js';
import { HUB_AGENTS, hubAgent, resolveHubDefinition } from './catalog.js';
import { hubAgentSettings, modelPatchFile } from './settings.js';
import { CUSTOM_SOURCE, loadCustomAgents, toDefinition } from './customAgents.js';
import { toolPackRegistry } from '@mevrel/core/tools/packs/toolPack.js';
import type { PermissionResult } from './permissionTier.js';
import { dispatchPermission } from './dispatchPermission.js';

export const HUB_SOURCE = 'neox:agent-hub';

export function registerHubAgents(): number {
  externalAgentRegistry.setDefinitionResolver((def, ctx) => {
    const agent = hubAgent(def.id);
    if (!agent) return def;
    const s = hubAgentSettings(def.id);
    if (s.enabled === false) return null;
    /* 只在真派活时 (有 cwd) 算权限档; 判「能不能派」时用默认档 */
    let perm: PermissionResult | undefined;
    if (ctx?.cwd) {
      try { perm = dispatchPermission(agent, s, ctx); } catch { perm = { refused: `没读懂 ${agent.def.displayName.zh ?? agent.def.displayName.en} 的权限设置，这次没派。` }; }
      if ('refused' in perm) return perm;
    }
    return resolveHubDefinition(agent, s, (model) => modelPatchFile(def.id, model), perm && 'args' in perm ? perm.args : undefined);
  });
  const n = registerExternalAgentPack(HUB_SOURCE, HUB_AGENTS.map((a) => a.def), 'Agent Hub');
  return n + registerCustomAgents();
}

/** 用户自己加的命令行 Agent (V-03): 单独一个来源, 改了就整组重登 */
export function registerCustomAgents(): number {
  externalAgentRegistry.unregister(CUSTOM_SOURCE);
  toolPackRegistry.unregister(`extagent:${CUSTOM_SOURCE}`);
  const defs = loadCustomAgents().map(toDefinition);
  return defs.length ? registerExternalAgentPack(CUSTOM_SOURCE, defs, '自定义 Agent') : 0;
}
