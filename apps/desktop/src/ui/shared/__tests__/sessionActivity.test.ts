import { describe, expect, it } from 'vitest';
import { isExecuting, isSessionRunning, mergeRunningSessions } from '../sessionActivity';

describe('session activity', () => {
  it.each(['paused', 'idle', 'awaiting_user', 'awaiting_approval'])('excludes %s on legacy servers', status => {
    expect(isExecuting({ status, running: true })).toBe(false);
  });
  it('prefers explicit execution and falls back only for old snapshots', () => {
    expect(isExecuting({ executing: false, status: 'running' })).toBe(false);
    expect(isExecuting({ running: true })).toBe(true);
    expect(isExecuting({ status: 'running' })).toBe(true);
  });
  it('shares one set and does not re-add a stopped session due to stale streaming', () => {
    const direct = new Set(['a']);
    const ids = mergeRunningSessions(direct, new Set(['b']), new Map([['c', 1], ['d', 0]]));
    expect([...ids]).toEqual(['a', 'b', 'c']);
    expect([...direct]).toEqual(['a']);
    expect(isSessionRunning(ids, 'd', 'd', true)).toBe(false);
    expect(isSessionRunning(undefined, 'd', 'd', true)).toBe(true);
  });
});
