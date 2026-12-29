import React from 'react';
import { useNeoxRuntime } from '../../../app/NeoxRuntimeContext';
import { ProviderBrandIcon, inferProviderBrand } from '../ProviderBrandIcon';
import { hubLogo } from '../../agentHub/hubLogos';
import { rowStepLegacyStep, type RowStep } from '../timelineRows';
import type { HistoryCellRow } from '../types';

/** 时间线里子 Agent 那一行: 返回它的模型 (空串 = 跟主 Agent 同款); 不是子 Agent 返回 null */
export function rowStepDelegationModel(s: RowStep): string | null {
  const c = (s as { kind?: string }).kind === 'cell'
    ? (s as HistoryCellRow).legacyContent
    : rowStepLegacyStep(s).content;
  return c && c.type === 'delegation' ? (c.model ?? '') : null;
}

export function useAgentModel(model?: string): string | undefined {
  const { selectedModel } = useNeoxRuntime();
  return model || selectedModel?.id || selectedModel?.name || undefined;
}

export const AgentBrandLogo: React.FC<{ model?: string; size?: number; fallback: React.ReactNode; className?: string; mono?: boolean }> = ({
  model, size = 15, fallback, className, mono,
}) => {
  const m = useAgentModel(model);
  if (mono) {
    const b = inferProviderBrand({ id: m ?? model ?? '', name: model ?? m ?? '' });
    return b === 'generic' ? <>{fallback}</> : <ProviderBrandIcon brand={b} size={size} className={className} />;
  }
  /* 本机外部 Agent (团队成员 model = codex / claude_code / pi …): 用它家自己的 logo, 不是底下模型厂商的 */
  const hub = hubLogo(model);
  if (hub) return <img src={hub} alt="" width={size} height={size} className={className} style={{ objectFit: 'contain' }} draggable={false} data-hub-logo={model} />;
  const brand = m ? inferProviderBrand({ id: m, name: m }) : 'generic';
  if (brand === 'generic') return <>{fallback}</>;
  return <ProviderBrandIcon brand={brand} size={size} className={className} />;
};
