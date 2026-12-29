import { describe, it, expect, afterEach } from 'vitest';
import { buildInstructions } from '../systemPrompt.js';
import { appendModeTools, registerModeHarness, resetModeHarnesses } from '../modeHarness.js';
import { isEditionAgentMode } from '@mevrel/platform/runtime/agentMode.js';

const MARK = '【模式模块测试段】';
const base = { workDir: '/tmp/neox-mode-harness', skipEnvironment: true };
const fakeTool = (name: string) => ({ name, description: name, parameters: { type: 'object' as const, properties: {} }, function: async () => '' });

function registerModule() {
  registerModeHarness('pilot', {
    promptSections: [{ name: 'module-identity', compute: (lang) => (lang === 'zh' ? MARK : '[module test]') }],
    tools: () => [fakeTool('module_search'), fakeTool('readfile')],
  });
}

afterEach(() => resetModeHarnesses());

/* 只有编码模式的发行版 (开源版) 没有别的模式可报名, 整组不跑 */
describe.skipIf(!isEditionAgentMode('pilot'))('模式 harness', () => {
  it('别的模式: 模块报了名也一字不差', () => {
    for (const mode of ['work', 'code'] as const) {
      const before = buildInstructions({ ...base, agentMode: mode });
      registerModule();
      const after = buildInstructions({ ...base, agentMode: mode });
      expect(after).toBe(before);
      expect(after).not.toContain(MARK);
      resetModeHarnesses();
    }
  });

  it('报名的模式: 带上模块段 (layered / Codex 官方 / 极简 都带)', () => {
    const before = buildInstructions({ ...base, agentMode: 'pilot' });
    registerModule();
    const withModule = buildInstructions({ ...base, agentMode: 'pilot' });
    expect(before).not.toContain(MARK);
    expect(withModule).toContain(MARK);
    expect(buildInstructions({ ...base, agentMode: 'pilot', promptStyle: 'codex_official' })).toContain(MARK);
    expect(buildInstructions({ ...base, agentMode: 'pilot', promptStyle: 'lean' })).toContain(MARK);
  });

  it('工具只在报名的模式追加, 跟已有工具重名的不加', () => {
    registerModule();
    const existing = [fakeTool('readfile'), fakeTool('word_create')];
    expect(appendModeTools('work', existing).map((t) => t.name)).toEqual(['readfile', 'word_create']);
    expect(appendModeTools('pilot', existing).map((t) => t.name)).toEqual(['readfile', 'word_create', 'module_search']);
  });
});
