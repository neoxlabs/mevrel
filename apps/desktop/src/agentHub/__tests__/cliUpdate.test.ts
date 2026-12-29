/** C-22 CLI 新版: 包名 / 版本比较 / 只回有新版的 (假 fetch) */
import { describe, it, expect } from 'vitest';
import { cliUpdates, isNewer, npmPackageOf } from '../cliUpdate.js';

describe('cliUpdate', () => {
  it('npm 包名; 不是 npm 的不管', () => {
    expect(npmPackageOf('npm i -g @moonshot-ai/kimi-code')).toBe('@moonshot-ai/kimi-code');
    expect(npmPackageOf('npm i -g opencode-ai')).toBe('opencode-ai');
    expect(npmPackageOf('curl -fsSL https://x/install.sh | bash')).toBeNull();
  });
  it('版本比较 (预发布 < 正式)', () => {
    expect(isNewer('2.8.1', '2.1.1')).toBe(true);
    expect(isNewer('0.2.2-rc.5', '0.1.5-rc.3')).toBe(true);
    expect(isNewer('1.0.0', '1.0.0-rc.9')).toBe(true);
    expect(isNewer('1.0.0-rc.2', '1.0.0')).toBe(false);
    expect(isNewer('2.1.1', '2.1.1')).toBe(false);
  });
  it('只回有新版的那几家', async () => {
    const f = async (url: string) => ({ ok: true, json: async () => ({ version: url.includes('kimi') ? '2.8.1' : '0.144.5' }) });
    const r = await cliUpdates([{ id: 'kimi_code', version: '2.1.1' }, { id: 'codex', version: 'codex-cli 0.144.5' }, { id: 'antigravity', version: '1.5.18' }], f);
    expect(Object.keys(r)).toEqual(['kimi_code']);
    expect(r.kimi_code).toMatchObject({ current: '2.1.1', latest: '2.8.1', command: 'npm i -g @moonshot-ai/kimi-code@latest' });
  });
});
