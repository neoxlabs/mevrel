import { describe, it, expect } from 'vitest';
import { resolveCallToolDeltaUpgrade } from '../callToolDeltaUpgrade';

describe('call_tool streaming placeholder upgrade (17b)', () => {
  it('upgrades call_tool placeholder using explicit innerToolName', () => {
    expect(resolveCallToolDeltaUpgrade('call_tool', 'web_fetch', '')).toEqual({
      toolName: 'web_fetch',
      title: 'Web fetch',
    });
  });

  it('upgrades call_tool placeholder by parsing inner tool name from streamed JSON args', () => {
    expect(resolveCallToolDeltaUpgrade('call_tool', undefined, '{"name":"generate_image","args":{"prompt":')).toEqual({
      toolName: 'generate_image',
      title: 'Generate image',
    });
  });

  it('strips mcp__ prefix for MCP inner tools', () => {
    expect(resolveCallToolDeltaUpgrade('call_tool', 'mcp__github__list_issues', '')).toEqual({
      toolName: 'mcp__github__list_issues',
      title: 'github__list_issues',
    });
  });

  it('does not touch non-call_tool placeholders or unresolved partial JSON', () => {
    expect(resolveCallToolDeltaUpgrade('readfile', 'web_fetch', '')).toBeNull();
    expect(resolveCallToolDeltaUpgrade('call_tool', undefined, '{"na')).toBeNull();
    expect(resolveCallToolDeltaUpgrade('call_tool', 'call_tool', '')).toBeNull();
  });
});
