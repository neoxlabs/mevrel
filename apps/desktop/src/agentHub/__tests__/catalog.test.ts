import { describe, expect, it } from 'vitest';
import { HUB_AGENTS, hubAgent, resolveHubDefinition } from '../catalog.js';
import { antigravityAccount, miniToml, parseCodexRateLimits } from '../status.js';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isProxyUrl, publicSettings } from '../settings.js';
import { validateExternalAgents } from '../../plugins/externalAgent/validate.js';
import { buildArgs } from '../../plugins/externalAgent/runner.js';

describe('Agent Hub catalog', () => {
  it('has the agents the user asked for (Antigravity added 11-23 for Director, WorkBuddy 11-26)', () => {
    expect(HUB_AGENTS.map((a) => a.id)).toEqual(['claude_code', 'codex', 'antigravity', 'kimi_code', 'zcode', 'workbuddy', 'opencode', 'deepseek_harness', 'pi']);
  });

  it('every built-in definition passes the plugin validator except for the host-only fields', () => {
    for (const a of HUB_AGENTS) {
      const { hostPaths, hostEnv, ...rest } = a.def;
      const plain = { ...rest, argsTemplate: rest.argsTemplate.filter((x) => x !== '{{profile}}' && x !== '--profile' && x !== '{{permission}}') };
      expect(validateExternalAgents([plain]).errors, a.id).toEqual([]);
      void hostPaths; void hostEnv;
    }
  });

  it('plugins cannot smuggle host-only fields', () => {
    const zcode = hubAgent('zcode')!.def;
    const { errors } = validateExternalAgents([{ ...zcode, id: 'zc_copy' }]);
    expect(errors.some((e) => e.includes('hostPaths'))).toBe(true);
    expect(errors.some((e) => e.includes('hostEnv'))).toBe(true);
  });

  it('codex profile: set → --profile <name>; unset → the flag disappears', () => {
    const codex = hubAgent('codex')!;
    const withP = resolveHubDefinition(codex, { profile: 'neox-a6' });
    expect(buildArgs(withP.argsTemplate, { prompt: 'do it', workdir: '/w' })).toEqual(['exec', '--json', '--skip-git-repo-check', '--sandbox', 'workspace-write', '--profile', 'neox-a6', 'do it']);
    const without = resolveHubDefinition(codex, {});
    expect(buildArgs(without.argsTemplate, { prompt: 'do it', workdir: '/w' })).toEqual(['exec', '--json', '--skip-git-repo-check', '--sandbox', 'workspace-write', 'do it']);
  });

  it('chosen model becomes defaultModel; profile is ignored for agents that do not support it', () => {
    const pi = resolveHubDefinition(hubAgent('pi')!, { model: 'a6/deepseek-v4.1-flash', profile: 'x' });
    expect(pi.defaultModel).toBe('a6/deepseek-v4.1-flash');
    expect(pi.argsTemplate).not.toContain('x');
  });

  it('DSH: key + base go in as env, model as a --patch overlay before the task (headless has no --model)', () => {
    const d = resolveHubDefinition(hubAgent('deepseek_harness')!, { apiKey: 'k', apiBaseUrl: 'https://gw/v1', model: 'deepseek-v4-flash' }, (m) => `/p/${m}.yml`);
    expect(d.hostEnv).toMatchObject({ DEEPSEEK_API_KEY: 'k', DEEPSEEK_BASE_URL: 'https://gw/v1' });
    expect(d.argsTemplate).toEqual(['--profile', 'headless', '--patch', '/p/deepseek-v4-flash.yml', '{{prompt}}']);
    expect(d.defaultModel).toBeUndefined();
  });

  it('no 30-minute cut-off: built-in agents run as long as they need (11-15: runs take half a day)', () => {
    for (const a of HUB_AGENTS) expect(a.def.timeoutMs ?? 0).toBeGreaterThanOrEqual(24 * 60 * 60 * 1000);
  });

  it('proxy: custom → all proxy vars + NO_PROXY + Node switch; direct → blank them out; system → nothing', () => {
    const c = resolveHubDefinition(hubAgent('opencode')!, { proxyMode: 'custom', proxyUrl: 'socks5://127.0.0.1:7891' });
    expect(c.hostEnv).toMatchObject({ HTTPS_PROXY: 'socks5://127.0.0.1:7891', https_proxy: 'socks5://127.0.0.1:7891', ALL_PROXY: 'socks5://127.0.0.1:7891', NO_PROXY: expect.stringContaining('127.0.0.1'), NODE_USE_ENV_PROXY: '1' });
    const d = resolveHubDefinition(hubAgent('codex')!, { proxyMode: 'direct' });
    expect(d.hostEnv).toMatchObject({ HTTPS_PROXY: '', http_proxy: '', NO_PROXY: '' });
    expect(resolveHubDefinition(hubAgent('pi')!, {}).hostEnv).toBeUndefined();
  });

  it('proxy url check and masking for the UI', () => {
    expect(isProxyUrl('http://127.0.0.1:7890')).toBe(true);
    expect(isProxyUrl('socks5://u:p@host:1080')).toBe(true);
    expect(isProxyUrl('127.0.0.1:7890')).toBe(false);
    expect(isProxyUrl('ftp://h:21')).toBe(false);
    expect(isProxyUrl('http://h')).toBe(false);
    const p = publicSettings({ proxyMode: 'custom', proxyUrl: 'http://user:secret@h:8080', apiKey: 'k' });
    expect(JSON.stringify(p)).not.toContain('secret');
    expect(JSON.stringify(p)).not.toContain('"k"');
    expect(p.apiKeySet).toBe(true);
    /* 遮成字面的 •••, 不是 URL 编码后的 %E2%80%A2 —— 送回来保存时要认得出是遮过的 */
    expect(p.proxyUrl).toBe('http://•••@h:8080');
  });

  it('Codex effort becomes -c model_reasoning_effort before the prompt; unknown values are dropped', () => {
    const c = resolveHubDefinition(hubAgent('codex')!, { effort: 'high' });
    expect(c.argsTemplate.slice(-3)).toEqual(['-c', 'model_reasoning_effort="high"', '{{prompt}}']);
    expect(resolveHubDefinition(hubAgent('codex')!, { effort: 'max' }).argsTemplate).not.toContain('-c');
  });
});

