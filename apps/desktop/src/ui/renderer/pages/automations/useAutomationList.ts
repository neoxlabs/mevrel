import { useMemo, useSyncExternalStore } from 'react';
import { createAutomationList, type AutomationBridge } from './automationListState';

export function useAutomationList() {
  const store = useMemo(() => createAutomationList(
    () => (window as unknown as { neox?: AutomationBridge }).neox,
  ), []);
  const snap = useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
  return { ...snap, load: store.refresh, change: store.change };
}
