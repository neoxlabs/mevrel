import { EDITION_AGENT_MODES } from './editionModes.js';

/* 渲染层经 agentMode.js 取 (深引白名单里只有这一个入口) */
export { EDITION_AGENT_MODES };

export type AgentMode = 'work' | 'code' | 'pilot';

export const AGENT_MODES: readonly AgentMode[] = ['work', 'code', 'pilot'] as const;

/** 默认 code — 保持存量用户行为不变 (Neox 现有用户全是编码场景)。 */
export const DEFAULT_AGENT_MODE: AgentMode = 'code';

/** 已下线、按办公打开的旧模式值 */
const RETIRED_WORK_MODES: ReadonlySet<string> = new Set(['assistant', 'legal']);

export function isValidAgentMode(v: unknown): v is AgentMode {
  return v === 'work' || v === 'code' || v === 'pilot';
}

/** 本发行版有没有这个模式 (开源版只有编码) */
export function isEditionAgentMode(mode: AgentMode): boolean {
  return EDITION_AGENT_MODES.includes(mode);
}

/** 非法/缺省值一律归一到 code (fail-open 到全功能, 不静默降级到受限模式); 下线的旧模式归到 work;
 *  本发行版没有的模式归到 code。 */
export function normalizeAgentMode(v?: string | null): AgentMode {
  const mode: AgentMode = v && RETIRED_WORK_MODES.has(v) ? 'work' : isValidAgentMode(v) ? v : DEFAULT_AGENT_MODE;
  return isEditionAgentMode(mode) ? mode : DEFAULT_AGENT_MODE;
}

/** 按工具面 / 插件可见性看, Pilot 跟 Work 是同一类 (Pilot 多来电)。 */
export function workLikeMode(mode: AgentMode): 'work' | 'code' {
  return mode === 'code' ? 'code' : 'work';
}

export function getAgentModeLabel(mode: AgentMode, language: 'zh' | 'en' = 'zh'): string {
  const labels: Record<AgentMode, { zh: string; en: string }> = {
    work: { zh: '工作', en: 'Work' },
    code: { zh: '编码', en: 'Code' },
    pilot: { zh: '领航', en: 'Pilot' },
  };
  return labels[mode][language];
}
