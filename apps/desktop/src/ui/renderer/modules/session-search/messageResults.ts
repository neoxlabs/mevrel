import type { MatchHit } from '../../../shared/sessionSearch';

export type MessageResponse = { query: string; hits: MatchHit[] | null };
const EMPTY: MatchHit[] = [];

/** An IPC reply belongs to the query that produced it. Comparing only with the
 * deferred value leaves a render where Enter/click can still open the old row. */
export function messageResults(
  query: string, deferred: string, remote: MessageResponse | null,
  hasRemote: boolean, local: () => MatchHit[],
): { hits: MatchHit[]; pending: boolean } {
  if (!query) return { hits: EMPTY, pending: false };
  if (query !== deferred || (hasRemote && remote?.query !== query)) {
    return { hits: EMPTY, pending: true };
  }
  return { hits: (hasRemote ? remote?.hits : null) ?? local(), pending: false };
}
