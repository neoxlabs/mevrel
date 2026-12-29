import { describe, it, expect } from 'vitest';
import { AGENT_MODES, getAgentModeLabel, isValidAgentMode, normalizeAgentMode, workLikeMode } from '../agentMode.js';
import { EDITION_AGENT_MODES } from '../editionModes.js';
import { audienceForAgentMode } from '../../shared/pluginModes.js';

describe('用途模式', () => {
  it('三个模式: 办公 / 编码 / Pilot', () => {
    expect([...AGENT_MODES]).toEqual(['work', 'code', 'pilot']);
    for (const m of AGENT_MODES) expect(isValidAgentMode(m)).toBe(true);
    expect(getAgentModeLabel('pilot')).toBe('领航');
  });

  it('下线的 legal 旧值: 按办公打开, 不再是合法模式', () => {
    expect(isValidAgentMode('legal')).toBe(false);
    expect(normalizeAgentMode('legal')).toBe(EDITION_AGENT_MODES.includes('work') ? 'work' : 'code');
    expect(audienceForAgentMode('legal')).toBe('work');
    expect(workLikeMode('pilot')).toBe('work');
  });

  it('非法值仍回落 code, 旧 assistant 仍归 work (发行版有办公时)', () => {
    expect(normalizeAgentMode('lawyer')).toBe('code');
    expect(normalizeAgentMode('assistant')).toBe(EDITION_AGENT_MODES.includes('work') ? 'work' : 'code');
    expect(normalizeAgentMode(null)).toBe('code');
  });

  it('发行版没有的模式归到编码', () => {
    for (const m of AGENT_MODES) {
      expect(normalizeAgentMode(m)).toBe(EDITION_AGENT_MODES.includes(m) ? m : 'code');
    }
    expect(EDITION_AGENT_MODES).toContain('code');
  });
});
