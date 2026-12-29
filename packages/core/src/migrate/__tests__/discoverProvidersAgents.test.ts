/** 「从本机导入服务商」扫 Pi / OpenCode / Kimi Code 里配好的第三方接口 (11-25: A6 的 DeepSeek 扫不到) */
import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { discoverExternalProviders } from '../discoverProviders.js';

const KEY = 'sk-a6-0123456789abcdefghij';

function makeHome(): string {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'neox-byok-agents-'));
  fs.mkdirSync(path.join(home, '.pi', 'agent'), { recursive: true });
  fs.writeFileSync(path.join(home, '.pi', 'agent', 'models.json'), JSON.stringify({
    providers: { a6: { baseUrl: 'https://a6api.vip/v1', apiKey: KEY, api: 'openai-completions', models: [{ id: 'deepseek-v4.1-flash' }] } },
  }));
  fs.mkdirSync(path.join(home, '.config', 'opencode'), { recursive: true });
  fs.writeFileSync(path.join(home, '.config', 'opencode', 'opencode.jsonc'), `{
  // 注释
  "$schema": "https://opencode.ai/config.json",
  "provider": {
    "mid": { "name": "Mid", "npm": "@ai-sdk/openai-compatible", "options": { "baseURL": "https://mid.example.com/v1", "apiKey": "{env:MID_KEY}" }, "models": { "glm-5": {} } },
  },
}`);
  fs.mkdirSync(path.join(home, '.kimi'), { recursive: true });
  fs.writeFileSync(path.join(home, '.kimi', 'config.toml'), [
    'default_model = "k"', '[models.k]', 'provider = "moon"', 'model = "kimi-k3"',
    '[providers.moon]', 'type = "openai"', 'base_url = "https://api.moonshot.cn/v1"', `api_key = "${KEY}x"`,
    '[providers.member]', 'type = "kimi"', 'base_url = "https://api.kimi.com/coding/v1"', `api_key = "${KEY}y"`,
  ].join('\n'));
  return home;
}

describe('导入服务商: Pi / OpenCode / Kimi Code', () => {
  const home = makeHome();
  const list = discoverExternalProviders({ homeOverride: home, envOverride: {} });
  const by = (src: string) => list.filter((c) => c.source === src);

  it('Pi 的 A6: 端点 + 模型 + Key (掩码, 不带明文)', () => {
    const [a6] = by('Pi');
    expect(a6).toMatchObject({ baseUrl: 'https://a6api.vip/v1', protocol: 'openai', defaultModel: 'deepseek-v4.1-flash', hasKey: true });
    expect(a6.apiKey).toBeUndefined();
    expect(JSON.stringify(list)).not.toContain(KEY);
  });

  it('OpenCode 的 JSONC (注释 / 结尾逗号 / URL 里的 //) 能读; {env:XXX} 当缺 Key', () => {
    const [mid] = by('OpenCode');
    expect(mid).toMatchObject({ name: 'Mid', baseUrl: 'https://mid.example.com/v1', defaultModel: 'glm-5', hasKey: false });
  });

  it('Kimi: 第三方接口带上别名对应的模型; Kimi 会员登录不算', () => {
    const k = by('Kimi Code');
    expect(k).toHaveLength(1);
    expect(k[0]).toMatchObject({ baseUrl: 'https://api.moonshot.cn/v1', defaultModel: 'kimi-k3', hasKey: true });
  });

  it('includeSecrets 时才有明文 (只给主进程落盘那一刻用)', () => {
    const full = discoverExternalProviders({ homeOverride: home, envOverride: {}, includeSecrets: true });
    expect(full.find((c) => c.source === 'Pi')?.apiKey).toBe(KEY);
  });
});