describe('Codex 订阅额度 (本机会话日志里的 rate_limits)', () => {
  const line = (primary: unknown, secondary: unknown = null) => JSON.stringify({ type: 'event_msg', payload: { type: 'token_count', info: null, rate_limits: { limit_id: 'codex', primary, secondary, plan_type: 'plus' } } });
  it('取最后一条有窗口的; 5 小时 / 每周两个窗口', () => {
    const text = [line({ used_percent: 10, window_minutes: 300, resets_at: 1_800_000_000 }), line({ used_percent: 42.5, window_minutes: 300, resets_at: 1_800_000_100 }, { used_percent: 7, window_minutes: 10080, resets_at: 1_800_500_000 }), line(null)].join('\n');
    const r = parseCodexRateLimits(text)!;
    expect(r.plan).toBe('plus');
    expect(r.windows).toEqual([
      { label: '5 小时', usedPercent: 42.5, resetsAt: 1_800_000_100_000, windowMinutes: 300 },
      { label: '每周', usedPercent: 7, resetsAt: 1_800_500_000_000, windowMinutes: 10080 },
    ]);
  });
  it('全是空窗口 (第三方渠道 / 免费) → 没有', () => {
    expect(parseCodexRateLimits(line(null))).toBeNull();
    expect(parseCodexRateLimits('not json\n')).toBeNull();
  });
});

describe('miniToml', () => {
  it('reads top-level keys and dotted tables, never needs the secret values', () => {
    const t = miniToml('model = "gpt-x"\nmodel_provider = "a6" # comment\n\n[model_providers.a6]\nbase_url = "https://a6.example/v1"\nname = "A6"\n');
    expect(t[''].model).toBe('gpt-x');
    expect(t[''].model_provider).toBe('a6');
    expect(t['model_providers.a6'].base_url).toBe('https://a6.example/v1');
  });
});

describe('Antigravity 账号 (agy 命令行)', () => {
  it('Key 优先; 有凭证文件 = Google 账号; 什么都没有 = 还没登录 (只看文件名不读内容)', () => {
    const home = mkdtempSync(join(tmpdir(), 'agy-home-'));
    expect(antigravityAccount(home, {}).account).toEqual({ kind: 'none', label: '运行一次 agy 登录' });
    mkdirSync(join(home, '.gemini', 'antigravity-cli'), { recursive: true });
    writeFileSync(join(home, '.gemini', 'antigravity-cli', 'settings.json'), '{}');
    expect(antigravityAccount(home, {}).account.kind).toBe('none');
    writeFileSync(join(home, '.gemini', 'antigravity-cli', 'oauth_creds.json'), '{}');
    expect(antigravityAccount(home, {}).account).toEqual({ kind: 'subscription', label: 'Google 账号' });
    expect(antigravityAccount(home, { GEMINI_API_KEY: 'k' }).account).toEqual({ kind: 'apiKey', label: 'Gemini API Key' });
  });

  it('catalog: agy 没装时给安装命令, 登录走 agy 本身', () => {
    const a = hubAgent('antigravity')!;
    expect(a.install.command).toContain('antigravity.google/cli/install.sh');
    expect(a.login).toBe('agy');
    expect(buildArgs(resolveHubDefinition(a, {}).argsTemplate, { prompt: 'do it', workdir: '/w' })).toEqual(['-p', 'do it', '--output-format', 'stream-json', '--mode', 'auto', '--sandbox']);
    expect(buildArgs(resolveHubDefinition(a, { model: 'gemini-3.8-flash-medium' }).argsTemplate, { prompt: 'x', workdir: '/w', model: 'gemini-3.8-flash-medium' })).toContain('gemini-3.8-flash-medium');
    /* 推理强度走 agy 自己的 --effort, 不是 Codex 的 -c (Director 代改设置 H-02) */
    expect(buildArgs(resolveHubDefinition(a, { effort: 'xhigh' }).argsTemplate, { prompt: 'x', workdir: '/w' })).toEqual(['--effort', 'xhigh', '-p', 'x', '--output-format', 'stream-json', '--mode', 'auto', '--sandbox']);
    expect(a.def.hostPaths?.[0]).toBe('~/.gemini/bin/agy');
  });

  it('agy 1.5.x 没有 antigravity-cli 目录: 用过就说「判不了」, 不误报没登录', () => {
    const home = mkdtempSync(join(tmpdir(), 'agy-home-'));
    mkdirSync(join(home, '.gemini', 'antigravity'), { recursive: true });
    writeFileSync(join(home, '.gemini', 'antigravity', 'installation_id'), 'x');
    expect(antigravityAccount(home, {}).account.kind).toBe('unknown');
  });
});
