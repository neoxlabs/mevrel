import { describe, it, expect, beforeEach } from 'vitest';
import {
  BUILTIN_HARNESS_ID,
  __resetChatEnginesForTest,
  bindSessionHarness,
  getDefaultHarnessId,
  getSessionHarnessId,
  listRegisteredHarnesses,
  registerAgentHarness,
  registerChatEngineResolver,
  resolveActiveHarness,
  resolveChatEngine,
  setDefaultHarnessId,
} from '../chatEngines.js';
import { createMevrelBuiltinHarness } from '../mevrelHarness.js';

describe('@mevrel/core swappable AgentHarness integration', () => {
  beforeEach(() => {
    __resetChatEnginesForTest();
  });

  it('registers builtin Mevrel + opt-in Pi, OpenCode & Hermes harnesses and defaults to mevrel', () => {
    registerAgentHarness(createMevrelBuiltinHarness({ getSingleRuntime: () => null }));
    const ids = listRegisteredHarnesses().map((h) => h.id);
    expect(ids).toContain(BUILTIN_HARNESS_ID);
    expect(ids).toContain('pi');
    expect(ids).toContain('opencode');
    expect(ids).toContain('hermes');

    expect(getDefaultHarnessId()).toBe('mevrel');
    expect(resolveActiveHarness('s1', {})?.id).toBe('mevrel');
    expect(resolveChatEngine('s1', {})).toBeNull();
  });

  it('hot-swaps a session across mevrel → pi → opencode → hermes → mevrel without touching UI', () => {
    registerAgentHarness(createMevrelBuiltinHarness({ getSingleRuntime: () => null }));

    bindSessionHarness('s1', 'pi');
    expect(getSessionHarnessId('s1')).toBe('pi');
    expect(resolveActiveHarness('s1', {})?.id).toBe('pi');

    bindSessionHarness('s1', 'opencode');
    expect(resolveActiveHarness('s1', {})?.id).toBe('opencode');

    bindSessionHarness('s1', 'hermes');
    expect(resolveActiveHarness('s1', {})?.id).toBe('hermes');
    expect(resolveChatEngine('s1', {})?.id).toBe('hermes');

    expect(resolveActiveHarness('s1', { harnessId: 'mevrel' })?.id).toBe('mevrel');

    bindSessionHarness('s1', null);
    expect(resolveActiveHarness('s1', {})?.id).toBe('mevrel');
  });

  it('keeps legacy registerChatEngineResolver (@mevrel/orch) 100% compatible', async () => {
    registerAgentHarness(createMevrelBuiltinHarness({ getSingleRuntime: () => null }));
    registerChatEngineResolver((sid) =>
      sid === 'orch-s1'
        ? {
          id: 'claude_code',
          async runTurn() { return { text: 'from claude' }; },
        }
        : null,
    );

    const h = resolveActiveHarness('orch-s1', {});
    expect(h?.id).toBe('claude_code');
    const res = await h!.runTurn({
      sessionId: 'orch-s1',
      prompt: 'hi',
      signal: new AbortController().signal,
      emit: () => {},
    });
    expect(res.text).toBe('from claude');

    setDefaultHarnessId('hermes');
    expect(getDefaultHarnessId()).toBe('hermes');
    expect(resolveActiveHarness('other-session', {})?.id).toBe('hermes');
  });
});
