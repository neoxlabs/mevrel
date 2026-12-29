import { describe, it, expect } from 'vitest';
import { ToolTreeEngine } from '../toolTreeEngine.js';
import type { Tool } from '@mevrel/kernel/types/index.js';

const mk = (name: string): Tool => ({
  name,
  description: `mock ${name}`,
  parameters: { type: 'object', properties: {} },
  isReadOnly: true,
  async function() { return `ok:${name}`; },
});

describe('ToolTreeEngine cache-safe preservePrefix promotion', () => {
  const ALWAYS = new Set(['search', 'readfile']);
  const DEFERRED = Array.from({ length: 24 }, (_, i) => `tool_${i}`);

  const build = () => new ToolTreeEngine(
    [mk('search'), mk('readfile'), ...DEFERRED.map(mk)],
    {
      alwaysActive: ALWAYS,
      categories: [{ id: 'extra', label: 'Extra', description: 'extra', toolNames: DEFERRED }],
    },
  );

  it('keeps model-visible tools[] byte-stable while making hidden-promoted tools executable', async () => {
    const engine = build();
    engine.promote(['tool_0', 'tool_1']);
    engine.freeze();

    const visibleBefore = engine.liveTools.filter((t) => !t.hiddenFromModel).map((t) => t.name);

    const added = engine.promote(['tool_5'], { force: true, preservePrefix: true });
    expect(added).toEqual(['tool_5']);

    // Model-visible tools[] prefix is 100% unchanged (zero prompt cache break)
    const visibleAfter = engine.liveTools.filter((t) => !t.hiddenFromModel).map((t) => t.name);
    expect(visibleAfter).toEqual(visibleBefore);

    // Runner still sees tool_5 in liveTools and can execute it natively
    const liveTool = engine.liveTools.find((t) => t.name === 'tool_5');
    expect(liveTool).toBeDefined();
    expect(liveTool?.hiddenFromModel).toBe(true);
    expect(await liveTool!.function({}, {} as any)).toBe('ok:tool_5');

    // Queued in pending so it merges into visible tools[] once cache goes cold
    expect(engine.getPendingUnlocks()).toContain('tool_5');
    // Meta tools remain at the tail
    expect(engine.liveTools.slice(-2).map((t) => t.name)).toEqual(['tool_search', 'call_tool']);
  });

  it('never LRU-evicts cached visible tools during frozen preservePrefix unlocks', () => {
    const engine = build();
    // Fill visible unlocked slots to MAX_UNLOCKED (15)
    engine.promote(DEFERRED.slice(0, 15));
    engine.freeze();

    const visibleBefore = engine.liveTools.filter((t) => !t.hiddenFromModel).map((t) => t.name);
    for (const name of DEFERRED.slice(15)) {
      engine.promote([name], { force: true, preservePrefix: true });
    }

    const visibleAfter = engine.liveTools.filter((t) => !t.hiddenFromModel).map((t) => t.name);
    expect(visibleAfter).toEqual(visibleBefore);
    // All 24 deferred tools are still callable in liveTools
    for (const name of DEFERRED) {
      expect(engine.liveTools.some((t) => t.name === name)).toBe(true);
    }
  });
});
