
import * as fs from 'node:fs';
import * as path from 'node:path';
import { neoxHome } from '@mevrel/kernel/platform/neoxHome.js';
import { sanitizePrompt } from '@mevrel/platform/shared/piiFilter.js';

export const recordingsDir = () => neoxHome('director', 'recordings');

export function recordingEnabled(env: NodeJS.ProcessEnv = process.env, settingsFile = path.join(neoxHome('director'), 'settings.json')): boolean {
  if (env.NEOX_DIRECTOR_RECORD === '1') return true;
  try { return JSON.parse(fs.readFileSync(settingsFile, 'utf8'))?.record === true; } catch { return false; }
}

export type Recorder = { onRawLine(line: string): void; close(meta?: { ok?: boolean; cliVersion?: string }): string | null };

const NOOP: Recorder = { onRawLine() {}, close() { return null; } };

export function startRecorder(agentId: string, streamFormat: string, opts: { enabled?: boolean; dir?: string; now?: number } = {}): Recorder {
  if (!(opts.enabled ?? recordingEnabled())) return NOOP;
  const dir = opts.dir ?? recordingsDir();
  const stamp = new Date(opts.now ?? Date.now()).toISOString().replace(/[:.]/g, '-');
  const file = path.join(dir, `${agentId.replace(/[^\w-]/g, '_')}-${stamp}.ndjson`);
  const lines: string[] = [];
  let bytes = 0;
  return {
    onRawLine(line) {
      if (bytes > 8 * 1024 * 1024) return; /* 录像上限 8MB, 够回放用 */
      const clean = sanitizePrompt(line).output;
      lines.push(clean);
      bytes += clean.length + 1;
    },
    close(meta) {
      if (!lines.length) return null;
      try {
        fs.mkdirSync(dir, { recursive: true });
        const head = `# ${JSON.stringify({ agentId, streamFormat, ok: meta?.ok ?? null, cliVersion: meta?.cliVersion ?? null })}`;
        fs.writeFileSync(file, `${head}\n${lines.join('\n')}\n`, { mode: 0o600 });
        return file;
      } catch {
        return null;
      }
    },
  };
}
