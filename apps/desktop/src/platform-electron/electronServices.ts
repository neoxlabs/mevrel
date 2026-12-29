/**
 * Electron platform services.
 *
 * Currently identical to Node services; split kept for future UI-specific overrides.
 */

import { createNodeServices } from '@mevrel/platform/platform/nodeServices.js';
import type { PlatformServices } from '@mevrel/platform/platform/services.js';
import { electronToolCapabilities } from '@mevrel/platform/platform/toolCapabilities.js';

export function createElectronServices(): PlatformServices {
  const base = createNodeServices();
  return {
    ...base,
    capabilities: electronToolCapabilities,
  };
}
