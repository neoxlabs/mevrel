import { describe, it, expect, beforeEach, vi } from 'vitest';

const targetActive = new Set<string>();
vi.mock('../targetModeTools.js', () => ({
  isTargetActive: (sid?: string | null) => !!sid && targetActive.has(sid),
}));
vi.mock('../../runtime/shell/chatSessionContext.js', () => ({
  getCurrentChatSessionId: () => 'sess-t',
}));

import { scheduleWakeupTool } from '../scheduleWakeupTool.js';
import { __resetScheduledWakeupRegistryForTest } from '../../runtime/shell/scheduledWakeupRegistry.js';
import {
  __resetBackgroundTaskNotifierForTest,
  getBackgroundTaskNotifier,
} from '../../runtime/shell/backgroundTaskNotifier.js';

const call = async (delaySeconds: number) =>
  JSON.parse(await (scheduleWakeupTool.function as any)({ delaySeconds, reason: 'next round', prompt: 'continue' }));

describe('schedule_wakeup with Target Mode', () => {
  beforeEach(() => {
    targetActive.clear();
    __resetScheduledWakeupRegistryForTest();
    __resetBackgroundTaskNotifierForTest();
  });

  it('delay 0 is skipped while the target loop is running', async () => {
    targetActive.add('sess-t');
    const out = await call(0);
    expect(out.skipped).toBe(true);
    expect(out.reason).toBe('target_loop_continues');
    expect(getBackgroundTaskNotifier().hasNotificationsFor('sess-t')).toBe(false);
  });

  it('delay 0 queues normally without an active target', async () => {
    const out = await call(0);
    expect(out.skipped).toBeUndefined();
    expect(getBackgroundTaskNotifier().hasNotificationsFor('sess-t')).toBe(true);
  });
});
