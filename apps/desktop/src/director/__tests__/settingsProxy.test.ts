/**
 * 代改设置 (A-07 / A-12 / H-01..H-05): 只动白名单里的顶层键, 别的行一个字节不变; 改前备份, 一键还原。
 *   HOME 指到临时目录 (Hub 设置 / 备份都在 ~/.neox 下)。
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  applyAgentSettings, listSettingsBackups, readAgentSettings, readTopLevelJson, readTopLevelToml, restoreAgentSettings, setTopLevelJson, setTopLevelToml,
} from '../settingsProxy.js';
import { runAgentSettingsTool } from '../settingsTool.js';
import { hubAgentSettings, saveHubAgentSettings } from '../../agentHub/settings.js';

const realHome = process.env.HOME;
/* 跑测试的 shell 可能设了 CLAUDE_CONFIG_DIR / CODEX_HOME (指向真的账号目录) —— 不清掉, 「默认目录」就会落到真文件上 */
const realEnv = { CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR, CODEX_HOME: process.env.CODEX_HOME };
let home: string;
let codexDir: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'director-settings-'));
  process.env.HOME = home;
  delete process.env.CLAUDE_CONFIG_DIR;
  delete process.env.CODEX_HOME;
  codexDir = path.join(home, '.codex');
  fs.mkdirSync(codexDir);
});
afterEach(() => {
  process.env.HOME = realHome;
  for (const [k, v] of Object.entries(realEnv)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  fs.rmSync(home, { recursive: true, force: true });
});

const CONFIG = [
  'base_instructions = """',
  'model = "not-a-real-key-inside-a-string"',
  '"""',
  'model = "gpt-old"',
  'notify = [',
  '  "say",',
  ']',
  'model_reasoning_effort = "medium" # keep comment? replaced',
  '',
  '[model_providers.a6]',
  'model = "inside-table"',
  'experimental_bearer_token = "sk-SECRET"',
  '',
].join('\n');

describe('TOML 顶层键', () => {
  it('跳过多行字符串 / 数组, 不把表里的同名键当顶层', () => {
    expect(readTopLevelToml(CONFIG, 'model')).toBe('gpt-old');
    expect(readTopLevelToml(CONFIG, 'model_reasoning_effort')).toBe('medium');
    expect(readTopLevelToml(CONFIG, 'approval_policy')).toBeNull();
  });

  it('改 / 加 / 删只动那一行', () => {
    const changed = setTopLevelToml(CONFIG, 'model', 'gpt-new');
    const diff = changed.split('\n').filter((l, i) => l !== CONFIG.split('\n')[i]);
    expect(diff).toEqual(['model = "gpt-new"']);
    const added = setTopLevelToml(CONFIG, 'approval_policy', 'never');
    expect(added.split('\n').indexOf('approval_policy = "never"')).toBeLessThan(added.split('\n').indexOf('[model_providers.a6]'));
    expect(readTopLevelToml(added, 'approval_policy')).toBe('never');
    /* 数字 / 布尔不加引号 (11-26 配置页高级: model_context_window = 1000000) */
    expect(setTopLevelToml('', 'model_context_window', '1000000', 'int')).toBe('model_context_window = 1000000\n');
    expect(setTopLevelJson('{}', 'alwaysThinkingEnabled', 'true', 'bool')).toBe('{\n  "alwaysThinkingEnabled": true\n}');
    expect(readTopLevelJson('{"cleanupPeriodDays": 30}', 'cleanupPeriodDays')).toBe('30');
    const removed = setTopLevelToml(CONFIG, 'model', null);
    expect(readTopLevelToml(removed, 'model')).toBeNull();
    expect(removed).toContain('model = "inside-table"');
    /* 空文件也能加 */
    expect(setTopLevelToml('', 'model', 'x')).toBe('model = "x"\n');
  });
});

describe('Codex: config.toml 白名单', () => {
  it('「推理开高」: 改前备份 (只记旧值, 不复制密钥), 一句话回报, 一键还原', () => {
    const file = path.join(codexDir, 'config.toml');
    fs.writeFileSync(file, CONFIG, { mode: 0o600 });
    const r = applyAgentSettings({ vendor: 'codex', configDir: codexDir }, { reasoning_effort: 'HIGH' });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.message).toBe('Codex 推理强度 medium → high');
    expect(readTopLevelToml(fs.readFileSync(file, 'utf8'), 'model_reasoning_effort')).toBe('high');
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    const backups = listSettingsBackups('codex');
    expect(backups).toHaveLength(1);
    expect(JSON.stringify(backups)).not.toContain('SECRET');

    const back = restoreAgentSettings('codex');
    expect(back.ok).toBe(true);
    expect(fs.readFileSync(file, 'utf8')).toBe(CONFIG.replace('model_reasoning_effort = "medium" # keep comment? replaced', 'model_reasoning_effort = "medium"'));
    /* 还原也留了备份, 可以再还原回去 */
    expect(listSettingsBackups('codex')[0].restoreOf).toBe(r.backupId);
  });

  it('原来没有的键: 还原 = 删掉那一行', () => {
    const file = path.join(codexDir, 'config.toml');
    fs.writeFileSync(file, 'model = "a"\n');
    applyAgentSettings({ vendor: 'codex', configDir: codexDir }, { approval_policy: 'never' });
    expect(readTopLevelToml(fs.readFileSync(file, 'utf8'), 'approval_policy')).toBe('never');
    restoreAgentSettings('codex');
    expect(fs.readFileSync(file, 'utf8')).toBe('model = "a"\n');
  });

  it('白名单外 / 非法值 一律不改', () => {
    fs.writeFileSync(path.join(codexDir, 'config.toml'), CONFIG);
    expect(applyAgentSettings({ vendor: 'codex', configDir: codexDir }, { reasoning_effort: 'insane' })).toMatchObject({ ok: false });
    expect(applyAgentSettings({ vendor: 'codex', configDir: codexDir }, { mcp_servers: 'x' } as any)).toMatchObject({ ok: false, error: expect.stringContaining('白名单') });
    /* sandbox_mode 11-26 进了白名单, 但只认三档 */
    expect(applyAgentSettings({ vendor: 'codex', configDir: codexDir }, { sandbox_mode: 'x' })).toMatchObject({ ok: false });
    expect(applyAgentSettings({ vendor: 'codex', configDir: codexDir }, { model: 'a b; rm' })).toMatchObject({ ok: false });
    expect(applyAgentSettings({ vendor: 'kimi' }, { model: 'x' })).toMatchObject({ ok: false });
    expect(fs.readFileSync(path.join(codexDir, 'config.toml'), 'utf8')).toBe(CONFIG);
    expect(listSettingsBackups()).toHaveLength(0);
  });

  it('Hub 里钉了同一项 (会盖过配置文件) → 一起清掉, 还原时一起回来; 配置档写进 <profile>.config.toml', () => {
    saveHubAgentSettings('codex', { effort: 'low', profile: 'work' });
    fs.writeFileSync(path.join(codexDir, 'work.config.toml'), 'model = "m"\n');
    const r = applyAgentSettings({ vendor: 'codex', configDir: codexDir, profile: 'work' }, { reasoning_effort: 'high' });
    expect(r.ok && r.file).toBe(path.join(codexDir, 'work.config.toml'));
    expect(hubAgentSettings('codex').effort).toBeUndefined();
    expect(readAgentSettings({ vendor: 'codex', configDir: codexDir, profile: 'work' }).values.reasoning_effort).toBe('high');
    restoreAgentSettings('codex');
    expect(hubAgentSettings('codex').effort).toBe('low');
    expect(readTopLevelToml(fs.readFileSync(path.join(codexDir, 'work.config.toml'), 'utf8'), 'model_reasoning_effort')).toBeNull();
  });
});

