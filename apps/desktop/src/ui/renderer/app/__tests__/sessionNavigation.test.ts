import { describe, expect, it, vi } from 'vitest';
import type { Session } from '../../../shared/ipc';
import { beginSelection, selectNavigationSession } from '../sessionNavigation';

const row = (id: string, workspacePath = '/' + id): Session => ({
  id, name: id, workspacePath, modelId: 'fixture', messages: [], createdAt: 1, updatedAt: 1, totalTokens: 0, contextUsed: 0,
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function fixture() {
  const clock = { current: 0 };
  const activate = vi.fn();
  const reportReadError = vi.fn();
  const onSelected = vi.fn();
  const deps = (id: string, read: () => Promise<Session | null>, cached?: Session) => ({
    read, cached, activate, reportReadError, makeCloud: (path?: string) => row(id, path),
  });
  return { clock, activate, reportReadError, onSelected, deps };
}

describe('actual session selection path', () => {
  it.each(['local', 'missing', 'reject'])('slow A (%s) cannot overwrite cached B or navigate its workspace', async (outcome) => {
    const { clock, activate, onSelected, deps } = fixture();
    const a = deferred<Session | null>();
    const ensureMissing = vi.fn();
    const pending = selectNavigationSession(clock, 'A', deps('A', () => a.promise), { onSelected, ensureMissing });
    const readB = vi.fn();
    void selectNavigationSession(clock, 'B', deps('B', readB, row('B')), { onSelected });
    expect(activate).toHaveBeenCalledExactlyOnceWith(row('B'), 'cached');
    if (outcome === 'reject') a.reject(new Error('fixture')); else a.resolve(outcome === 'local' ? row('A') : null);
    await pending;
    expect(readB).not.toHaveBeenCalled();
    expect(ensureMissing).not.toHaveBeenCalled();
    expect(onSelected).toHaveBeenCalledExactlyOnceWith(row('B'), 'cached');
    expect(activate).toHaveBeenCalledTimes(1);
  });

  it('a local miss in React but a hit in SQLite is read once; both consumers use the actual image session', async () => {
    const { clock, activate, onSelected, deps } = fixture();
    const image = { ...row('image'), kind: 'image' as const };
    const read = vi.fn(async () => image);
    const ensureMissing = vi.fn();
    await selectNavigationSession(clock, 'image', deps('image', read), { onSelected, ensureMissing });
    expect(read).toHaveBeenCalledTimes(1);
    expect(ensureMissing).not.toHaveBeenCalled();
    expect(activate).toHaveBeenCalledExactlyOnceWith(image, 'local');
    expect(onSelected).toHaveBeenCalledExactlyOnceWith(image, 'local');
  });
  it.each(['home', 'new page'])('leaving for %s during cloud ensure cannot activate anything', async (destination) => {
    const { clock, activate, deps } = fixture();
    const ensure = deferred<{ workspacePath: string }>();
    const started = deferred<void>();
    let onPage = true;
    const read = vi.fn(async () => null);
    const pending = selectNavigationSession(clock, 'A', deps('A', read), {
      ensureMissing: () => { started.resolve(); return ensure.promise; }, isCurrent: () => onPage,
    });
    await started.promise;
    if (destination === 'home') beginSelection(clock); else onPage = false;
    ensure.resolve({ workspacePath: '/cloud' });
    await pending;
    expect(activate).not.toHaveBeenCalled();
    expect(read).toHaveBeenCalledTimes(1);
  });
  it('failed cloud ensure leaves the current session alone, while a confirmed cloud session uses its mapped project', async () => {
    const { clock, activate, deps } = fixture();
    const read = vi.fn(async () => null);
    await selectNavigationSession(clock, 'remote', deps('remote', read), { ensureMissing: async () => false });
    expect(activate).not.toHaveBeenCalled();
    await selectNavigationSession(clock, 'remote', deps('remote', read), { ensureMissing: async () => ({ workspacePath: '/mapped' }) });
    expect(activate).toHaveBeenCalledExactlyOnceWith(row('remote', '/mapped'), 'cloud');
  });
  it('two unresolved choices, newest first: a late first response is ignored', async () => {
    const { clock, activate, deps } = fixture();
    const a = deferred<Session | null>(), b = deferred<Session | null>();
    const first = selectNavigationSession(clock, 'A', deps('A', () => a.promise));
    const second = selectNavigationSession(clock, 'B', deps('B', () => b.promise));
    b.resolve(row('B')); await second; a.resolve(row('A')); await first;
    expect(activate).toHaveBeenCalledExactlyOnceWith(row('B'), 'local');
  });
});
