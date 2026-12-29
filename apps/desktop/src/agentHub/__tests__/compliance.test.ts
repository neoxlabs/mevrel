import { describe, expect, it } from 'vitest';
import { complianceFindings, fixCompliance, type ComplianceHost } from '../compliance.js';

function host(files: Record<string, { text?: string; mode?: number }>, procs: string[] = []): ComplianceHost {
  return {
    home: '/h',
    readText: (p) => files[p]?.text ?? null,
    mode: (p) => (p in files ? files[p].mode ?? 0o644 : null),
    list: (d) => Object.keys(files).filter((p) => p.startsWith(`${d}/`) && !p.slice(d.length + 1).includes('/')).map((p) => p.slice(d.length + 1)),
    processes: () => procs,
  };
}

const agtools = (gui: unknown, accounts = 2, mode = 0o644) => ({
  '/h/.antigravity_tools/accounts.json': { text: JSON.stringify({ accounts: Array.from({ length: accounts }, (_, i) => ({ id: `a${i}`, disabled: false })) }), mode },
  '/h/.antigravity_tools/gui_config.json': { text: JSON.stringify(gui), mode },
  '/h/.antigravity_tools/accounts/a0.json': { text: '{}', mode },
});

describe('合规体检', () => {
  it('Antigravity Tools: 账号池 + 明文 token; 代理没开不报代理', () => {
    const ids = complianceFindings('antigravity', host(agtools({ proxy: { enabled: false, auth_mode: 'off', port: 8045 } }))).map((f) => f.id);
    expect(ids).toEqual(['agtools-pool', 'agtools-plain-token']);
  });

  it('代理开着 + 无鉴权 + 局域网 + 模型映射', () => {
    const fs = complianceFindings('antigravity', host(agtools({ proxy: { enabled: true, auth_mode: 'off', allow_lan_access: true, port: 8045, zai: { model_mapping: { 'claude-opus': 'glm-4.7' } } } }, 1, 0o600)));
    expect(fs.map((f) => f.id)).toEqual(['agtools-lan', 'agtools-noauth', 'agtools-swap']);
    expect(fs[2].detail.zh).toContain('claude-opus 映射成 glm-4.7');
  });

  it('代理配置关着但进程在跑也算开着', () => {
    const ids = complianceFindings('antigravity', host(agtools({ proxy: { enabled: false, auth_mode: 'off' } }, 1, 0o600), ['/Applications/Antigravity Tools.app/Contents/MacOS/antigravity_tools'])).map((f) => f.id);
    expect(ids).toEqual(['agtools-noauth']);
  });

  it('没装 Antigravity Tools = 合规', () => {
    expect(complianceFindings('antigravity', host({}))).toEqual([]);
  });

  it('Kimi: 有明文 Key 且 0644 才报; 0600 / 没 Key 不报', () => {
    const key = 'api_key = "sk-abc"\n';
    expect(complianceFindings('kimi_code', host({ '/h/.kimi-code/config.toml': { text: key, mode: 0o644 } })).map((f) => f.id)).toEqual(['kimi-plain-key']);
    expect(complianceFindings('kimi_code', host({ '/h/.kimi-code/config.toml': { text: key, mode: 0o600 } }))).toEqual([]);
    expect(complianceFindings('kimi_code', host({ '/h/.kimi-code/config.toml': { text: 'api_key = ""\n', mode: 0o644 } }))).toEqual([]);
  });

  it('CodeBuddy --serve --auth none 在跑', () => {
    expect(complianceFindings('workbuddy', host({}, ['node /x/codebuddy --serve --port 9 --auth none'])).map((f) => f.id)).toEqual(['codebuddy-serve-noauth']);
    expect(complianceFindings('workbuddy', host({}, ['node /x/codebuddy --serve --auth password']))).toEqual([]);
  });

  it('收紧权限只动认得的路径, 已经收紧的跳过', () => {
    const h = host({ ...agtools({ proxy: {} }), '/h/.antigravity_tools/accounts': { mode: 0o755 } });
    const done: Array<[string, number]> = [];
    const n = fixCompliance('agtools-plain-token', h, (p, m) => { done.push([p, m]); });
    expect(n).toBe(4);
    expect(done).toContainEqual(['/h/.antigravity_tools/accounts', 0o700]);
    expect(done).toContainEqual(['/h/.antigravity_tools/accounts/a0.json', 0o600]);
    expect(fixCompliance('kimi-plain-key', host({ '/h/.kimi-code/config.toml': { text: '', mode: 0o600 } }), () => { throw new Error('should not chmod'); })).toBe(0);
    expect(fixCompliance('nope', h, () => { throw new Error('x'); })).toBe(0);
  });
});

describe('E-09 Claude / Codex 改道', () => {
  const host2 = (files: Record<string, string>): ComplianceHost => ({
    home: '/h', readText: (p) => files[p] ?? null, mode: () => 0o600,
    list: (d) => (d === '/h' ? ['.claude', '.claude-bnb3', '.codex', '.codex-a6', 'Desktop'] : []), processes: () => [],
  });
  it('本机端口 = bad, 第三方 = warn, 官方 = 不报', () => {
    const h = host2({
      '/h/.claude/settings.json': JSON.stringify({ env: { ANTHROPIC_BASE_URL: 'http://127.0.0.1:8045' } }),
      '/h/.claude-bnb3/settings.json': JSON.stringify({ env: { ANTHROPIC_BASE_URL: 'https://relay.example.com' } }),
      '/h/.codex/config.toml': '[model_providers.x]\nbase_url = "https://api.openai.com/v1"\n',
      '/h/.codex-a6/config.toml': 'base_url = "http://localhost:8045/v1"\n',
    });
    expect(complianceFindings('claude_code', h).map((f) => [f.id, f.tone])).toEqual([['claude-local:.claude', 'bad'], ['claude-relay:.claude-bnb3', 'warn']]);
    expect(complianceFindings('codex', h).map((f) => f.id)).toEqual(['codex-local:.codex-a6']);
  });
});
