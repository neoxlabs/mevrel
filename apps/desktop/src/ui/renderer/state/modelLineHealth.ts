
const LINE_DOWN_CODES = new Set([
  'upstream.unavailable', 'upstream.circuit_open', 'upstream.bad_gateway', 'upstream.timeout',
  'upstream.empty_stream', 'upstream.bad_response', 'system.busy',
]);
export function isLineDownCode(code: string | undefined | null): boolean {
  return !!code && LINE_DOWN_CODES.has(code.trim());
}

const TTL_MS = 5 * 60_000;
const downAt = new Map<string, number>();
const listeners = new Set<() => void>();

function emit(): void {
  for (const l of listeners) {
    try { l(); } catch { /* ignore */ }
  }
}

export function noteModelLineDown(modelName: string | null | undefined, now = Date.now()): void {
  if (!modelName) return;
  const prev = downAt.get(modelName);
  downAt.set(modelName, now);
  if (!prev || now - prev > 5_000) emit();
}

export function isModelLineRecentlyDown(modelName: string | null | undefined, now = Date.now()): boolean {
  if (!modelName) return false;
  const t = downAt.get(modelName);
  if (t === undefined) return false;
  if (now - t > TTL_MS) {
    downAt.delete(modelName);
    return false;
  }
  return true;
}

export function subscribeModelLineHealth(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
