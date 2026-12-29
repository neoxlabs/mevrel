import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setGlobalLanguage } from '../../hooks/useI18n';
import { getNotifyConfig, maybeNotifyTaskComplete, setNotifyConfig } from '../notifyStore';

describe('notification preferences as applied to real completion banners', () => {
  const notifyShow = vi.fn();
  beforeEach(() => {
    const db = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => db.get(k) ?? null,
      setItem: (k: string, v: string) => db.set(k, v),
    });
    vi.stubGlobal('window', { dispatchEvent: vi.fn(), neox: { notifyShow } });
    vi.stubGlobal('document', { hasFocus: () => false, documentElement: {} });
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 0, 1, 12));
    notifyShow.mockClear();
  });
  afterEach(() => {
    setGlobalLanguage('zh');
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('lets a user explicitly choose 22:00–07:00 and then turn it off', () => {
    const quiet = { enabled: true, start: '22:00', end: '07:00' };
    setNotifyConfig({ quietHours: quiet });
    expect(getNotifyConfig().quietHours).toEqual(quiet);
    setNotifyConfig({ quietHours: { ...quiet, enabled: false } });
    expect(getNotifyConfig().quietHours).toEqual({ ...quiet, enabled: false });
    setNotifyConfig({ sound: 'none' });
    expect(getNotifyConfig().quietHours.enabled).toBe(false);
  });

  it('uses the selected English UI language for success, failure, and unnamed sessions', () => {
    setGlobalLanguage('en');
    setNotifyConfig({ quietHours: { enabled: false, start: '22:30', end: '07:30' }, sound: 'none' });
    maybeNotifyTaskComplete({ sessionId: 'one', sessionTitle: 'New Chat' });
    expect(notifyShow).toHaveBeenLastCalledWith({ title: 'Task complete', body: 'New chat is ready', silent: true, tag: 'session:one' });
    vi.advanceTimersByTime(600);
    maybeNotifyTaskComplete({ failed: true, sessionTitle: 'My report' });
    expect(notifyShow).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'Task failed', body: 'My report' }));
    vi.advanceTimersByTime(600);
    maybeNotifyTaskComplete();
    expect(notifyShow).toHaveBeenLastCalledWith(expect.objectContaining({ body: 'Your session is ready' }));
  });
});
