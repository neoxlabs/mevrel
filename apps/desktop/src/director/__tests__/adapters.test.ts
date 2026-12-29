/**
 * Director 共享适配层: 账号 / 能力表与版本闸 / 安装探测 / 登录与档位
 *   全部用临时目录, 不碰真实的 ~/.codex / ~/.claude / ~/.gemini。
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { accountEnv, accountId, claudeStateFile, defaultConfigDir, listAccounts, upsertStoredAccount, loadStoredAccounts, vendorOfAgentId } from '../vendors.js';
import { compareVersions, createFormatGuard, parseSemver, versionGate, CAPABILITIES } from '../capabilities.js';
import { classifyInstallPath, detectInstall, findInstall } from '../detect.js';
import { antigravityLogin, claudeLogin, codexLogin, decodeJwtPayload, detectLogin } from '../login.js';

let tmp: string;
beforeEach(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'director-adapters-')); });
afterEach(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

const jwt = (payload: object) =>
  `${Buffer.from('{"alg":"none"}').toString('base64url')}.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.c2ln`;

describe('vendors / accounts (V-04 / V-06)', () => {
  it('配置目录尊重 CODEX_HOME / CLAUDE_CONFIG_DIR, 否则用默认', () => {
    expect(defaultConfigDir('codex', {}, '/h')).toBe('/h/.codex');
    expect(defaultConfigDir('codex', { CODEX_HOME: '/x/codex-b' }, '/h')).toBe('/x/codex-b');
    expect(defaultConfigDir('claude', { CLAUDE_CONFIG_DIR: '~/.claude-bnb3' }, '/h')).toBe('/h/.claude-bnb3');
    expect(defaultConfigDir('antigravity', {}, '/h')).toBe('/h/.gemini');
  });

  it('账号 id = 厂商 + 目录 (home 写成 ~); 默认目录的 .claude.json 在 home 下', () => {
    expect(accountId('codex', '/h/.codex', '/h')).toBe('codex:~/.codex');
    expect(accountId('codex', '~/.codex-work', '/h')).toBe('codex:~/.codex-work');
    expect(claudeStateFile('/h/.claude', '/h')).toBe('/h/.claude.json');
    expect(claudeStateFile('/h/.claude-b', '/h')).toBe('/h/.claude-b/.claude.json');
    expect(accountEnv({ vendor: 'codex', configDir: '/a' })).toEqual({ CODEX_HOME: '/a' });
    expect(accountEnv({ vendor: 'antigravity', configDir: '/a' })).toEqual({});
  });

  it('同一家多账号并存; 不支持换目录的家只留默认账号', () => {
    const file = path.join(tmp, 'accounts.json');
    upsertStoredAccount({ vendor: 'codex', configDir: '/h/.codex-work', label: '公司号' }, file, '/h');
    upsertStoredAccount({ vendor: 'codex', configDir: '/h/.codex', planOverride: 'plus' }, file, '/h');
    upsertStoredAccount({ vendor: 'antigravity', configDir: '/elsewhere' }, file, '/h');
    const stored = loadStoredAccounts(file);
    const codex = listAccounts('codex', { env: {}, home: '/h', stored });
    expect(codex.map((a) => a.id)).toEqual(['codex:~/.codex', 'codex:~/.codex-work']);
    expect(codex[0]).toMatchObject({ isDefault: true, planOverride: 'plus' });
    expect(codex[1]).toMatchObject({ isDefault: false, label: '公司号' });
    expect(listAccounts('antigravity', { env: {}, home: '/h', stored }).map((a) => a.id)).toEqual(['antigravity:~/.gemini']);
  });

  it('Hub 的 agent id 认得出厂商', () => {
    expect(vendorOfAgentId('claude_code')).toBe('claude');
    expect(vendorOfAgentId('kimi_code')).toBe('kimi');
    expect(vendorOfAgentId('demo_agent')).toBeUndefined();
  });
});

describe('capabilities / 版本闸 (A-23 / A-24)', () => {
  it('能力表每家都有, 解析器名对得上 runner', () => {
    for (const row of Object.values(CAPABILITIES)) expect(row.streamFormat).toMatch(/json/);
    expect(CAPABILITIES.codex.settings.keys).toEqual(['model', 'model_reasoning_effort', 'approval_policy']);
    expect(CAPABILITIES.antigravity.settings.via).toBe('launch-flags');
  });

  it('版本串各种写法都认', () => {
    expect(parseSemver('codex-cli 0.144.5')).toEqual([0, 144, 5]);
    expect(parseSemver('1.5.10')).toEqual([1, 5, 10]);
    expect(parseSemver('2.1 (Claude Code)')).toEqual([2, 1, 0]);
    expect(parseSemver('nope')).toBeNull();
    expect(compareVersions('0.144.5', '0.110.0')).toBeGreaterThan(0);
  });

  it('太旧 → 一句话 + 升级命令; 认不出的版本串不拦', () => {
    expect(versionGate('codex', 'codex-cli 0.144.5')).toEqual({ ok: true, version: '0.144.5' });
    const old = versionGate('codex', 'codex-cli 0.98.0');
    expect(old.ok).toBe(false);
    if (!old.ok) {
      expect(old.code).toBe('too-old');
      expect(old.message).toContain('0.110.0');
      expect(old.message).toContain('npm i -g @openai/codex@latest');
    }
    expect(versionGate('codex', 'weird output').ok).toBe(true);
    /* 没设下限的家不拦 */
    expect(versionGate('antigravity', '0.0.1').ok).toBe(true);
  });

  it('formatGuard: 一串 JSON 一条没认出 = 格式变了; 认出一条就不算', () => {
    const g = createFormatGuard();
    for (let i = 0; i < 5; i++) g.note(true, false);
    expect(g.verdict('codex', '9.0.0')).toContain('输出格式变了');
    const ok = createFormatGuard();
    for (let i = 0; i < 5; i++) ok.note(true, i === 3);
    expect(ok.verdict('codex')).toBeNull();
    /* 太少的行 (刚起就挂) 不下结论 */
    const few = createFormatGuard();
    few.note(true, false);
    expect(few.verdict('codex')).toBeNull();
  });
});