describe('agy: 启动参数存在 Hub 设置里', () => {
  it('换模型 / 推理强度, 不碰 ~/.gemini', () => {
    const r = applyAgentSettings({ vendor: 'antigravity' }, { model: 'gemini-3.8-flash-high', reasoning_effort: 'xhigh' });
    expect(r.ok).toBe(true);
    expect(hubAgentSettings('antigravity')).toMatchObject({ model: 'gemini-3.8-flash-high', effort: 'xhigh' });
    expect(fs.existsSync(path.join(home, '.gemini'))).toBe(false);
    expect(applyAgentSettings({ vendor: 'antigravity' }, { approval_policy: 'never' })).toMatchObject({ ok: false });
    restoreAgentSettings('antigravity');
    expect(hubAgentSettings('antigravity')).toEqual({});
  });
});

describe('Claude Code: settings.json 的 model / effortLevel (H-03)', () => {
  /* 跟本机 2.1.322 写出来的形状一样: /effort 记在 modelSettings.<模型全名>.effortLevel; env 里可能有密钥 */
  const SETTINGS = `${JSON.stringify({
    model: 'opus',
    env: { ANTHROPIC_AUTH_TOKEN: 'sk-SECRET' },
    modelSettings: { 'claude-opus-5-5': { effortLevel: 'high' } },
    theme: 'light-ansi',
  }, null, 2)}\n`;

  it('换模型: 只动 model 这一个键, 别的键 / 顺序 / 缩进原样; 备份不含密钥; 一键还原到逐字节一样', () => {
    const dir = path.join(home, '.claude');
    fs.mkdirSync(dir);
    const file = path.join(dir, 'settings.json');
    fs.writeFileSync(file, SETTINGS, { mode: 0o644 });
    const r = applyAgentSettings({ vendor: 'claude' }, { model: 'sonnet' });
    expect(r.ok && r.message).toBe('Claude Code 模型 opus → sonnet');
    expect(fs.readFileSync(file, 'utf8')).toBe(SETTINGS.replace('"model": "opus"', '"model": "sonnet"'));
    expect(fs.statSync(file).mode & 0o777).toBe(0o644);
    expect(JSON.stringify(listSettingsBackups('claude'))).not.toContain('SECRET');
    expect(restoreAgentSettings('claude').ok).toBe(true);
    expect(fs.readFileSync(file, 'utf8')).toBe(SETTINGS);
  });

  it('effort: 顶层 effortLevel 和已有的按模型那项一起改; max 存不进文件 → 记成 Hub 的 --effort; 还原都回来', () => {
    /* 多账号: CLAUDE_CONFIG_DIR 指的目录 */
    const dir = path.join(home, '.claude-work');
    fs.mkdirSync(dir);
    const file = path.join(dir, 'settings.json');
    fs.writeFileSync(file, SETTINGS);
    process.env.CLAUDE_CONFIG_DIR = dir;
    const r = applyAgentSettings({ vendor: 'claude' }, { reasoning_effort: 'XHigh' });
    expect(r.ok && r.file).toBe(file);
    const after = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(after.effortLevel).toBe('xhigh');
    expect(after.modelSettings['claude-opus-5-5'].effortLevel).toBe('xhigh');
    expect(after.env.ANTHROPIC_AUTH_TOKEN).toBe('sk-SECRET');
    expect(r.ok && r.message).toContain('推理强度（claude-opus-5-5） high → xhigh');
    expect(readAgentSettings({ vendor: 'claude' }).values.reasoning_effort).toBe('xhigh');

    const max = applyAgentSettings({ vendor: 'claude' }, { reasoning_effort: 'max' });
    expect(max.ok).toBe(true);
    expect(hubAgentSettings('claude_code').effort).toBe('max');
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).effortLevel).toBe('xhigh');

    restoreAgentSettings('claude');
    expect(hubAgentSettings('claude_code').effort).toBeUndefined();
    restoreAgentSettings('claude', listSettingsBackups('claude').find((b) => !b.restoreOf && b.changes.some((c) => c.to === 'xhigh'))!.id);
    expect(fs.readFileSync(file, 'utf8')).toBe(SETTINGS);
  });

  it('Hub 里钉的 --model 会盖过 settings.json → 一起清掉; 非法值 / 不是 JSON / effortLevel 不是字符串 都不改', () => {
    const dir = path.join(home, '.claude');
    fs.mkdirSync(dir);
    const file = path.join(dir, 'settings.json');
    saveHubAgentSettings('claude_code', { model: 'haiku' });
    const r = applyAgentSettings({ vendor: 'claude', configDir: dir }, { model: 'claude-opus-5-5[1m]' });
    expect(r.ok).toBe(true);
    expect(hubAgentSettings('claude_code').model).toBeUndefined();
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ model: 'claude-opus-5-5[1m]' });

    expect(applyAgentSettings({ vendor: 'claude', configDir: dir }, { reasoning_effort: 'ultra' })).toMatchObject({ ok: false });
    expect(applyAgentSettings({ vendor: 'claude', configDir: dir }, { model: 'opus; rm -rf' })).toMatchObject({ ok: false });
    expect(applyAgentSettings({ vendor: 'claude', configDir: dir }, { approval_policy: 'never' })).toMatchObject({ ok: false, error: expect.stringContaining('白名单') });
    fs.writeFileSync(file, '{ "model": "opus", // 注释\n}');
    expect(applyAgentSettings({ vendor: 'claude', configDir: dir }, { model: 'sonnet' })).toMatchObject({ ok: false, error: expect.stringContaining('JSON') });
    fs.writeFileSync(file, JSON.stringify({ effortLevel: { opus: 'high' } }));
    expect(applyAgentSettings({ vendor: 'claude', configDir: dir }, { reasoning_effort: 'low' })).toMatchObject({ ok: false });
  });

  it('JSON 路径读写', () => {
    expect(readTopLevelJson(SETTINGS, 'modelSettings/claude-opus-5-5/effortLevel')).toBe('high');
    expect(readTopLevelJson(SETTINGS, 'modelSettings/nope/effortLevel')).toBeNull();
    expect(readTopLevelJson('not json', 'model')).toBeNull();
    expect(setTopLevelJson('', 'model', 'opus')).toBe('{\n  "model": "opus"\n}\n');
    expect(setTopLevelJson(SETTINGS, 'theme', null)).not.toContain('theme');
    expect(setTopLevelJson('{\n    "a": "b"\n}', 'model', 'x')).toBe('{\n    "a": "b",\n    "model": "x"\n}');
  });
});

