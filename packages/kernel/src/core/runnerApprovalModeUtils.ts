
import type { ApprovalMode } from '../types/configTypes.js';

export interface ApprovalPosture {
  /** 本批工具是否走无人值守 (不逐条问用户)。 */
  autoApprove: boolean;
  /** 是否挂 critical-only 硬闸 (它排在 permission 之前, 命中即拒 + 终止本轮)。 */
  attachUnattendedRiskGate: boolean;
}

export interface ApprovalPostureInput {
  /** 本会话生效的审批档 (PermissionManager.getScopeMode)。undefined = 拿不到会话上下文。 */
  scopeMode: ApprovalMode | undefined;
  /** runner 自身 modeStrategy 的判断 (全局 agentMode 推出来的)。 */
  strategyAutoApprove: boolean;
}

export function resolveApprovalPosture(input: ApprovalPostureInput): ApprovalPosture {
  const { scopeMode, strategyAutoApprove } = input;
  const autoApprove = scopeMode === 'dangerous'
    ? true
    : scopeMode === 'manual'
      ? false
      : strategyAutoApprove;
  return {
    autoApprove,
    attachUnattendedRiskGate: autoApprove && scopeMode === undefined,
  };
}
