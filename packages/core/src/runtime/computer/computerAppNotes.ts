
import { computerExtensionRegistry } from './computerExtensionRegistry.js';
import './appSkillPacks.js';

export function appNotesFor(...apps: Array<string | undefined>): string | undefined {
  const packs = computerExtensionRegistry.matchAppPacks(...apps);
  if (!packs.length) return undefined;
  return packs.map((p) => p.note).join(' ');
}
