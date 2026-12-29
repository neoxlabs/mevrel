import { parentPort } from 'node:worker_threads';
import { createRequire } from 'node:module';
import { agyWorkspaces, readAgyConversation, type SqliteOpen } from '../../../director/localUsage.js';

type Req = { id: number; op: 'conversation'; file: string; mtimeMs: number } | { id: number; op: 'workspaces'; base: string };

let open: SqliteOpen | null = null;
function opener(): SqliteOpen {
  if (open) return open;
  const require = createRequire(import.meta.url);
  let mod: any;
  try { mod = require('better-sqlite3-multiple-ciphers'); } catch { mod = require('better-sqlite3'); }
  const Database = mod.default ?? mod;
  open = (file: string) => new Database(file, { readonly: true, fileMustExist: true });
  return open;
}

parentPort?.on('message', (req: Req) => {
  try {
    if (req.op === 'conversation') {
      parentPort?.postMessage({ id: req.id, ok: true, value: readAgyConversation(opener(), req.file, req.mtimeMs) });
    } else {
      parentPort?.postMessage({ id: req.id, ok: true, value: [...agyWorkspaces(opener(), req.base)] });
    }
  } catch (err) {
    parentPort?.postMessage({ id: req.id, ok: false, error: String((err as Error)?.message ?? err) });
  }
});
