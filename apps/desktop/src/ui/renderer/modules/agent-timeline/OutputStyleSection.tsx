import React from 'react';

type StyleRow = { id: string; name: string; description: string; builtin: boolean };

const EVENT = 'neox:output-style';
let cachedCurrent: string | null = null;

export async function fetchStyles(): Promise<{ styles: StyleRow[]; current: string }> {
  const r = await (window as any).neox?.outputStyleList?.();
  const current = typeof r?.current === 'string' ? r.current : 'standard';
  cachedCurrent = current;
  return { styles: Array.isArray(r?.styles) ? r.styles : [], current };
}

export async function setOutputStyle(id: string): Promise<void> {
  const r = await (window as any).neox?.outputStyleSet?.(id);
  if (!r || r.success === false) throw new Error(r?.error || 'save failed');
  cachedCurrent = id;
  window.dispatchEvent(new CustomEvent(EVENT, { detail: id }));
}

export function useOutputStyle(): string {
  const [current, setCurrent] = React.useState(cachedCurrent ?? 'standard');
  React.useEffect(() => {
    let alive = true;
    if (cachedCurrent === null) void fetchStyles().then((r) => { if (alive) setCurrent(r.current); }).catch(() => {});
    const on = (e: Event) => setCurrent((e as CustomEvent<string>).detail);
    window.addEventListener(EVENT, on);
    return () => { alive = false; window.removeEventListener(EVENT, on); };
  }, []);
  return current;
}

/** 菜单行上的当前档名 (自定义风格显示它自己的名字) */
export function outputStyleLabel(id: string, isZh: boolean): string {
  const builtin: Record<string, [string, string]> = {
    standard: ['标准', 'Standard'],
    concise: ['简洁', 'Concise'],
    detailed: ['详细', 'Detailed'],
    code_only: ['只要代码', 'Code only'],
  };
  const hit = builtin[id];
  if (hit) return isZh ? hit[0] : hit[1];
  return id.startsWith('custom:') ? id.slice('custom:'.length) : id;
}

