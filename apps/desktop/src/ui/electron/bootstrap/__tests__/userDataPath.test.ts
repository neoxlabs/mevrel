import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveUserDataPath } from '../userDataPath.js';

const appData = resolve('test-app-data');

describe('Electron user-data-dir override', () => {
  it('preserves the existing distribution default without an explicit profile', () => {
    expect(resolveUserDataPath(appData, 'Neox', '')).toBe(join(appData, 'Neox'));
  });

  it('does not overwrite an explicit isolated dev/e2e profile with the installed profile', () => {
    const profile = resolve('test-profiles', '中文 空格 & dev', 'userdata');
    expect(resolveUserDataPath(appData, 'Neox', profile)).toBe(profile);
    expect(resolveUserDataPath(appData, 'Neox', profile)).not.toBe(join(appData, 'Neox'));
  });

  it('resolves a relative explicit profile using the same filesystem semantics as Electron', () => {
    expect(resolveUserDataPath(appData, 'Neox', './tmp/dev-userdata')).toBe(resolve('./tmp/dev-userdata'));
  });

  it('keeps other distribution defaults separate', () => {
    expect(resolveUserDataPath(appData, 'Other App', '')).toBe(join(appData, 'Other App'));
  });
});
