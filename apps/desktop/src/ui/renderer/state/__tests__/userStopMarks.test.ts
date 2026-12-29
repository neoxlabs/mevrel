import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearUserStopMark, markUserStopped, wasRecentlyStoppedByUser } from '../userStopMarks';

const SID = 'stop-window-fixture';
afterEach(() => { clearUserStopMark(SID); vi.restoreAllMocks(); });

describe('stop attribution uses independent text and tool windows', () => {
  it('a 6s-late token misses its 5s window without erasing the stop reason for a later tool error', () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(10_000);
    markUserStopped(SID);
    now.mockReturnValue(16_000);
    expect(wasRecentlyStoppedByUser(SID, 5_000)).toBe(false);
    expect(wasRecentlyStoppedByUser(SID)).toBe(true);
    expect(wasRecentlyStoppedByUser('other-session')).toBe(false);
    now.mockReturnValue(30_000);
    expect(wasRecentlyStoppedByUser(SID)).toBe(true);
    now.mockReturnValue(30_001);
    expect(wasRecentlyStoppedByUser(SID)).toBe(false);
  });

  it('the next turn clears both windows immediately', () => {
    markUserStopped(SID);
    clearUserStopMark(SID);
    expect(wasRecentlyStoppedByUser(SID, 5_000)).toBe(false);
    expect(wasRecentlyStoppedByUser(SID)).toBe(false);
  });
});
