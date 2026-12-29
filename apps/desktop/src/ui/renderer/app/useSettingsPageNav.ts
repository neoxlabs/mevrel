import { useCallback, useEffect } from 'react';
import { markSettingsIntent } from './settingsIntent';

export function useSettingsPageNav(setAgentPage: (page: 'settings') => void) {
  const handleOpenSettingsPage = useCallback((tab?: string) => {
    /* 目标页记进内存 (调用方自己先 setItem 再无参调进来的, 也在这里收走) —— 见 settingsIntent.ts */
    markSettingsIntent(tab);
    setAgentPage('settings');
  }, [setAgentPage]);

  useEffect(() => {
    const handler = (e: Event) => handleOpenSettingsPage((e as CustomEvent<{ tab?: string }>).detail?.tab);
    window.addEventListener('neox:open-settings', handler);
    return () => window.removeEventListener('neox:open-settings', handler);
  }, [handleOpenSettingsPage]);

  return handleOpenSettingsPage;
}
