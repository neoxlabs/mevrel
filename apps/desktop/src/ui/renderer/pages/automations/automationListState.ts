/** IPC mutations resolve to {ok:false} on a stale/missing task; rejection is not the only failure. */
export interface AutomationJob {
  root: string; id: string; cron: string; prompt: string; recurring: boolean;
  createdAt?: number; lastFiredAt?: number; paused?: boolean; sessionId?: string;
}

export type AutomationBridge = Partial<{
  automationsList: () => Promise<unknown>;
  automationsSetPaused: (root: string, id: string, paused: boolean) => Promise<unknown>;
  automationsDelete: (root: string, id: string) => Promise<unknown>;
}>;

type Problem = 'list' | 'pause' | 'resume' | 'delete';
type Snapshot = {
  jobs: AutomationJob[] | null;
  loadFailed: boolean;
  actionFailed: Exclude<Problem, 'list'> | null;
  busy: boolean;
};
export function errorLabel(reason: Problem, zh: boolean): string {
  const labels = {
    list: ['未能读取定时任务。', 'Could not load scheduled tasks.'],
    pause: ['未能暂停任务。', 'Could not pause the task.'],
    resume: ['未能恢复任务。', 'Could not resume the task.'],
    delete: ['未能删除任务。', 'Could not delete the task.'],
  };
  return labels[reason][zh ? 0 : 1];
}

export function createAutomationList(getBridge: () => AutomationBridge | undefined) {
  let snap: Snapshot = { jobs: null, loadFailed: false, actionFailed: null, busy: false };
  let revision = 0;
  const subs = new Set<() => void>();
  const patch = (s: Partial<Snapshot>) => {
    snap = { ...snap, ...s };
    for (const fn of subs) fn();
  };
  const refresh = async () => {
    const request = ++revision;
    try {
      const jobs = await getBridge()?.automationsList?.();
      if (!Array.isArray(jobs)) throw new Error('Missing list');
      if (request === revision) patch({ jobs, loadFailed: false });
    } catch {
      if (request === revision) patch({ loadFailed: true });
    }
  };
  const change = async (job: AutomationJob, action: 'pause' | 'resume' | 'delete') => {
    if (snap.busy) return;
    patch({ busy: true, actionFailed: null });
    try {
      const bridge = getBridge();
      const res = action === 'delete'
        ? await bridge?.automationsDelete?.(job.root, job.id)
        : await bridge?.automationsSetPaused?.(job.root, job.id, action === 'pause');
      if (!res || typeof res !== 'object' || !('ok' in res) || res.ok !== true) throw new Error('Not confirmed');
      ++revision; // an older read cannot undo a confirmed write
      const match = (x: AutomationJob) => x.root === job.root && x.id === job.id;
      if (snap.jobs) patch({ jobs: action === 'delete' ? snap.jobs.filter(x => !match(x)) :
        snap.jobs.map(x => match(x) ? { ...x, paused: action === 'pause' } : x) });
    } catch {
      patch({ actionFailed: action });
    } finally {
      // Reads may fail even when a write succeeded; keep its confirmed result in that case.
      await refresh();
      patch({ busy: false });
    }
  };
  return {
    snapshot: () => snap,
    subscribe: (fn: () => void) => { subs.add(fn); return () => { subs.delete(fn); }; },
    refresh, change,
  };
}
