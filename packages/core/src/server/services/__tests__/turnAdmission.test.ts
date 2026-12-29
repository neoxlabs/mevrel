import { expect, it } from 'vitest';
import { UserStopGate } from '../userStopGate.js';
import { executionFor } from '../sessionWaitingRegistry.js';

it('never treats legitimate automatic wakeups as a stop, but holds them after cancellation', () => {
  const gate = new UserStopGate();
  for (let n = 0; n < 1000; n++) expect(gate.admitAutomatic('a', n % 2 ? 'wake' : 'drain')).toBe(true);
  expect(gate.takeHeld('a')).toEqual([]);
  gate.onAbort('a');
  expect(gate.admitAutomatic('a', 'extra')).toBe(false);
  expect(gate.admitAutomatic('b', 'wake')).toBe(true);
  expect(gate.admitAutomatic('a', '<scheduled-task-fired>')).toBe(true);
  expect(gate.takeHeld('a')).toEqual(['extra']);
  expect(gate.admitAutomatic('a', 'wake')).toBe(true);
  gate.onAbort('a');
  expect(gate.admitAutomatic('a', 'late')).toBe(false);
  gate.onUserTurn('a');
  expect(gate.admitAutomatic('a', 'resume')).toBe(true);
});

it('serializes only matching sessions, drops pre-stop work and accepts new input after cleanup', async () => {
  const gate = new UserStopGate();
  const order: string[] = [];
  let release!: () => void;
  const owner = gate.dispatch('a', async () => {
    order.push('owner');
    await new Promise<void>(resolve => { release = resolve; });
    order.push('cleanup');
  });
  const stale = gate.dispatch('a', async () => { order.push('stale'); });
  gate.cancelQueued('a');
  const fresh = gate.dispatch('a', async () => { order.push('fresh'); });
  await gate.dispatch('b', async () => { order.push('b'); });
  expect(order).toEqual(['owner', 'b']);
  release();
  await Promise.all([owner, stale, fresh]);
  expect(order).toEqual(['owner', 'b', 'cleanup', 'fresh']);
});

it('treats only running as executing and preserves wait reasons', () => {
  expect(executionFor('running').executing).toBe(true);
  expect(executionFor('idle').executing).toBe(false);
  expect(executionFor('paused')).toEqual({ executing: false, blockedBy: 'pause' });
  expect(executionFor('awaiting_approval')).toEqual({ executing: false, blockedBy: 'approval' });
  expect(executionFor('awaiting_user')).toEqual({ executing: false, blockedBy: 'ask_user' });
});
