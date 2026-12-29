import { describe, expect, it, vi } from 'vitest';
import { messageResults } from '../messageResults';
import type { MatchHit } from '../../../../shared/sessionSearch';

const hit = (id: string): MatchHit => ({
  sessionId: id, sessionName: id, sessionUpdatedAt: 1, messageId: 'm', messageRole: 'user',
  messageTimestamp: 1, snippet: id, matchStart: 0, matchEnd: id.length,
});

describe('search results, empty state and keyboard selection share the same query', () => {
  const previous = { query: 'alpha', hits: [hit('alpha')] };
  it.each(['alpha', 'beta'])('typing beta does not expose the old hit while deferred query is %s', deferred => {
    const local = vi.fn();
    expect(messageResults('beta', deferred, previous, true, local)).toEqual({ hits: [], pending: true });
    expect(local).not.toHaveBeenCalled();
  });
  it('waits for a response before showing “No results”; a successful empty response is authoritative', () => {
    const local = vi.fn(() => [hit('local')]);
    expect(messageResults('beta', 'beta', null, true, local)).toEqual({ pending: true, hits: [] });
    expect(messageResults('beta', 'beta', { query: 'beta', hits: [] }, true, local)).toEqual({ pending: false, hits: [] });
    expect(local).not.toHaveBeenCalled();
  });
  it('opens new hits, never the previous query', () => {
    expect(messageResults('beta', 'beta', { query: 'beta', hits: [hit('B')] }, true, vi.fn()))
      .toEqual({ pending: false, hits: [hit('B')] });
  });
  it.each([true, false])('uses the local fallback for failed/unavailable IPC (%s)', hasRemote => {
    expect(messageResults('beta', 'beta', { query: 'beta', hits: null }, hasRemote, () => [hit('local')]))
      .toEqual({ pending: false, hits: [hit('local')] });
  });
  it('empty query never claims to be searching or exposes old rows', () => {
    expect(messageResults('', 'alpha', previous, true, vi.fn())).toEqual({ hits: [], pending: false });
  });
});