describe('detect (A-01)', () => {
  it('PATH 优先, 其次常见位置 (npm 全局 / brew / App 自带 / 安装脚本)', () => {
    const have = new Set(['/h/.npm-global/bin/codex', '/Applications/Codex.app/Contents/Resources/codex-cli/bin/codex']);
    expect(findInstall('codex', { env: { PATH: '' }, home: '/h', exists: (p) => have.has(p) })).toEqual({ path: '/h/.npm-global/bin/codex', source: 'npm-global' });
    have.delete('/h/.npm-global/bin/codex');
    expect(findInstall('codex', { env: { PATH: '' }, home: '/h', exists: (p) => have.has(p) })?.source).toBe('bundled');
    expect(findInstall('antigravity', { env: { PATH: '' }, home: '/h', exists: (p) => p === '/h/.gemini/bin/agy' })).toEqual({ path: '/h/.gemini/bin/agy', source: 'installer' });
    expect(findInstall('codex', { env: { PATH: '/opt/homebrew/bin' }, home: '/h', exists: (p) => p === '/opt/homebrew/bin/codex' })?.source).toBe('brew');
  });

  it('来源按路径判', () => {
    expect(classifyInstallPath('/h/.npm-global/bin/claude', '/h')).toBe('npm-global');
    expect(classifyInstallPath('/opt/homebrew/bin/pi', '/h')).toBe('brew');
    expect(classifyInstallPath('/Applications/Codex.app/Contents/Resources/codex-cli/bin/codex', '/h')).toBe('bundled');
    expect(classifyInstallPath('/h/.local/bin/droid', '/h')).toBe('installer');
  });

  it('跑 --version 拿版本, 再过版本闸', async () => {
    const exists = (p: string) => p === '/h/.npm-global/bin/codex';
    const ok = await detectInstall('codex', { env: { PATH: '' }, home: '/h', exists, runVersion: async () => ({ ok: true, out: 'codex-cli 0.144.5\n' }) });
    expect(ok).toMatchObject({ installed: true, versionText: 'codex-cli 0.144.5', gate: { ok: true, version: '0.144.5' } });
    const old = await detectInstall('codex', { env: { PATH: '' }, home: '/h', exists, runVersion: async () => ({ ok: true, out: 'codex-cli 0.50.0' }) });
    expect(old.installed).toBe(true);
    expect(old.gate.ok).toBe(false);
    expect(old.reason).toContain('太旧');
    const broken = await detectInstall('codex', { env: { PATH: '' }, home: '/h', exists, runVersion: async () => ({ ok: false, out: '' }) });
    expect(broken.installed).toBe(false);
    const none = await detectInstall('pi', { env: { PATH: '' }, home: '/h', exists: () => false });
    expect(none).toMatchObject({ installed: false, reason: expect.stringContaining('pi') });
  });
});

