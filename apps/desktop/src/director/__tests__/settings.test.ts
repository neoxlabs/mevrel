import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { DIRECTOR_DEFAULTS, directorPromptSection, normalizeDirectorSettings, readDirectorSettings, writeDirectorSettings } from '../settings.js';

const tmpFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'nx-ds-')), 'settings.json');

describe('Director 总控配置', () => {
  it('默认关; 开了落盘 (600), 坏文件当默认', () => {
    const f = tmpFile();
    expect(readDirectorSettings(f)).toEqual(DIRECTOR_DEFAULTS);
    expect(writeDirectorSettings({ enabled: true }, f).enabled).toBe(true);
    expect(readDirectorSettings(f).enabled).toBe(true);
    if (process.platform !== 'win32') expect(fs.statSync(f).mode & 0o777).toBe(0o600);
    fs.writeFileSync(f, '{oops');
    expect(readDirectorSettings(f)).toEqual(DIRECTOR_DEFAULTS);
  });

  it('旧文件只有 enabled: 其余补默认; 补丁里的非法值保留原值', () => {
    const f = tmpFile();
    fs.writeFileSync(f, JSON.stringify({ enabled: true }));
    expect(readDirectorSettings(f)).toEqual({ ...DIRECTOR_DEFAULTS, enabled: true });
    writeDirectorSettings({ reviewRounds: 2, quotaFloor: 20 }, f);
    const s = writeDirectorSettings({ reviewRounds: 9 as never, merge: 'nope' as never, maxParallel: 0 }, f);
    expect(s.reviewRounds).toBe(2);
    expect(s.quotaFloor).toBe(20);
    expect(s.merge).toBe('auto');
    expect(s.maxParallel).toBe(0);
  });

  it('分工: 只收字符串账号, roles 整份替换', () => {
    const f = tmpFile();
    writeDirectorSettings({ roles: { implement: 'codex:~/.codex', test: 'codex:~/.codex' } }, f);
    const s = writeDirectorSettings({ roles: { implement: 'antigravity:~/.gemini', bad: 3 as never } }, f);
    expect(s.roles).toEqual({ implement: 'antigravity:~/.gemini' });
    expect(normalizeDirectorSettings({ roles: 'x' }).roles).toEqual({});
  });

  it('提示词段指向工具: 先 propose, 确认后按 dispatchAs 派, 换家审查', () => {
    for (const lang of ['zh', 'en'] as const) {
      const s = directorPromptSection(lang, DIRECTOR_DEFAULTS);
      expect(s).toContain('director_lineup(action="propose"');
      expect(s).toContain('dispatchAs');
      expect(s).toContain('action="pin"');
      expect(s).toContain('director_review');
    }
    expect(directorPromptSection('zh', DIRECTOR_DEFAULTS)).toContain('3 轮还不过');
    expect(directorPromptSection('zh', DIRECTOR_DEFAULTS)).toContain('连着失败 2 次');
  });

  it('提示词跟着规则变: 轮数 / 关审查 / 合并要问 / 不限并发 / 直接开工', () => {
    const zh = (p: Partial<typeof DIRECTOR_DEFAULTS>) => directorPromptSection('zh', { ...DIRECTOR_DEFAULTS, ...p });
    expect(zh({ reviewRounds: 1 })).toContain('1 轮还不过');
    expect(zh({ review: false })).not.toContain('director_review');
    expect(zh({ merge: 'ask' })).toContain('用户说合再 merge');
    expect(zh({ maxParallel: 0 })).not.toContain('同时最多');
    expect(zh({ maxParallel: 4 })).toContain('同时最多 4 家');
    expect(zh({ confirm: 'never' })).toContain('不等点「开始」');
    expect(zh({ quotaFloor: 20, failSwitch: 3 })).toMatch(/剩不到 20%.*连着失败 3 次/);
    expect(directorPromptSection('en', { ...DIRECTOR_DEFAULTS, failSwitch: 1 })).toContain('fails 1 time in a row');
  });
});
