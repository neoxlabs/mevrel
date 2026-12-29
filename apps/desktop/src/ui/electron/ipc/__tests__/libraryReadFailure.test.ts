import { afterAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
const base = mkdtempSync(path.join(os.tmpdir(), 'neox-library-read-'));
const handlers = vi.hoisted(() => new Map<string, (...args: any[]) => any>());
vi.mock('../ipcMainBridged.js', () => ({ ipcMain: { handle: (name: string, handler: (...args: any[]) => any) => handlers.set(name, handler), on: vi.fn() } }));
vi.mock('../../lazyElectron.js', () => ({ lazyElectron: () => ({}) }));
vi.mock('../../../../platform-electron/storageService.js', () => ({ storageService: {} }));
vi.mock('@mevrel/core/runtime/modeHome.js', () => ({ getNeoxUserRoot: () => base }));
import { registerWorkspaceIpcHandlers } from '../workspaceHandlers.js';
afterAll(() => rmSync(base, { recursive: true, force: true }));
describe('文件库读取失败不是空列表', () => {
  it('空目录成功, 不存在目录及越界目录明确失败', async () => {
    registerWorkspaceIpcHandlers({ projectManager: {} as any });
    const read = handlers.get('library:list')!;
    const empty = path.join(base, 'empty'); mkdirSync(empty);
    expect(await read(null, empty)).toEqual({ files: [] });
    expect((await read(null, path.join(base, 'missing'))).error).toBeTruthy();
    expect((await read(null, path.dirname(base))).error).toBeTruthy();
  });
});
