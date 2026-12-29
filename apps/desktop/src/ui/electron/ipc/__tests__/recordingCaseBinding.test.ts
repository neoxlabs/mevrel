import { afterAll, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
const base = mkdtempSync(path.join(os.tmpdir(), 'neox-recording-dir-'));
const handlers = vi.hoisted(() => new Map<string, (...args: any[]) => any>());
let taskDir: string | null = null;
vi.mock('../ipcMainBridged.js', () => ({ ipcMain: { handle: (n: string, f: (...args: any[]) => any) => handlers.set(n, f), on: vi.fn() } }));
vi.mock('@mevrel/core/runtime/modeHome.js', () => ({ getNeoxUserRoot: () => base }));
vi.mock('@mevrel/platform/platform/database.js', () => ({ getDatabase: () => ({ getSessionTaskDir: () => taskDir }) }));
import { registerRecordingIpcHandlers } from '../recordingHandlers.js';
afterAll(() => rmSync(base, { recursive: true, force: true }));
describe('会议录音存放位置', () => {
  registerRecordingIpcHandlers();
  const open = () => handlers.get('recording:open')!;
  const close = () => handlers.get('recording:close')!;

  it('指定的文件夹优先于会话任务文件夹, 失效的文件夹不能静默改存别处', async () => {
    const target = path.join(base, 'project');
    taskDir = path.join(base, 'task');
    mkdirSync(target); mkdirSync(taskDir);
    const r = await open()(null, { sessionId: 's1', dir: target });
    expect(r.ok).toBe(true);
    expect(path.dirname(r.path)).toBe(target);
    expect(path.basename(r.path)).toMatch(/^会议录音-\d{8}-\d{4}/);
    await close()(null, r.id, {});
    const missing = await open()(null, { sessionId: 's1', dir: path.join(base, 'missing') });
    expect(missing.ok).toBe(false);
    expect(missing.error).toContain('重新选择');
  });

  it('没指定就落到会话任务文件夹, 再没有就落到产出物根下的 Recordings', async () => {
    taskDir = path.join(base, 'task');
    const a = await open()(null, { sessionId: 's1' });
    expect(path.dirname(a.path)).toBe(taskDir);
    await close()(null, a.id, {});
    taskDir = null;
    const b = await open()(null, {});
    expect(path.dirname(b.path)).toBe(path.join(base, 'Recordings'));
    await close()(null, b.id, {});
  });
});
