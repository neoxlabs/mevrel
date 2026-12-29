import { describe, it, expect } from 'vitest';
import { resolveApprovalPosture } from '../runnerApprovalModeUtils.js';

describe('resolveApprovalPosture', () => {
  it('dangerous: 无人值守, 且不挂硬闸 (一条都不弹是这一档的全部意义)', () => {
    expect(resolveApprovalPosture({ scopeMode: 'dangerous', strategyAutoApprove: false }))
      .toEqual({ autoApprove: true, attachUnattendedRiskGate: false });
  });

  it('manual: 一律走审批, 即使全局 agentMode 是 AUTO', () => {
    expect(resolveApprovalPosture({ scopeMode: 'manual', strategyAutoApprove: true }))
      .toEqual({ autoApprove: false, attachUnattendedRiskGate: false });
  });

  it('auto + 全局 AUTO: 不挂硬闸 —— critical 要走审批卡, 不是直接拒', () => {
    expect(resolveApprovalPosture({ scopeMode: 'auto', strategyAutoApprove: true }))
      .toEqual({ autoApprove: true, attachUnattendedRiskGate: false });
  });

  it('拿不到 scopeMode (SDK/headless) + 无人值守: 保留 critical 硬闸', () => {
    expect(resolveApprovalPosture({ scopeMode: undefined, strategyAutoApprove: true }))
      .toEqual({ autoApprove: true, attachUnattendedRiskGate: true });
  });

  it('拿不到 scopeMode 且不自动批准: 什么闸都不挂 (逐条问)', () => {
    expect(resolveApprovalPosture({ scopeMode: undefined, strategyAutoApprove: false }))
      .toEqual({ autoApprove: false, attachUnattendedRiskGate: false });
  });
});
