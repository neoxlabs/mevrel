/** E-07 原始配置只读给界面看: 密钥打码, 别的原样 */
import { describe, it, expect } from 'vitest';
import { redactConfigText } from '../agentProfile.js';

describe('redactConfigText', () => {
  it('TOML: 像密钥的键打码, env_key (变量名) / 布尔 / 数字不动', () => {
    const t = [
      'model = "gpt-6"',
      'experimental_bearer_token = "abc123secret"',
      'env_key = "OPENAI_API_KEY"',
      'requires_openai_auth = true',
      'model_context_window = 1000000',
      '# api_key = "sk-commented-out-12345678"',
    ].join('\n');
    const r = redactConfigText(t).split('\n');
    expect(r[0]).toBe('model = "gpt-6"');
    expect(r[1]).toBe('experimental_bearer_token = "•••"');
    expect(r[2]).toBe('env_key = "OPENAI_API_KEY"');
    expect(r[3]).toBe('requires_openai_auth = true');
    expect(r[4]).toBe('model_context_window = 1000000');
    expect(r[5]).not.toContain('sk-commented-out-12345678');
  });
  it('JSON: env 里的 TOKEN / KEY 打码; 值里长得像 sk- 的串也打码', () => {
    const t = '{\n  "env": {\n    "ANTHROPIC_AUTH_TOKEN": "tok-xyz",\n    "ANTHROPIC_BASE_URL": "https://x.y"\n  },\n  "note": "use sk-abcdefghijklmn here"\n}';
    const r = redactConfigText(t);
    expect(r).not.toContain('tok-xyz');
    expect(r).toContain('"ANTHROPIC_BASE_URL": "https://x.y"');
    expect(r).not.toContain('sk-abcdefghijklmn');
  });
});
