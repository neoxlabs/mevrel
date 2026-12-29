import { describe, expect, it } from 'vitest';
import { MCPClientManager } from '../clientManager.js';

describe('Wave 7 — Modern MCP Elicitation & Roots (CX-111 / CX-112)', () => {
  it('stores and returns workspace roots safely as defensive copies', () => {
    const mgr = new MCPClientManager({ workDir: '/tmp/neox-mcp-test' });
    mgr.setRoots([{ uri: 'file:///Users/dev/project', name: 'project' }]);
    const r = mgr.getRoots();
    expect(r).toEqual([{ uri: 'file:///Users/dev/project', name: 'project' }]);
    r[0].name = 'mutated';
    expect(mgr.getRoots()[0].name).toBe('project');
  });

  it('declines elicitation safely when no UI handler is registered', async () => {
    const mgr = new MCPClientManager({ workDir: '/tmp/neox-mcp-test' });
    const res = await mgr.handleElicitationRequest({
      serverId: 'github',
      message: 'Confirm repo name',
    });
    expect(res.action).toBe('decline');
    expect(res.error).toContain('No MCP elicitation');
  });

  it('validates required schema fields on accept and passes valid elicitation responses through', async () => {
    const mgr = new MCPClientManager({ workDir: '/tmp/neox-mcp-test' });
    mgr.setElicitationHandler(async () => ({
      action: 'accept',
      content: { repo: 'mevrel' },
    }));

    const missing = await mgr.handleElicitationRequest({
      serverId: 'github',
      message: 'Fill repo & branch',
      requestedSchema: { type: 'object', required: ['repo', 'branch'] },
    });
    expect(missing.action).toBe('cancel');
    expect(missing.error).toContain('branch');

    const ok = await mgr.handleElicitationRequest({
      serverId: 'github',
      message: 'Fill repo',
      requestedSchema: { type: 'object', required: ['repo'] },
    });
    expect(ok).toEqual({ action: 'accept', content: { repo: 'mevrel' } });
  });
});
