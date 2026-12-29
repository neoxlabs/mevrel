import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { EventEmitter } from 'events';
import {
  BackgroundTaskNotifier,
  __resetBackgroundTaskNotifierForTest,
  setBgTaskAutoResumeHandler,
  setBgTaskSessionActiveCheck,
} from '../backgroundTaskNotifier.js';
import type { ProcessManager, TrackedProcess } from '@mevrel/platform/platform/processManager.js';

const proc = (exitCode: number, lines: string[]) => ({
  pid: 21, command: 'npm view vite version', cwd: '/tmp', startTime: new Date(), status: exitCode === 0 ? 'completed' : 'failed',
  exitCode, endTime: new Date(), background: true, outputBuffer: lines,
}) as unknown as TrackedProcess;

describe('后台命令输出已读过', () => {
  let resume: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    __resetBackgroundTaskNotifierForTest();
    vi.useFakeTimers();
    resume = vi.fn(async () => {});
    setBgTaskAutoResumeHandler(resume);
    setBgTaskSessionActiveCheck(() => false);
  });
  afterEach(() => {
    setBgTaskAutoResumeHandler(null);
    setBgTaskSessionActiveCheck(null);
    vi.useRealTimers();
  });

  const run = async (read: string | null, p: TrackedProcess) => {
    const pm = new EventEmitter() as unknown as ProcessManager;
    const n = new BackgroundTaskNotifier();
    n.attach(pm);
    n.enterSession('s1');
    n.trackPid(21, 'npm view vite version');
    if (read !== null) n.noteOutputRead(21, read);
    (pm as unknown as EventEmitter).emit('process:exit', p);
    await vi.advanceTimersByTimeAsync(5_000);
  };

  it('读过、之后没新输出、exit 0 → 不唤起', async () => {
    await run('7.2.1', proc(0, ['7.2.1', '']));
    expect(resume).not.toHaveBeenCalled();
  });
  it('读过但后来又有新输出 → 照常唤起', async () => {
    await run('fetching…', proc(0, ['fetching…', 'added 120 packages']));
    expect(resume).toHaveBeenCalled();
  });
  it('读过但失败 → 照常唤起', async () => {
    await run('7.2.1', proc(1, ['7.2.1']));
    expect(resume).toHaveBeenCalled();
  });
  it('没读过 → 照常唤起', async () => {
    await run(null, proc(0, ['7.2.1']));
    expect(resume).toHaveBeenCalled();
  });
});
