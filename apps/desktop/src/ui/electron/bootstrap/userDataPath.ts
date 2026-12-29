import { join, resolve } from 'node:path';

/** Keep an explicit Electron profile isolated from the installed app's data and instance lock. */
export function resolveUserDataPath(appData: string, appName: string, explicitPath: string): string {
  return explicitPath ? resolve(explicitPath) : join(appData, appName);
}
