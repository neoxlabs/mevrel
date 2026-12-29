// Profile selection is independent from the model currently driving a chat.
export interface ProfileIdentity { providerId: string; model: string }
export function profileKey(entry?: ProfileIdentity | null): string {
  return entry ? JSON.stringify([entry.providerId, entry.model]) : '';
}

export function resolveProfileIndicator<T extends ProfileIdentity>(
  models: readonly T[], runtimeId: string | null | undefined, lastId: string | null,
  configured?: ProfileIdentity | null,
): { entry: T | null; source: 'runtime' | 'last' | 'default' } {
  const byId = (id?: string | null) => models.find(m => `${m.providerId}:${m.model}` === id) || null;
  // undefined means this surface has no composer (e.g. the welcome screen).
  // A mounted composer with no match, including an auto route, must not mark some other model current.
  if (runtimeId !== undefined) return { entry: byId(runtimeId), source: 'runtime' };
  const last = byId(lastId);
  return last ? { entry: last, source: 'last' }
    : { entry: models.find(m => profileKey(m) === profileKey(configured)) || null, source: 'default' };
}

export function indicatorLabel(source: 'runtime' | 'last' | 'default', zh: boolean): string {
  return source === 'runtime' ? (zh ? '正在用' : 'In use') : source === 'last'
    ? (zh ? '上次选用' : 'Last selected') : (zh ? '配置默认' : 'Configured default');
}

// A selection may change while an IPC read (or an older save/refresh) is outstanding.
export function latestRequest() {
  let serial = 0;
  return { start() { const n = ++serial; return () => n === serial; }, cancel() { ++serial; } };
}
