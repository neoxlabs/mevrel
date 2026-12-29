import { ipcMain } from 'electron';
import { promises as fs } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

const FILE = join('.neox', 'scheduled_tasks.json');

export interface AutomationJob {
  root: string;
  id: string;
  cron: string;
  prompt: string;
  recurring: boolean;
  createdAt?: number;
  lastFiredAt?: number;
  paused?: boolean;
  /** 建这条任务的会话 —— 到点把 prompt 派回这里; 定时任务页「打开会话」用 */
  sessionId?: string;
}

/** 只改扫得到的目录或家目录下的工作区里那一个 scheduled_tasks.json, 不接受任意路径 */
async function knownRoot(root: unknown): Promise<string | null> {
  if (typeof root !== 'string') return null;
  const target = resolve(root);
  const known = (await candidateRoots([])).includes(target) || target.startsWith(homedir() + '/');
  return known ? target : null;
}

async function candidateRoots(extra: unknown): Promise<string[]> {
  const { getNeoxUserRoot } = await import('@mevrel/core/runtime/modeHome.js');
  const base = getNeoxUserRoot();
  const roots = new Set<string>([join(base, 'Work'), join(base, 'Code')]);
  try {
    for (const d of await fs.readdir(join(base, 'Code'), { withFileTypes: true })) {
      if (d.isDirectory() && !d.name.startsWith('.')) roots.add(join(base, 'Code', d.name));
    }
  } catch { /* 没有 Code 目录 */ }
  try {
    const { getDatabase } = await import('@mevrel/platform/platform/database.js');
    for (const p of getDatabase().listSessionWorkspacePaths()) if (p) roots.add(resolve(p));
  } catch { /* 库没开: 只扫默认目录 */ }
  if (Array.isArray(extra)) for (const r of extra) if (typeof r === 'string' && r.trim()) roots.add(resolve(r));
  return [...roots];
}

async function readJobs(root: string): Promise<Record<string, unknown>[] | null> {
  try {
    const raw = JSON.parse(await fs.readFile(join(root, FILE), 'utf8'));
    return Array.isArray(raw) ? raw : null;
  } catch { return null; }
}

export function registerAutomationIpcHandlers(): void {
  ipcMain.handle('automations:list', async (_e, extraRoots?: unknown) => {
    const out: AutomationJob[] = [];
    for (const root of await candidateRoots(extraRoots)) {
      for (const j of (await readJobs(root)) ?? []) {
        if (typeof j.id !== 'string' || typeof j.cron !== 'string') continue;
        out.push({
          root, id: j.id, cron: j.cron, prompt: String(j.prompt ?? ''), recurring: j.recurring !== false,
          createdAt: typeof j.createdAt === 'number' ? j.createdAt : undefined,
          lastFiredAt: typeof j.lastFiredAt === 'number' ? j.lastFiredAt : undefined,
          paused: j.paused === true,
          sessionId: typeof j.sessionId === 'string' ? j.sessionId : undefined,
        });
      }
    }
    return out.sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
  });

  ipcMain.handle('automations:delete', async (_e, root: unknown, id: unknown) => {
    if (typeof id !== 'string') return { ok: false, error: 'bad args' };
    const target = await knownRoot(root);
    if (!target) return { ok: false, error: 'unknown root' };
    const jobs = await readJobs(target);
    if (!jobs) return { ok: false, error: 'not found' };
    const kept = jobs.filter((j) => j.id !== id);
    if (kept.length === jobs.length) return { ok: false, error: 'not found' };
    await fs.writeFile(join(target, FILE), JSON.stringify(kept, null, 2));
    return { ok: true };
  });

  /* 暂停 / 恢复 (12-03 定时任务页)。调度器每轮重读文件, 写完即生效。
   * 恢复时把 lastFiredAt 推到现在: 暂停期间错过的那些次不补跑 (不然一恢复就连跑一串) */
  ipcMain.handle('automations:setPaused', async (_e, root: unknown, id: unknown, paused: unknown) => {
    if (typeof id !== 'string' || typeof paused !== 'boolean') return { ok: false, error: 'bad args' };
    const target = await knownRoot(root);
    if (!target) return { ok: false, error: 'unknown root' };
    const jobs = await readJobs(target);
    const job = jobs?.find((j) => j.id === id);
    if (!jobs || !job) return { ok: false, error: 'not found' };
    if (paused) job.paused = true;
    else { delete job.paused; job.lastFiredAt = Date.now(); }
    await fs.writeFile(join(target, FILE), JSON.stringify(jobs, null, 2));
    return { ok: true };
  });
}
