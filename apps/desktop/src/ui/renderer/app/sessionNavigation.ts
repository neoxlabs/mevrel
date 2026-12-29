import type { Session } from '../../shared/ipc';

export interface SessionSelectionOptions {
  /** The host may have left for a different page while metadata was loading. */
  isCurrent?: () => boolean;
  /** A local miss may be a cloud-only session. A false result means do not navigate. */
  ensureMissing?: (isCurrent: () => boolean) => Promise<false | { workspacePath?: string }>;
  onSelected?: (session: Session, source: 'cached' | 'local' | 'cloud') => void;
}

export interface SelectionClock { current: number }
export function beginSelection(clock: SelectionClock): () => boolean {
  const ticket = ++clock.current;
  return () => ticket === clock.current;
}

/** One ordered boundary for sidebar, palette and notification navigation. A cached
 * selection commits synchronously; a stale IPC result cannot touch *any* UI state. */
export async function selectNavigationSession(
  clock: SelectionClock,
  id: string,
  deps: {
    cached?: Session;
    read: () => Promise<Session | null | undefined>;
    makeCloud: (workspacePath?: string) => Session;
    activate: (session: Session, source: 'cached' | 'local' | 'cloud') => void;
    reportReadError: (error: unknown) => void;
  },
  options?: SessionSelectionOptions,
): Promise<void> {
  const stillLatest = beginSelection(clock);
  const current = () => stillLatest() && (options?.isCurrent?.() ?? true);
  const read = async () => {
    try { return await deps.read(); }
    catch (err) { if (current()) deps.reportReadError(err); return null; }
  };
  const activate = (session: Session, source: 'cached' | 'local' | 'cloud') => {
    if (!current() || session.id !== id) return;
    deps.activate(session, source);
    options?.onSelected?.(session, source);
  };
  if (deps.cached) { activate(deps.cached, 'cached'); return; }
  const meta = await read();
  if (!current()) return;
  if (meta) { activate(meta, 'local'); return; }
  let path: string | undefined;
  if (options?.ensureMissing) {
    const result = await options.ensureMissing(current);
    if (!current() || !result) return;
    path = result.workspacePath;
    // Cloud materialization may have written actual metadata (kind, mode and workspace).
    const ensured = await read();
    if (!current()) return;
    if (ensured) { activate(ensured, 'local'); return; }
  }
  activate(deps.makeCloud(path), 'cloud');
}
