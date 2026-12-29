import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  spawn: vi.fn(), statSync: vi.fn(), openPath: vi.fn(), showItemInFolder: vi.fn(),
}));

vi.mock('node:child_process', () => ({ spawn: mocks.spawn }));
vi.mock('node:fs', () => ({ statSync: mocks.statSync }));
vi.mock('../../lazyElectron.js', () => ({
  lazyElectron: () => ({ openPath: mocks.openPath, showItemInFolder: mocks.showItemInFolder }),
}));

import { openPathWithFallback, revealPathWithFallback } from '../openPathFallback.js';

const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
const dir = 'E:\\中文目录 空格 & 符号';
const file = dir + '\\定位 测试.txt';
let child: EventEmitter & { unref: ReturnType<typeof vi.fn> };

beforeEach(() => {
  vi.resetAllMocks();
  Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
  mocks.statSync.mockReturnValue({ isDirectory: () => true });
  mocks.openPath.mockResolvedValue('');
  child = Object.assign(new EventEmitter(), { unref: vi.fn() });
  mocks.spawn.mockImplementation(() => {
    queueMicrotask(() => child.emit('spawn'));
    return child;
  });
});

afterEach(() => Object.defineProperty(process, 'platform', platform));

describe('Windows GUI opening', () => {
  it('opens a visible Explorer directly, without shell associations', async () => {
    expect(await openPathWithFallback(dir)).toBeNull();
    expect(mocks.openPath).not.toHaveBeenCalled();
    expect(mocks.spawn).toHaveBeenCalledWith('explorer.exe', [dir], {
      detached: true, stdio: 'ignore', windowsHide: false,
    });
    expect(child.unref).toHaveBeenCalledOnce();
  });

  it('reveals with a separate /select, argument and a visible Explorer', async () => {
    expect(await revealPathWithFallback(file)).toBeNull();
    expect(mocks.spawn).toHaveBeenCalledWith('explorer.exe', ['/select,', file], {
      detached: true, stdio: 'ignore', windowsHide: false,
    });
    expect(mocks.showItemInFolder).not.toHaveBeenCalled();
  });

  it('keeps the file fallback GUI visible when the default association fails', async () => {
    mocks.statSync.mockReturnValue({ isDirectory: () => false });
    mocks.openPath.mockResolvedValue('No application associated');
    expect(await openPathWithFallback(file)).toBeNull();
    expect(mocks.spawn).toHaveBeenCalledWith('rundll32.exe', ['url.dll,FileProtocolHandler', file], {
      detached: true, stdio: 'ignore', windowsHide: false,
    });
  });

  it('does not spawn a fallback when the default file open succeeds', async () => {
    mocks.statSync.mockReturnValue({ isDirectory: () => false });
    expect(await openPathWithFallback(file)).toBeNull();
    expect(mocks.openPath).toHaveBeenCalledWith(file);
    expect(mocks.spawn).not.toHaveBeenCalled();
  });

  it.each([openPathWithFallback, revealPathWithFallback])('rejects a missing path without a native dialog or a false success', async (open) => {
    mocks.statSync.mockImplementation(() => { throw new Error('ENOENT: missing path'); });
    expect(await open(file)).toContain('ENOENT');
    expect(mocks.openPath).not.toHaveBeenCalled();
    expect(mocks.showItemInFolder).not.toHaveBeenCalled();
    expect(mocks.spawn).not.toHaveBeenCalled();
  });

  it('reports an Explorer launch error', async () => {
    mocks.spawn.mockImplementation(() => {
      queueMicrotask(() => child.emit('error', new Error('spawn explorer.exe ENOENT')));
      return child;
    });
    expect(await openPathWithFallback(dir)).toContain('spawn explorer.exe ENOENT');
    expect(child.unref).not.toHaveBeenCalled();
  });
});

describe('other platforms', () => {
  beforeEach(() => Object.defineProperty(process, 'platform', { ...platform, value: 'darwin' }));

  it('keeps Electron open/reveal behavior without launching Windows programs', async () => {
    expect(await openPathWithFallback('/tmp/example')).toBeNull();
    expect(await revealPathWithFallback('/tmp/example')).toBeNull();
    expect(mocks.openPath).toHaveBeenCalledWith('/tmp/example');
    expect(mocks.showItemInFolder).toHaveBeenCalledWith('/tmp/example');
    expect(mocks.spawn).not.toHaveBeenCalled();
  });

  it('preserves the Electron failure reason', async () => {
    mocks.openPath.mockResolvedValue('Failed to open path');
    expect(await openPathWithFallback('/tmp/example')).toBe('Failed to open path');
    expect(mocks.spawn).not.toHaveBeenCalled();
  });
});
