import { afterEach, describe, expect, it, vi } from 'vitest';
import { surfaceTabMenuItems, type SurfaceMenuTab } from './surfaceTabMenu';
import { localFileActionPath, runLocalFileAction } from '../../utils/localFileActions';
import { dispatchOpFailedFromError } from '../../components/notifyEvents';

vi.mock('../../components/notifyEvents', () => ({ dispatchOpFailedFromError: vi.fn() }));
vi.mock('../../utils/copyToClipboard', () => ({ copyToClipboard: vi.fn() }));

afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

describe('local file actions', () => {
  it('resolves drive, UNC, task-relative and macOS paths without changing filename case', () => {
    expect(localFileActionPath('C:\\案件\\My 文档.docx', 'D:/Other')).toBe('C:/案件/My 文档.docx');
    expect(localFileActionPath('\\\\server\\Share\\My 文档.docx', 'D:/Other')).toBe('//server/Share/My 文档.docx');
    expect(localFileActionPath('交付/My 文档.docx', 'D:/案件')).toBe('D:/案件/交付/My 文档.docx');
    expect(localFileActionPath('/Users/Example/My 文档.docx', '/other')).toBe('/Users/Example/My 文档.docx');
  });

  it.each(['…/draft.docx', 'file:///C:/draft.docx', 'https://example.test/draft.docx', 'C:draft.docx'])(
    'does not send an ambiguous or non-file target to the OS: %s', (path) => {
      expect(localFileActionPath(path, 'D:/案件')).toBeUndefined();
    },
  );

  it('calls the default OS opener and reports rejected or failed native actions', async () => {
    const open = vi.fn().mockResolvedValueOnce({ success: true }).mockResolvedValueOnce({ success: false, error: 'No default app' });
    const reveal = vi.fn().mockRejectedValue(new Error('File not found'));
    vi.stubGlobal('window', { neox: { surfaceOpenExternal: open, fsRevealInFinder: reveal } });
    const path = 'C:/案件/My 文档.docx';
    expect(await runLocalFileAction('open', path, false)).toBe(true);
    expect(open).toHaveBeenCalledWith(path);
    expect(await runLocalFileAction('open', path, false)).toBe(false);
    expect(dispatchOpFailedFromError).toHaveBeenCalledWith('Open file', expect.objectContaining({ message: 'No default app' }));
    expect(await runLocalFileAction('reveal', path, false)).toBe(false);
    expect(reveal).toHaveBeenCalledWith(path);
    expect(dispatchOpFailedFromError).toHaveBeenCalledWith('Show in folder', expect.objectContaining({ message: 'File not found' }));
  });
});

function tab(id: string, props?: Partial<SurfaceMenuTab>) {
  return { id, isActive: false, onActivate: vi.fn(), onClose: vi.fn(), ...props };
}

describe('Surface tab menu', () => {
  it('offers file actions only on file tabs and copy address only on web pages', () => {
    const doc = tab('doc', { filePath: 'C:/案件/起诉状.docx' });
    const web = tab('web', { webUrl: 'https://example.test/' });
    const tool = tab('tool');
    const ids = (target: SurfaceMenuTab) => surfaceTabMenuItems([doc, web, tool], target, true).map((item) => item.id);
    expect(ids(doc)).toContain('copy-path');
    expect(ids(doc)).toContain('open-file');
    expect(ids(doc)).toContain('reveal-file');
    expect(ids(web)).toContain('copy-address');
    expect(ids(web)).not.toContain('open-file');
    expect(ids(tool)).toEqual(['close-tab', 'close-others', 'close-right']);
  });

  it('closes only eligible tabs to the right and retains the clicked tab when closing the active one', () => {
    const left = tab('left');
    const target = tab('target');
    const right = tab('right', { isActive: true });
    const tool = tab('tool', { protectFromBulkClose: true });
    const web = tab('web', { bulkCloseGroup: 'browser' });
    const items = surfaceTabMenuItems([left, target, right, tool, web], target, true);
    items.find((item) => item.id === 'close-right')?.onClick?.();
    expect(right.onClose).toHaveBeenCalledOnce();
    expect(target.onActivate).toHaveBeenCalledOnce();
    for (const kept of [left, target, tool, web]) expect(kept.onClose).not.toHaveBeenCalled();
  });

  it('keeps pinned and nonclosable tabs when closing others, and disables empty bulk actions', () => {
    const keep = tab('keep', { isActive: true });
    const pinned = tab('pinned', { protectFromBulkClose: true });
    const left = tab('left');
    const noClose = tab('no-close', { onClose: undefined });
    const items = surfaceTabMenuItems([left, keep, pinned, noClose], keep, false);
    expect(items.find((item) => item.id === 'close-right')?.disabled).toBe(true);
    items.find((item) => item.id === 'close-others')?.onClick?.();
    expect(left.onClose).toHaveBeenCalledOnce();
    expect(pinned.onClose).not.toHaveBeenCalled();
    expect(keep.onClose).not.toHaveBeenCalled();
    expect(keep.onActivate).not.toHaveBeenCalled();
  });
});
