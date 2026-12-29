import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { kimiLogin } from '../login.js';

const dirWith = (toml?: string) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'nx-kimi-'));
  if (toml !== undefined) fs.writeFileSync(path.join(d, 'config.toml'), toml);
  return d;
};

describe('Kimi 登录识别 (A-21)', () => {
  it('没配模型 → 没登录', () => {
    expect(kimiLogin({ configDir: dirWith(), id: 'k' })).toMatchObject({ loggedIn: 'no' });
  });
  it('kimi.com / type=kimi → 会员订阅', () => {
    const d = dirWith('default_model = "k2"\n[models.k2]\nprovider = "kimi"\nmodel = "kimi-k2"\n[providers.kimi]\ntype = "kimi"\nbase_url = "https://api.kimi.com/coding/v1"\napi_key = "sk-secret"\n');
    const s = kimiLogin({ configDir: d, id: 'k' });
    expect(s).toMatchObject({ loggedIn: 'yes', authKind: 'subscription' });
    expect(JSON.stringify(s)).not.toContain('sk-secret');
  });
  it('其他接口 → 按量 Key, 标出是谁家', () => {
    const d = dirWith('default_model = "ds"\n[models.ds]\nprovider = "a6"\nmodel = "deepseek-v4.1-flash"\n[providers.a6]\ntype = "openai"\nbase_url = "https://a6api.vip/v1"\n');
    expect(kimiLogin({ configDir: d, id: 'k' })).toMatchObject({ authKind: 'apiKey', provider: 'a6 · a6api.vip' });
  });
});