describe('login / 档位 (A-02)', () => {
  it('JWT 只解负载段; 不是三段式就 null', () => {
    expect(decodeJwtPayload(jwt({ a: 1 }))).toEqual({ a: 1 });
    expect(decodeJwtPayload('a.b')).toBeNull();
    expect(decodeJwtPayload('x.!!!.y')).toBeNull();
    expect(decodeJwtPayload(undefined)).toBeNull();
  });

  it('Codex: ChatGPT 登录从 id_token 取 chatgpt_plan_type; 返回值里没有 token', () => {
    const dir = path.join(tmp, 'codex');
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'auth.json'), JSON.stringify({
      auth_mode: 'chatgpt',
      tokens: { id_token: jwt({ 'https://api.openai.com/auth': { chatgpt_plan_type: 'Pro' }, exp: 1 }), access_token: 'SECRET-ACCESS', refresh_token: 'SECRET-REFRESH' },
    }));
    const s = codexLogin({ configDir: dir, id: 'codex:x' });
    expect(s).toMatchObject({ loggedIn: 'yes', authKind: 'subscription', plan: 'pro', planSource: 'id_token' });
    expect(JSON.stringify(s)).not.toMatch(/SECRET|eyJ/);
  });

  it('Codex: 第三方 provider 当按量 Key; API key 登录; 没登录', () => {
    const dir = path.join(tmp, 'c2');
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'config.toml'), 'model_provider = "a6"\n[model_providers.a6]\nname = "A6"\nbase_url = "https://a6.example/v1"\nexperimental_bearer_token = "sk-SECRET"\n');
    const s = codexLogin({ configDir: dir, id: 'codex:c2' });
    expect(s).toMatchObject({ authKind: 'apiKey', provider: 'A6 · a6.example' });
    expect(JSON.stringify(s)).not.toContain('SECRET');
    fs.writeFileSync(path.join(dir, 'config.toml'), '');
    fs.writeFileSync(path.join(dir, 'auth.json'), JSON.stringify({ auth_mode: 'apikey', OPENAI_API_KEY: 'sk-SECRET' }));
    expect(codexLogin({ configDir: dir, id: 'x' })).toMatchObject({ loggedIn: 'yes', authKind: 'apiKey' });
    fs.rmSync(path.join(dir, 'auth.json'));
    expect(codexLogin({ configDir: dir, id: 'x' }).loggedIn).toBe('no');
  });

  it('Claude: 凭据文件里的 subscriptionType / rateLimitTier; 只有 oauthAccount 时档位不知道', () => {
    const dir = path.join(tmp, '.claude-b');
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'SECRET', subscriptionType: 'max', rateLimitTier: 'default_claude_max_20x' } }));
    const s = claudeLogin({ configDir: dir, id: 'claude:b' }, {}, tmp);
    expect(s).toMatchObject({ loggedIn: 'yes', authKind: 'subscription', plan: 'max', planTier: 'default_claude_max_20x', planSource: 'credentials-file' });
    expect(JSON.stringify(s)).not.toContain('SECRET');
    fs.rmSync(path.join(dir, '.credentials.json'));
    fs.writeFileSync(path.join(dir, '.claude.json'), JSON.stringify({ oauthAccount: { accountUuid: 'u', billingType: 'apple_subscription' } }));
    expect(claudeLogin({ configDir: dir, id: 'claude:b' }, {}, tmp)).toMatchObject({ loggedIn: 'yes', authKind: 'subscription', planSource: 'none' });
    /* 用户手选过档位 → 用手选的 (B-09) */
    expect(detectLogin({ id: 'claude:b', vendor: 'claude', configDir: dir, isDefault: false, planOverride: 'pro' }, { env: {}, home: tmp })).toMatchObject({ plan: 'pro', planSource: 'user' });
    expect(claudeLogin({ configDir: dir, id: 'x' }, { ANTHROPIC_BASE_URL: 'https://gw.example.com' }, tmp)).toMatchObject({ authKind: 'apiKey', provider: 'gw.example.com' });
  });

  it('agy: Key 优先; Google 登录在钥匙串里, 如实说判不了', () => {
    expect(antigravityLogin({ configDir: tmp, id: 'a' }, { GEMINI_API_KEY: 'k' })).toMatchObject({ authKind: 'apiKey', loggedIn: 'yes' });
    expect(antigravityLogin({ configDir: tmp, id: 'a' }, {})).toMatchObject({ loggedIn: 'unknown', note: expect.stringContaining('agy') });
    fs.mkdirSync(path.join(tmp, 'antigravity'));
    fs.writeFileSync(path.join(tmp, 'antigravity', 'installation_id'), 'x');
    expect(antigravityLogin({ configDir: tmp, id: 'a' }, {}).note).toContain('用过');
  });
});
