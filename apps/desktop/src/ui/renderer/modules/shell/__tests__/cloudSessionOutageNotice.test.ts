import { afterEach, expect, it, vi } from 'vitest';
import { useCloudSessions } from '../useCloudSessions';

vi.mock('react', () => ({
  useState: (value: unknown) => [value, vi.fn()],
  useRef: (current: unknown) => ({ current }),
  useEffect: vi.fn(),
  useCallback: (callback: unknown) => callback,
}));
vi.mock('../editionHooks', () => ({ getEditionHook: () => true }));
vi.mock('../../../hooks/useI18n', () => ({ getGlobalLanguage: () => 'zh' }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('does not keep showing retries for the same outage and re-arms after recovery', async () => {
  let result: { ok: boolean; status?: number; sessions?: unknown[] } = { ok: false, status: 503 };
  const listRemote = vi.fn(async () => result);
  const dispatchEvent = vi.fn();
  vi.stubGlobal('window', { dispatchEvent, neox: { cloudSession: { listRemote } } });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const { refresh } = useCloudSessions();

  await refresh();
  await refresh();
  expect(dispatchEvent).not.toHaveBeenCalled();
  for (let i = 0; i < 55; i++) await refresh();
  expect(listRemote).toHaveBeenCalledTimes(57);
  expect(dispatchEvent).toHaveBeenCalledTimes(1);
  expect(dispatchEvent.mock.calls[0][0].detail.message).not.toContain('57');

  result = { ok: true, sessions: [] };
  await refresh();
  result = { ok: false, status: 503 };
  for (let i = 0; i < 3; i++) await refresh();
  expect(dispatchEvent).toHaveBeenCalledTimes(2);

  result = { ok: false, status: 401 };
  await refresh();
  result = { ok: false, status: 503 };
  await refresh();
  expect(dispatchEvent).toHaveBeenCalledTimes(2);
});
