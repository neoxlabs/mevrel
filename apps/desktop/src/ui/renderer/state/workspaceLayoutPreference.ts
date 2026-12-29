import { useSyncExternalStore } from 'react';

export type WorkspaceLayout = 'edge' | 'cards';
const DEFAULT_LAYOUT: WorkspaceLayout = 'edge';
const STORAGE_KEY = 'neox.workspaceLayout';
const CHANGE_EVENT = 'neox:workspace-layout';
let fallback: WorkspaceLayout | undefined;

function getWorkspaceLayout(): WorkspaceLayout {
  if (fallback !== undefined) return fallback;
  try {
    return window.localStorage.getItem(STORAGE_KEY) === 'cards' ? 'cards' : DEFAULT_LAYOUT;
  } catch {
    return DEFAULT_LAYOUT;
  }
}

function setWorkspaceLayout(layout: WorkspaceLayout): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, layout);
    fallback = undefined;
  } catch {
    // The current window can still switch layouts when storage is unavailable.
    fallback = layout;
  }
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

function subscribe(onChange: () => void): () => void {
  const onStorage = (event: StorageEvent) => {
    if (event.key !== STORAGE_KEY && event.key !== null) return;
    fallback = undefined;
    onChange();
  };
  window.addEventListener(CHANGE_EVENT, onChange);
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener(CHANGE_EVENT, onChange);
    window.removeEventListener('storage', onStorage);
  };
}

export function useWorkspaceLayoutPreference(): readonly [WorkspaceLayout, (layout: WorkspaceLayout) => void] {
  const layout = useSyncExternalStore(subscribe, getWorkspaceLayout, () => DEFAULT_LAYOUT);
  return [layout, setWorkspaceLayout];
}
