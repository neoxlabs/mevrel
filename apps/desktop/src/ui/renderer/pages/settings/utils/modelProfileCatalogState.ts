export type CatalogReadState = 'loading' | 'ready' | 'desktop-unavailable' | 'read-error' | 'cloud-not-applied';
export type CatalogViewState = CatalogReadState | 'membership-error';

export function classifyCatalogReadError(reason: unknown): CatalogReadState {
  const message = reason instanceof Error ? reason.message : String(reason);
  return /no handler registered for ['"]?model-profile:get-all/i.test(message) ? 'desktop-unavailable' : 'read-error';
}

export function catalogViewState(
  read: CatalogReadState, count: number, authenticated: boolean, membership: { loading: boolean; stale: boolean },
): CatalogViewState {
  if (read !== 'ready' || count > 0 || !authenticated) return read;
  return membership.loading ? 'loading' : membership.stale ? 'membership-error' : 'ready';
}
