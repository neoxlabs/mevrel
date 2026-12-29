export const PROVIDER_EDIT_INTENT_KEY = 'neox-settings-edit-provider';
export const PROVIDER_EDIT_EVENT = 'neox:edit-provider';
const FRESH_MS = 8_000;

/** 读出并删掉意图; 过期 / 没有 → null */
export function takeProviderEditIntent(now = Date.now()): string | null {
  try {
    const raw = localStorage.getItem(PROVIDER_EDIT_INTENT_KEY);
    if (!raw) return null;
    localStorage.removeItem(PROVIDER_EDIT_INTENT_KEY);
    const v = JSON.parse(raw) as { id?: unknown; at?: unknown };
    if (typeof v?.id !== 'string' || typeof v?.at !== 'number' || now - v.at > FRESH_MS) return null;
    return v.id;
  } catch {
    return null;
  }
}
