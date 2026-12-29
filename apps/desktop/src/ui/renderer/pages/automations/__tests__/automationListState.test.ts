import { describe, expect, it, vi } from 'vitest';
import { createAutomationList } from '../automationListState';
const job = { root: '/synthetic', id: '1', cron: '* * * * *', prompt: 'test', recurring: true };
function setup() {
  const ipc = {
    automationsList: vi.fn().mockResolvedValue([job]),
    automationsSetPaused: vi.fn().mockResolvedValue({ ok: true }),
    automationsDelete: vi.fn().mockResolvedValue({ ok: true }),
  };
  return { ipc, state: createAutomationList(() => ipc) };
}
describe('desktop automation list', () => {
  it('distinguishes missing bridge and IO failures from confirmed empty', async () => {
    const state = createAutomationList(() => undefined);
    await state.refresh();
    expect(state.snapshot()).toMatchObject({ jobs: null, loadFailed: true });
    const { ipc, state: list } = setup();
    await list.refresh();
    ipc.automationsList.mockRejectedValueOnce(Error('offline'));
    await list.refresh();
    expect(list.snapshot()).toMatchObject({ jobs: [job], loadFailed: true });
    ipc.automationsList.mockResolvedValueOnce([]);
    await list.refresh();
    expect(list.snapshot()).toMatchObject({ jobs: [], loadFailed: false });
  });
  it.each(['pause', 'resume', 'delete'] as const)('never reports refused %s mutation as success', async action => {
    const { ipc, state } = setup();
    await state.refresh();
    ipc.automationsSetPaused.mockResolvedValue({ ok: false });
    ipc.automationsDelete.mockResolvedValue({ ok: false });
    await state.change(job, action);
    expect(state.snapshot()).toMatchObject({ busy: false, actionFailed: action, jobs: [job] });
  });
  it('a stale read or failed refetch cannot undo a confirmed deletion', async () => {
    const { ipc, state } = setup();
    await state.refresh();
    let resolve!: (jobs: unknown[]) => void;
    ipc.automationsList.mockReturnValueOnce(new Promise(r => { resolve = r; }));
    const earlier = state.refresh();
    ipc.automationsList.mockRejectedValueOnce(Error('offline'));
    await state.change(job, 'delete');
    resolve([job]);
    await earlier;
    expect(state.snapshot()).toMatchObject({ jobs: [], loadFailed: true });
  });
  it('ignores a second action until the pending write and refresh finish', async () => {
    const { ipc, state } = setup();
    let resolve!: (result: unknown) => void;
    ipc.automationsSetPaused.mockReturnValueOnce(new Promise(r => { resolve = r; }));
    const paused = state.change(job, 'pause');
    await state.change(job, 'delete');
    expect(ipc.automationsDelete).not.toHaveBeenCalled();
    resolve({ ok: true });
    await paused;
  });
});
