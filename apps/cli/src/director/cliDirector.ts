import { setRuntimePluginBootstrap } from '@mevrel/core/tools/packs/toolPack.js';
import { syncDirectorPack } from '../../../desktop/src/director/directorPack.js';

let installed = false;

export function installCliDirector(): void {
  if (installed) return;
  installed = true;
  const sync = () => { try { syncDirectorPack(); } catch { /* 读不到开关 = 当关着, 不挡对话 */ } };
  setRuntimePluginBootstrap(sync);
  sync();
}
