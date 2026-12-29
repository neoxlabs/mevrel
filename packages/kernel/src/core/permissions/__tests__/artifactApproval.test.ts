import { describe, it, expect, vi, beforeEach } from 'vitest';
import { PermissionManager, artifactApprovalKey } from '../PermissionManager.js';
import { ToolPermission, ToolCategory } from '../../../types/permissions.js';
import { __resetApprovalCacheForTest } from '../approvalCache.js';

const tool = (name: string) => ({
  name, description: name, category: ToolCategory.WRITE,
  parameters: { type: 'object', properties: {} }, execute: async () => ({ content: 'ok' }),
}) as any;

describe('按产物批 (F48 F115)', () => {
  beforeEach(() => __resetApprovalCacheForTest());

  it('每步都问档: 同一会话的 PPT 批一次, 后面加页 / 导出不再问; 换会话照问', async () => {
    const approvalHandler = vi.fn(async () => ({ approved: true, remember: false }));
    const pm = new PermissionManager({ approvalHandler, scopeModeResolver: () => 'manual' });
    for (const n of ['deck_begin', 'deck_add_slide', 'deck_export']) {
      pm.setToolPermission({ toolName: n, permission: ToolPermission.ASK, allowRemember: true });
    }
    await pm.checkPermission(tool('deck_begin'), {}, { scopeKey: 's1' });
    await pm.checkPermission(tool('deck_add_slide'), { index: 0 }, { scopeKey: 's1' });
    await pm.checkPermission(tool('deck_add_slide'), { index: 1 }, { scopeKey: 's1' });
    const last = await pm.checkPermission(tool('deck_export'), {}, { scopeKey: 's1' });
    expect(approvalHandler).toHaveBeenCalledTimes(1);
    expect(last.allowed).toBe(true);
    await pm.checkPermission(tool('deck_add_slide'), { index: 0 }, { scopeKey: 's2' });
    expect(approvalHandler).toHaveBeenCalledTimes(2);
  });

  it('拒绝不记: 下一次还问', async () => {
    const approvalHandler = vi.fn(async () => ({ approved: false, remember: false }));
    const pm = new PermissionManager({ approvalHandler, scopeModeResolver: () => 'manual' });
    pm.setToolPermission({ toolName: 'sheet_write_range', permission: ToolPermission.ASK, allowRemember: true });
    await pm.checkPermission(tool('sheet_write_range'), { a: 1 }, { scopeKey: 's1' });
    await pm.checkPermission(tool('sheet_write_range'), { a: 2 }, { scopeKey: 's1' });
    expect(approvalHandler).toHaveBeenCalledTimes(2);
  });

  it('每步都问档: 提问不用先批准 (问你一句话前不该先让你点允许)', async () => {
    const approvalHandler = vi.fn(async () => ({ approved: true, remember: false }));
    const pm = new PermissionManager({ approvalHandler, scopeModeResolver: () => 'manual' });
    const ask = { ...tool('ask_user'), category: ToolCategory.SYSTEM };
    const d = await pm.checkPermission(ask, { questions: [] }, { scopeKey: 's1' });
    expect(d.allowed).toBe(true);
    expect(approvalHandler).not.toHaveBeenCalled();
  });

  it('每步都问档点「一直允许」: 本会话这个工具不再问; 别的会话照问 (F52)', async () => {
    const approvalHandler = vi.fn(async () => ({ approved: true, remember: true }));
    const pm = new PermissionManager({ approvalHandler, scopeModeResolver: () => 'manual' });
    pm.setToolPermission({ toolName: 'execute_shell', permission: ToolPermission.ASK, allowRemember: true });
    const sh = { ...tool('execute_shell'), category: ToolCategory.EXECUTE };
    await pm.checkPermission(sh, { command: 'sleep 8' }, { scopeKey: 's1' });
    const again = await pm.checkPermission(sh, { command: 'sleep 9' }, { scopeKey: 's1' });
    expect(again.allowed).toBe(true);
    expect(approvalHandler).toHaveBeenCalledTimes(1);
    await pm.checkPermission(sh, { command: 'sleep 8' }, { scopeKey: 's2' });
    expect(approvalHandler).toHaveBeenCalledTimes(2);
  });

  it('key: 只认 deck_* / create_slides / sheet_*', () => {
    expect(artifactApprovalKey('deck_add_slide', 's')).toBe('deck:s');
    expect(artifactApprovalKey('sheet_set_cells', 's')).toBe('sheet:s');
    expect(artifactApprovalKey('write_file', 's')).toBeNull();
    expect(artifactApprovalKey('deck_add_slide', undefined)).toBeNull();
  });
});
