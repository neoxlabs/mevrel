import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { findWindowsApp, windowsInstallFs } from './windowsInstall.js';

/** Hub id → 桌面客户端的包名 (第一个找到的为准) */
export const AGENT_APPS: Record<string, readonly string[]> = {
  claude_code: ['Claude.app'],
  codex: ['Codex.app'],
  antigravity: ['Antigravity.app', 'Antigravity IDE.app'],
  zcode: ['ZCode.app'],
  workbuddy: ['WorkBuddy.app'],
  kimi_code: ['Kimi.app', 'Kimi Code.app'],
  kiro: ['Kiro.app'],
  /* M-07 官方桌面版 (download.deepseek.com); 用户自己编的同 bundle id 版本不在 /Applications, 不认 */
  deepseek_harness: ['DeepSeek Harness.app'],
};

export function findAgentApp(id: string, home = os.homedir(), exists: (p: string) => boolean = fs.existsSync, platform = process.platform): string | null {
  if (platform === 'win32') return findWindowsApp(id, process.env, home, exists === fs.existsSync ? windowsInstallFs : { ...windowsInstallFs, isFile: exists });
  if (platform !== 'darwin') return null;
  for (const name of AGENT_APPS[id] ?? []) {
    for (const dir of ['/Applications', path.posix.join(home, 'Applications')]) {
      const p = path.posix.join(dir, name);
      if (exists(p)) return p;
    }
  }
  return null;
}

/** For status/UI launches only; never hand a desktop registration to the CLI runner. */
export async function findAgentDesktop(id: string): Promise<string | null> {
  const file = findAgentApp(id);
  if (file || process.platform !== 'win32') return file;
  return (await import('./windowsStoreApps.js')).findPackagedApp(id);
}
