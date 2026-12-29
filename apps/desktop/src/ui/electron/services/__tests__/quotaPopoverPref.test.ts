import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: { once: vi.fn() }, BrowserWindow: class {}, Notification: { isSupported: () => false }, screen: {} }));
vi.mock('../devPreload.js', () => ({ resolveElectronPreloadPath: () => '' }));

const { pickTrayRow } = await import('../quotaPopover.js');

const rows = [
  { agentId: 'codex', usedPercent: 12, resetsAt: null },
  { agentId: 'claude_code', usedPercent: 64, resetsAt: null },
  { agentId: 'kimi_code', usedPercent: null, resetsAt: null },
];

describe('D-05 顶栏显示哪一家', () => {
  it('auto = 最紧那家', () => {
    expect(pickTrayRow(rows, { show: true, agent: 'auto' })?.agentId).toBe('claude_code');
  });
  it('钉了某家就它, 即使不是最紧', () => {
    expect(pickTrayRow(rows, { show: true, agent: 'codex' })?.agentId).toBe('codex');
  });
  it('钉的那家没数 → 不显示 (不偷偷换别家)', () => {
    expect(pickTrayRow(rows, { show: true, agent: 'kimi_code' })).toBeNull();
  });
  it('关掉 → 不显示', () => {
    expect(pickTrayRow(rows, { show: false, agent: 'auto' })).toBeNull();
  });
});
