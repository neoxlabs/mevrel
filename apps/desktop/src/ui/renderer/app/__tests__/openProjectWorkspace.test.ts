import { describe, expect, it, vi } from 'vitest';
import { openProjectWorkspace } from '../openProjectWorkspace';

describe('openProjectWorkspace', () => {
  it.each([
    '/Users/test/Neox/Code',
    '/Users/test/Neox/Work',
    '/Users/test/projects/merge-demo',
  ])('switches the current window to the selected session at %s', async (path) => {
    const focusExistingWorkspace = vi.fn(async () => true);
    const setWorkspace = vi.fn(async (_path: string) => {});

    await openProjectWorkspace(path, { inCurrentWindow: true, silent: true }, focusExistingWorkspace, setWorkspace);

    expect(focusExistingWorkspace).not.toHaveBeenCalled();
    expect(setWorkspace).toHaveBeenCalledExactlyOnceWith(path, true, true);
  });

  it('focuses an existing window when the user opens a project directly', async () => {
    const path = '/Users/test/Neox/Code';
    const focusExistingWorkspace = vi.fn(async () => true);
    const setWorkspace = vi.fn();

    await openProjectWorkspace(path, undefined, focusExistingWorkspace, setWorkspace);

    expect(focusExistingWorkspace).toHaveBeenCalledExactlyOnceWith(path);
    expect(setWorkspace).not.toHaveBeenCalled();
  });
});
