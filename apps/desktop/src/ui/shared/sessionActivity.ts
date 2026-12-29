/** Push, pull and watchdog use the same definition. Legacy running includes waits. */
export function isExecuting(state?: { executing?: unknown; status?: unknown; running?: unknown } | null) {
  if (typeof state?.executing === 'boolean') return state.executing;
  if (typeof state?.status === 'string' && state.status) return state.status === 'running';
  return state?.running === true;
}

export function mergeRunningSessions(
  direct: ReadonlySet<string>, children: ReadonlySet<string>, teams: ReadonlyMap<string, number>,
): ReadonlySet<string> {
  if (!children.size && !teams.size) return direct;
  const merged = new Set([...direct, ...children]);
  for (const [id, live] of teams) if (live > 0) merged.add(id);
  return merged;
}

export function isSessionRunning(
  ids: ReadonlySet<string> | undefined, id: string, active?: string | null, streaming?: boolean,
) {
  return ids?.has(id) ?? (id === active && !!streaming);
}
