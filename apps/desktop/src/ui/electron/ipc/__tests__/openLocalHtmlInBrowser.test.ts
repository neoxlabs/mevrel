import { EventEmitter } from 'node:events';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ spawn: vi.fn(), stat: vi.fn(), openPath: vi.fn() }));
vi.mock('node:child_process', async importOriginal => ({ ...await importOriginal<typeof import('node:child_process')>(), spawn: mocks.spawn }));
vi.mock('node:fs', async importOriginal => ({ ...await importOriginal<typeof import('node:fs')>(), promises: { stat: mocks.stat } }));
vi.mock('../openPathFallback.js', () => ({ openPathWithFallback: mocks.openPath }));
vi.mock('../../services/externalChrome/chromeLauncher.js', () => ({ findChromeExecutable: () => 'test-browser.exe' }));
import { openLocalHtmlInBrowser } from '../safeExternalOpen.js';

const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
const artifact = resolve('测试 & 法律', '报告 #1.htm');

beforeEach(() => {
  vi.resetAllMocks();
  mocks.stat.mockResolvedValue({ isFile: () => true });
});
afterEach(() => Object.defineProperty(process, 'platform', platform));

describe('openLocalHtmlInBrowser', () => {
  it('Windows: sends an encoded file URL as one visible browser argument', async () => {
    Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
    const child = Object.assign(new EventEmitter(), { unref: vi.fn() });
    mocks.spawn.mockImplementation(() => { queueMicrotask(() => child.emit('spawn')); return child; });
    await openLocalHtmlInBrowser(artifact);
    expect(mocks.spawn).toHaveBeenCalledWith('test-browser.exe', [pathToFileURL(artifact).href],
      { detached: true, stdio: 'ignore', windowsHide: false });
    expect(child.unref).toHaveBeenCalledOnce();
    expect(mocks.openPath).not.toHaveBeenCalled();
  });

  it('Windows: surfaces browser spawn errors', async () => {
    Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
    const child = new EventEmitter();
    mocks.spawn.mockImplementation(() => { queueMicrotask(() => child.emit('error', new Error('ENOENT'))); return child; });
    await expect(openLocalHtmlInBrowser(artifact)).rejects.toThrow('ENOENT');
  });

  it('does not launch scripts or directories as local HTML', async () => {
    await expect(openLocalHtmlInBrowser(resolve('cmd.exe'))).rejects.toThrow('absolute HTML');
    mocks.stat.mockResolvedValueOnce({ isFile: () => false });
    await expect(openLocalHtmlInBrowser(artifact)).rejects.toThrow('not a file');
    expect(mocks.spawn).not.toHaveBeenCalled();
  });

  it('preserves the existing system opener on macOS', async () => {
    Object.defineProperty(process, 'platform', { ...platform, value: 'darwin' });
    mocks.openPath.mockResolvedValue(null);
    await openLocalHtmlInBrowser(artifact);
    expect(mocks.openPath).toHaveBeenCalledWith(artifact);
    expect(mocks.spawn).not.toHaveBeenCalled();
  });
});
