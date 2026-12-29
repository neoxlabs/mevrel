import React from 'react';

const PREFIX = 'nx-sfc:';
type UiStateApi = { uiStateGet?: (k: string) => Promise<{ value?: string | null }>; uiStateSet?: (k: string, v: string | null) => Promise<unknown> };
const api = (): UiStateApi => ((window as unknown as { neox?: UiStateApi }).neox ?? {});

function parse<T>(raw: string | null | undefined, initial: T, valid?: (v: unknown) => v is T): T {
  if (raw == null) return initial;
  try { const v: unknown = JSON.parse(raw); return valid ? (valid(v) ? v : initial) : (v as T); } catch { return initial; }
}

export function usePersistedState<T>(key: string, initial: T, valid?: (v: unknown) => v is T): [T, React.Dispatch<React.SetStateAction<T>>] {
  const [v, setV] = React.useState<T>(() => { try { return parse(localStorage.getItem(PREFIX + key), initial, valid); } catch { return initial; } });
  const touched = React.useRef(false);
  const first = React.useRef(true);
  React.useEffect(() => {
    let live = true;
    void api().uiStateGet?.(`sfc:${key}`).then((r) => {
      if (!live || touched.current || r?.value == null) return;
      setV(parse(r.value, initial, valid));
    }).catch(() => {});
    return () => { live = false; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  React.useEffect(() => {
    if (first.current) { first.current = false; return; }
    touched.current = true;
    const raw = v === initial || v == null ? null : JSON.stringify(v);
    try { if (raw == null) localStorage.removeItem(PREFIX + key); else localStorage.setItem(PREFIX + key, raw); } catch { /* 存不了就算了 */ }
    void api().uiStateSet?.(`sfc:${key}`, raw)?.catch?.(() => {});
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, v]);
  return [v, setV];
}

export const oneOf = <T extends string | number>(...xs: T[]) => (v: unknown): v is T => xs.includes(v as T);
