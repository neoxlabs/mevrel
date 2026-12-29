import React from 'react';
import { getEditionHook, useEditionCapabilities, type EditionCapability } from './editionHooks';
import { useI18n } from '../../hooks/useI18n';
import './capability-gate.css';

export type CapabilityStatus = 'on' | 'locked' | 'exhausted' | 'unknown';

/** 纯函数 (单测测这个) */
export function capabilityStatus(hasAccount: boolean, caps: Record<string, EditionCapability> | null, key: string): CapabilityStatus {
  if (!hasAccount) return 'on';
  const c = caps?.[key];
  if (!caps || !c) return 'unknown';
  if (!c.enabled) return 'locked';
  if (typeof c.limit === 'number' && c.limit >= 0 && (c.used ?? 0) >= c.limit) return 'exhausted';
  return 'on';
}

/** 常用功能的人话名字 —— 提示里说「当前套餐没有开通 XX」 */
const FEATURE_NAMES: Record<string, [string, string]> = {
  'mode.work': ['办公模式', 'Work mode'],
  'mode.code': ['编码模式', 'Code mode'],
  'mode.pilot': ['Pilot', 'Pilot'],
  /* 录音转写的云端能力位沿用旧名 (服务端 key 不改) */
  'legal.transcribe': ['录音转写', 'transcription'],
  'chat.web_search': ['联网搜索', 'web search'],
};

export function capabilityFeatureName(key: string, zh: boolean): string {
  const n = FEATURE_NAMES[key];
  return n ? (zh ? n[0] : n[1]) : (zh ? '这项功能' : 'this feature');
}

/** 纯函数: 状态 → 一句话 + 按钮文字 (on / unknown 返回 null) */
export function capabilityCopy(status: CapabilityStatus, feature: string, zh: boolean): { text: string; action: string } | null {
  if (status === 'locked') {
    return {
      text: zh ? `当前套餐没有开通${feature}` : `Your plan doesn't include ${feature}`,
      action: zh ? '开通' : 'Upgrade',
    };
  }
  if (status === 'exhausted') {
    return {
      text: zh ? `本期${feature}额度用完了` : `You've used all your ${feature} for this period`,
      action: zh ? '加购额度' : 'Get more',
    };
  }
  return null;
}

export function useCapability(key: string): { status: CapabilityStatus; info: EditionCapability | null } {
  const caps = useEditionCapabilities();
  const hasAccount = getEditionHook('hasAccount') as unknown as boolean;
  return { status: capabilityStatus(hasAccount, caps, key), info: caps?.[key] ?? null };
}

/** 开通 / 加购都去定价页 (功能额度跟套餐走, 不是余额充值) */
export function openCapabilityUpgrade(_status: CapabilityStatus): void {
  getEditionHook('openUpgradeUrl')('pricing');
}

/** 没开通 / 用完时的那一行 (一句人话 + 一个按钮); compact = 嵌在工具条里的窄版 */
export const CapabilityNotice: React.FC<{ status: CapabilityStatus; capability: string; feature?: string; compact?: boolean; className?: string }> = ({
  status, capability, feature, compact, className,
}) => {
  const { language } = useI18n();
  const zh = language === 'zh';
  const copy = capabilityCopy(status, feature ?? capabilityFeatureName(capability, zh), zh);
  if (!copy) return null;
  return (
    <div className={`nx-capgate${compact ? ' is-compact' : ''}${className ? ` ${className}` : ''}`} role="note" data-capability={capability} data-status={status}>
      <span className="nx-capgate__text">{copy.text}</span>
      <button type="button" className="nx-capgate__btn" onClick={() => openCapabilityUpgrade(status)}>{copy.action}</button>
    </div>
  );
};

/**
 * 包住要按套餐拦的一块: 开通了 (或还不知道) 照常渲染 children; 没开通 / 用完画提示。
 * keepChildren = 提示放在上面、children 照样渲染 (适合「看得到但用不了」的开关类, 由调用方自己置灰)。
 */
export const CapabilityGate: React.FC<{
  capability: string;
  feature?: string;
  compact?: boolean;
  keepChildren?: boolean;
  children?: React.ReactNode;
}> = ({ capability, feature, compact, keepChildren, children }) => {
  const { status } = useCapability(capability);
  if (status === 'on' || status === 'unknown') return <>{children}</>;
  return (
    <>
      <CapabilityNotice status={status} capability={capability} feature={feature} compact={compact} />
      {keepChildren ? children : null}
    </>
  );
};

export default CapabilityGate;
