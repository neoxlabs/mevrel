/** A-19: OpenCode / Pi 接 DeepSeek —— 写进它们自己的配置, 别的不动, 先备份 */
import { describe, it, expect, beforeEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { setupDeepSeek, existingDeepSeek, parseJsonc } from '../deepseekSetup.js';

let home = '';
beforeEach(() => { home = fs.mkdtempSync(path.join(os.tmpdir(), 'nx-ds-')); });
const input = (o: Partial<Parameters<typeof setupDeepSeek>[1]> = {}) => ({ providerId: 'a6', name: 'A6', baseUrl: 'https://a6api.vip/v1', apiKey: 'sk-test', model: 'deepseek-v4.1-flash', home, ...o });

describe('OpenCode', () => {
  it('没有配置文件: 新建, provider + 顶层 model', () => {
    const r = setupDeepSeek('opencode', input());
    expect(r).toMatchObject({ ok: true, modelRef: 'a6/deepseek-v4.1-flash' });
    const j = JSON.parse(fs.readFileSync(path.join(home, '.config/opencode/opencode.json'), 'utf8'));
    expect(j.model).toBe('a6/deepseek-v4.1-flash');
    expect(j.provider.a6).toMatchObject({ npm: '@ai-sdk/openai-compatible', options: { baseURL: 'https://a6api.vip/v1', apiKey: 'sk-test' } });
    expect(Object.keys(j.provider.a6.models)).toEqual(['deepseek-v4.1-flash']);
    expect((fs.statSync(path.join(home, '.config/opencode/opencode.json')).mode & 0o777).toString(8)).toBe('600');
  });

  it('已有 .jsonc: 开头注释留着、别的渠道不动、原文件备份', () => {
    const dir = path.join(home, '.config/opencode');
    fs.mkdirSync(dir, { recursive: true });
    const orig = '// 我的配置\n{\n  "provider": { "other": { "options": { "baseURL": "https://x" }, "models": { "m": {} } } }, // 尾注释\n  "theme": "dark",\n}\n';
    fs.writeFileSync(path.join(dir, 'opencode.jsonc'), orig);
    const r = setupDeepSeek('opencode', input());
    expect(r.ok).toBe(true);
    const text = fs.readFileSync(path.join(dir, 'opencode.jsonc'), 'utf8');
    expect(text.startsWith('// 我的配置\n')).toBe(true);
    const j = parseJsonc(text);
    expect(j.theme).toBe('dark');
    expect(j.provider.other.options.baseURL).toBe('https://x');
    expect(j.provider.a6.options.apiKey).toBe('sk-test');
    expect(r.ok && r.backup && fs.readFileSync(r.backup, 'utf8')).toBe(orig);
    expect(existingDeepSeek('opencode', home)).toEqual([{ providerId: 'a6', name: 'A6', model: 'deepseek-v4.1-flash' }]);
  });

  it('坏 JSON 不动它', () => {
    const dir = path.join(home, '.config/opencode');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'opencode.json'), '{ nope');
    expect(setupDeepSeek('opencode', input()).ok).toBe(false);
    expect(fs.readFileSync(path.join(dir, 'opencode.json'), 'utf8')).toBe('{ nope');
  });
});

describe('Pi', () => {
  it('合并到 models.json: 同名渠道已有模型保留, 新模型追加', () => {
    const file = path.join(home, '.pi/agent/models.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ providers: { a6: { baseUrl: 'https://old', apiKey: 'old', api: 'openai-completions', models: [{ id: 'gpt-x' }] }, z: { baseUrl: 'https://z' } } }));
    const r = setupDeepSeek('pi', input());
    expect(r).toMatchObject({ ok: true, modelRef: 'a6/deepseek-v4.1-flash' });
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(j.providers.z).toEqual({ baseUrl: 'https://z' });
    expect(j.providers.a6.baseUrl).toBe('https://a6api.vip/v1');
    expect(j.providers.a6.models.map((m: { id: string }) => m.id)).toEqual(['gpt-x', 'deepseek-v4.1-flash']);
    /* 再配一次不重复加 */
    setupDeepSeek('pi', input());
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).providers.a6.models).toHaveLength(2);
  });

  it('参数校验: 渠道名 / 地址 / Key', () => {
    expect(setupDeepSeek('pi', input({ providerId: 'A 6' })).ok).toBe(false);
    expect(setupDeepSeek('pi', input({ baseUrl: 'ftp://x' })).ok).toBe(false);
    expect(setupDeepSeek('pi', input({ apiKey: ' ' })).ok).toBe(false);
    expect(fs.existsSync(path.join(home, '.pi/agent/models.json'))).toBe(false);
  });
});
