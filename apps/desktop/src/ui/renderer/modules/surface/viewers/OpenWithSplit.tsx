import React, { useCallback, useEffect, useState } from 'react';
import { ContextMenu, type ContextMenuItem } from '../../../components/ContextMenu';
import { dispatchHint } from '../../../components/notifyEvents';
import { useI18n } from '../../../hooks/useI18n';

export type OpenApp = { id: string; name: string; icon?: string };

const LAST_KEY = 'neox.openWith.last';
const cache = new Map<string, Promise<OpenApp[]>>();

export function listOpenApps(path: string): Promise<OpenApp[]> {
  let p = cache.get(path);
  if (!p) {
    p = (async () => {
      try {
        const r = await (window as any).neox?.surfaceListExternalApps?.(path);
        const apps = Array.isArray(r?.apps) ? (r.apps as Array<OpenApp & { exists: boolean }>) : [];
        const installed = apps.filter((a) => a.exists && a.id !== '__default__');
        const def = apps.find((a) => a.id === '__default__');
        return [...installed, ...(def ? [def] : [])].map(({ id, name, icon }) => ({ id, name, icon }));
      } catch {
        return [];
      }
    })();
    cache.set(path, p);
    if (cache.size > 200) cache.delete(cache.keys().next().value as string);
  }
  return p;
}

export async function openWithApp(path: string, appId: string, isZh: boolean): Promise<void> {
  const api = (window as any).neox;
  const r = appId === '__default__' ? await api?.surfaceOpenExternal?.(path) : await api?.surfaceOpenWith?.(path, appId);
  if (r?.success === false) dispatchHint(`${isZh ? '打开失败' : 'Could not open'}: ${String(r.error ?? '').slice(0, 120)}`, 'warning');
  else { try { localStorage.setItem(LAST_KEY, appId); } catch { /* 无痕 */ } }
}

export function pickPrimary(apps: OpenApp[]): OpenApp | undefined {
  let last: string | null = null;
  try { last = localStorage.getItem(LAST_KEY); } catch { /* 无痕 */ }
  return apps.find((a) => a.id === last) ?? apps[0];
}

const DefaultGlyph = () => (
  <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="M9.5 2.5h4v4M13.5 2.5 8 8M12 9.5v2.2a1.8 1.8 0 0 1-1.8 1.8H4.3a1.8 1.8 0 0 1-1.8-1.8V5.8A1.8 1.8 0 0 1 4.3 4h2.2" />
  </svg>
);

export const OpenWithSplit: React.FC<{
  path: string;
  /** ▾ 菜单里应用列表之后的其余动作 */
  extraItems?: ContextMenuItem[];
}> = ({ path, extraItems }) => {
  const { isZh } = useI18n();
  const [apps, setApps] = useState<OpenApp[] | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  useEffect(() => {
    let alive = true;
    setApps(null);
    void listOpenApps(path).then((a) => { if (alive) setApps(a); });
    return () => { alive = false; };
  }, [path]);
  const primary = apps ? pickPrimary(apps) : undefined;
  const openPrimary = useCallback(() => {
    void openWithApp(path, primary?.id ?? '__default__', isZh);
  }, [path, primary?.id, isZh]);
  const appLabel = (a: OpenApp) => (a.id === '__default__' ? (isZh ? '默认应用' : 'Default app') : a.name);
  const items: ContextMenuItem[] = [
    ...(apps ?? []).map((a) => ({
      id: `app-${a.id}`,
      label: appLabel(a),
      icon: a.icon ? <img className="sfc-owsplit__appicon" src={a.icon} alt="" draggable={false} /> : <DefaultGlyph />,
      onClick: () => { void openWithApp(path, a.id, isZh); },
    })),
    ...(extraItems && extraItems.length ? [{ separator: true } as ContextMenuItem, ...extraItems] : []),
  ];
  return (
    <span className="sfc-owsplit">
      <button
        type="button"
        className="sfc-owsplit__main"
        onClick={openPrimary}
        title={primary ? (isZh ? `用 ${appLabel(primary)} 打开` : `Open in ${appLabel(primary)}`) : (isZh ? '打开' : 'Open')}
      >
        {primary?.icon ? <img className="sfc-owsplit__appicon" src={primary.icon} alt="" draggable={false} /> : <DefaultGlyph />}
        <span className="sfc-owsplit__label">{isZh ? '打开' : 'Open'}</span>
      </button>
      <button
        type="button"
        className="sfc-owsplit__more"
        aria-label={isZh ? '更多打开方式' : 'More'}
        title={isZh ? '用其他应用打开 / 更多' : 'Open with… / more'}
        onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setMenu({ x: r.right - 220, y: r.bottom + 4 }); }}
      >
        <svg viewBox="0 0 12 12" width="10" height="10" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="m3 4.5 3 3 3-3" /></svg>
      </button>
      {menu && <ContextMenu position={menu} items={items} onClose={() => setMenu(null)} />}
    </span>
  );
};