describe('agent_cli_settings 工具', () => {
  it('get / set / restore 一句话回报', async () => {
    fs.writeFileSync(path.join(codexDir, 'config.toml'), 'model_reasoning_effort = "low"\n');
    expect(JSON.parse(await runAgentSettingsTool({ agent: 'codex', action: 'get' })).values.reasoning_effort).toBe('low');
    const set = await runAgentSettingsTool({ agent: 'codex', reasoning_effort: 'high' });
    expect(set).toContain('Codex 推理强度 low → high');
    expect(set).toContain('改回去');
    expect(await runAgentSettingsTool({ agent: 'codex', action: 'restore' })).toContain('已还原');
    expect(await runAgentSettingsTool({ agent: 'pi', action: 'get' })).toContain('只能是');
  });

  it('Claude Code 也能在对话里改 (claude / claude_code 都认)', async () => {
    fs.mkdirSync(path.join(home, '.claude'));
    const set = await runAgentSettingsTool({ agent: 'claude_code', model: 'opus' });
    expect(set).toContain('Claude Code 模型 默认 → opus');
    expect(JSON.parse(await runAgentSettingsTool({ agent: 'claude', action: 'get' })).values.model).toBe('opus');
    expect(await runAgentSettingsTool({ agent: 'claude', action: 'restore' })).toContain('已还原');
    expect(fs.readFileSync(path.join(home, '.claude', 'settings.json'), 'utf8')).toBe('{}\n');
  });
});

