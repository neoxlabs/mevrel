import { it, expect, vi } from 'vitest';
import { toolFingerprint } from '@mevrel/kernel/core/resumePoint.js';
import { repairMessageHistory } from '../repairMessageHistory.js';

const store = vi.hoisted(() => ({ messages: [] as any[], settled: [] as any[] }));
vi.mock('@mevrel/platform/platform/sessionContext.js', () => ({
  SessionContext: { get: () => ({
    getAll: () => store.messages,
    appendMessage: (role: string, content: string, _: string, _time: number, raw: any) =>
      store.messages.push({ role, content, raw }),
  }) },
}));
vi.mock('@mevrel/kernel/core/resumePoint.js', async original => ({
  ...await original<typeof import('@mevrel/kernel/core/resumePoint.js')>(),
  readResumePoint: () => ({ settled: store.settled }),
}));
vi.mock('../../store/PendingAskUserStore.js', () => ({
  getPendingAskUserStore: () => ({ listToolCallIdsBySession: () => new Set(['pending']) }),
}));

it('requires call identity and matching arguments, preserves pending questions and repairs once', () => {
  const calls = ['done', 'changed', 'missing', 'failed', 'pending'].map(id => ({
    id, function: { name: 'write_file', arguments: '{"a":1,"b":2}' },
  }));
  store.messages.push({ role: 'assistant', raw: { tool_calls: calls } });
  for (const id of ['done', 'changed', 'failed']) {
    store.settled.push({
      id, fingerprint: toolFingerprint('write_file', id === 'changed' ? '{}' : '{"b":2, "a":1}'),
      disposition: id === 'failed' ? 'failed' : 'succeeded',
    });
  }
  expect(repairMessageHistory('a').repairedToolCalls).toBe(4);
  expect(store.messages[1].content).toContain('<RECOVERED');
  for (const row of store.messages.slice(2)) expect(row.content).toContain('<INTERRUPTED');
  expect(repairMessageHistory('a').repairedToolCalls).toBe(0);
});
