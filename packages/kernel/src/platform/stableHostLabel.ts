import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import * as os from 'node:os';

let cached: string | null = null;

export function stableHostLabel(): string {
  if (cached) return cached;
  cached = compute();
  return cached;
}

function compute(): string {
  try {
    if (process.platform === 'darwin') {
      const out = execFileSync('/usr/sbin/scutil', ['--get', 'ComputerName'], {
        encoding: 'utf-8',
        timeout: 3000,
      }).trim();
      if (out) return out;
    } else if (process.platform === 'win32') {
      const n = (process.env.COMPUTERNAME || '').trim();
      if (n) return n;
    } else {
      const n = readFileSync('/etc/hostname', 'utf-8').trim();
      if (n) return n;
    }
  } catch {
    /* 取不到就落到下面 */
  }
  /* 最后才用 os.hostname() —— 它会漂, 但总比空字符串好; 去掉 .local 后缀 */
  return os.hostname().replace(/\.local$/i, '') || 'Mevrel Device';
}