describe('E-02 / E-12 配置档与 agy 用户设置', () => {
  it('Codex 当前配置档: 设上 / 清掉 (unsettable)', () => {
    fs.writeFileSync(path.join(codexDir, 'config.toml'), 'model = "gpt-x"\n\n[profiles.fast]\nmodel = "gpt-mini"\n');
    expect(applyAgentSettings({ vendor: 'codex', configDir: codexDir }, { codex_profile: 'fast' })).toMatchObject({ ok: true });
    expect(readTopLevelToml(fs.readFileSync(path.join(codexDir, 'config.toml'), 'utf8'), 'profile')).toBe('fast');
    expect(applyAgentSettings({ vendor: 'codex', configDir: codexDir }, { codex_profile: '' })).toMatchObject({ ok: true });
    expect(fs.readFileSync(path.join(codexDir, 'config.toml'), 'utf8')).not.toContain('profile =');
  });
  it('agy: userSettings 里的权限档和布尔, 别的键原样', () => {
    const g = path.join(home, '.gemini');
    fs.mkdirSync(path.join(g, 'config'), { recursive: true });
    fs.writeFileSync(path.join(g, 'config', 'config.json'), JSON.stringify({ plugins: { buddy: { enabled: true } }, userSettings: { permissionPreset: 'AGENT_PERMISSION_PRESET_TURBO', themeMode: 'THEME_MODE_LIGHT' } }, null, 2));
    expect(applyAgentSettings({ vendor: 'antigravity', configDir: g }, { agy_permission: 'AGENT_PERMISSION_PRESET_REQUEST_REVIEW', agy_sandbox: 'true' })).toMatchObject({ ok: true });
    const j = JSON.parse(fs.readFileSync(path.join(g, 'config', 'config.json'), 'utf8'));
    expect(j.userSettings).toEqual({ permissionPreset: 'AGENT_PERMISSION_PRESET_REQUEST_REVIEW', themeMode: 'THEME_MODE_LIGHT', enableTerminalSandbox: true });
    expect(j.plugins).toEqual({ buddy: { enabled: true } });
    expect(readAgentSettings({ vendor: 'antigravity', configDir: g }).values.agy_permission).toBe('AGENT_PERMISSION_PRESET_REQUEST_REVIEW');
  });
});
