import { Worker } from 'node:worker_threads';
import { setAgyReader, type AgyReader } from '../../../director/localUsage.js';

let worker: Worker | null = null;
let seq = 0;
const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
let idle: ReturnType<typeof setTimeout> | null = null;

function stop(): void {
  const w = worker; worker = null;
  for (const p of pending.values()) p.reject(new Error('agy 扫描线程已退出'));
  pending.clear();
  void w?.terminate().catch(() => {});
}

function ensure(): Worker {
  if (worker) return worker;
  const w = new Worker(new URL('../workers/agyScanWorker.js', import.meta.url));
  w.unref();
  w.on('message', (m: { id: number; ok: boolean; value?: unknown; error?: string }) => {
    const p = pending.get(m.id); if (!p) return;
    pending.delete(m.id);
    if (m.ok) p.resolve(m.value); else p.reject(new Error(m.error ?? '读库失败'));
  });
  w.on('error', () => { stop(); setAgyReader(null); });
  w.on('exit', () => { if (worker === w) stop(); });
  worker = w;
  return w;
}

function call<T>(msg: Record<string, unknown>): Promise<T> {
  const w = ensure();
  if (idle) clearTimeout(idle);
  idle = setTimeout(stop, 60_000);
  (idle as { unref?: () => void }).unref?.();
  const id = ++seq;
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
    w.postMessage({ ...msg, id });
  });
}

const reader: AgyReader = {
  conversation: (file, mtimeMs) => call({ op: 'conversation', file, mtimeMs }),
  workspaces: (base) => call({ op: 'workspaces', base }),
};

export function installAgyScanWorker(): void {
  setAgyReader(reader);
}
