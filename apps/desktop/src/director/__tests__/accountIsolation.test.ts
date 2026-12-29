import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { accountId, ensureAccountDir, listAccounts, loadStoredAccounts, patchStoredAccount, storedAccountFor, upsertStoredAccount } from '../vendors.js';
import { defaultLoginBrowser, listLoginBrowsers, openPlan, resolveLoginBrowser } from '../loginBrowser.js';
import { applyEnv, browserProxyOf } from '../../agentHub/accountNet.js';

describe('12-16 账号隔离: 目录 / 出口 / 授权浏览器', () => {
  it('新账号目录当场建 (0700); 已有的不报错', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'nx-iso-'));
    const dir = path.join(home, '.codex-2');
    ensureAccountDir(dir);
    expect(fs.statSync(dir).isDirectory()).toBe(true);
    expect(fs.statSync(dir).mode & 0o777).toBe(0o700);
    expect(() => ensureAccountDir(dir)).not.toThrow();
  });

  it('改出口 / 浏览器只动这一条登记; 发现来的目录第一次改时顺带登记; undefined = 清掉', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'nx-iso-'));
    const file = path.join(home, 'accounts.json');
    const a2 = path.join(home, '.codex-2');
    fs.mkdirSync(a2);
    upsertStoredAccount({ vendor: 'codex', configDir: a2, label: '二号' }, file, home);
    const id2 = accountId('codex', a2, home);
    expect(patchStoredAccount('codex', id2, { proxyMode: 'custom', proxyUrl: 'socks5://127.0.0.1:7890', loginBrowser: 'chrome:private' }, file, home)).toBe(true);
    const acc = listAccounts('codex', { env: {}, home, stored: loadStoredAccounts(file) }).find((a) => a.id === id2)!;
    expect(acc).toMatchObject({ label: '二号', proxyMode: 'custom', proxyUrl: 'socks5://127.0.0.1:7890', loginBrowser: 'chrome:private' });
    /* 默认目录 (没登记过) 也能设 */
    const def = accountId('codex', path.join(home, '.codex'), home);
    expect(patchStoredAccount('codex', def, { proxyMode: 'direct' }, file, home)).toBe(true);
    expect(storedAccountFor('codex', path.join(home, '.codex'), file, home)?.proxyMode).toBe('direct');
    /* 清掉出口: 字段真的没了, 别的不动 */
    patchStoredAccount('codex', id2, { proxyMode: undefined, proxyUrl: undefined }, file, home);
    const s = storedAccountFor('codex', a2, file, home)!;
    expect('proxyMode' in s || 'proxyUrl' in s).toBe(false);
    expect(s.label).toBe('二号');
    expect(patchStoredAccount('codex', 'codex:/nope', { proxyMode: 'direct' }, file, home)).toBe(false);
  });

  it('custom 却没地址的半截登记不算出口', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'nx-iso-'));
    const a2 = path.join(home, '.codex-2');
    const acc = listAccounts('codex', { env: {}, home, stored: [{ vendor: 'codex', configDir: a2, proxyMode: 'custom' }] }).find((a) => a.configDir === a2)!;
    expect(acc.proxyMode).toBeUndefined();
  });

  it("applyEnv: '' = 删掉继承的变量 (直连), 其余覆盖", () => {
    const env = applyEnv({ HTTPS_PROXY: 'http://old:1', PATH: '/bin' }, { HTTPS_PROXY: '', CODEX_HOME: '/h/.codex-2' });
    expect(env).toEqual({ PATH: '/bin', CODEX_HOME: '/h/.codex-2' });
  });

  it('浏览器代理: 带账号密码的 Chromium 收不了; socks5h 写成 socks5; 直连 / 跟系统 = null', () => {
    expect(browserProxyOf({ proxyMode: 'custom', proxyUrl: 'socks5h://127.0.0.1:7890' })).toBe('socks5://127.0.0.1:7890');
    expect(browserProxyOf({ proxyMode: 'custom', proxyUrl: 'http://u:p@1.2.3.4:80' })).toBe('auth');
    expect(browserProxyOf({ proxyMode: 'direct' })).toBeNull();
    expect(browserProxyOf({})).toBeNull();
  });
});

describe('12-16 授权浏览器', () => {
  const localState = JSON.stringify({ profile: { profiles_order: ['Default', 'Profile 1'], info_cache: { Default: { name: '你的数据', user_name: 'a@x.com' }, 'Profile 1': { name: '工作', user_name: 'b@x.com' } } } });
  const fake = (apps: string[]) => ({
    platform: 'darwin' as NodeJS.Platform, home: '/Users/u', env: {},
    exists: (p: string) => apps.some((a) => p === `/Applications/${a}.app`),
    read: (p: string) => { if (p.includes('Google/Chrome/Local State')) return localState; throw new Error('no'); },
  });

  it('隐私窗口排最前、默认选它; 多个资料逐个列出; 最后是复制链接', () => {
    const e = fake(['Google Chrome', 'Safari']);
    const list = listLoginBrowsers(true, e);
    expect(list[0]).toMatchObject({ id: 'chrome:private', group: 'private' });
    expect(list.map((o) => o.id)).toEqual(['chrome:private', 'system', 'chrome:Default', 'chrome:Profile 1', 'safari', 'copy']);
    expect(list.find((o) => o.id === 'chrome:Profile 1')?.sub).toBe('b@x.com');
    expect(defaultLoginBrowser(e)).toBe('chrome:private');
    /* 一个 Chromium 都没有: 不拿日常浏览器去授权, 让用户复制 */
    expect(defaultLoginBrowser(fake(['Safari']))).toBe('copy');
    /* 记下的浏览器卸了 → 退回默认 */
    expect(resolveLoginBrowser('edge:private', e)).toBe('chrome:private');
    expect(resolveLoginBrowser('chrome:Profile 1', e)).toBe('chrome:Profile 1');
  });

  it('隐私窗口 = 新实例 + 一次性资料目录 + 账号出口; 资料名只认 Local State 里有的; 认不出 = 系统默认', () => {
    const e = fake(['Google Chrome']);
    const url = 'https://auth.openai.com/x';
    expect(openPlan('chrome:private', url, { proxy: 'socks5://127.0.0.1:7890', profileDir: '/tmp/p' }, e)).toEqual({
      file: 'open', args: ['-na', 'Google Chrome', '--args', '--incognito', '--user-data-dir=/tmp/p', '--no-first-run', '--no-default-browser-check', '--proxy-server=socks5://127.0.0.1:7890', url],
    });
    /* 带账号密码 / 奇怪字符的代理不进参数 */
    expect(openPlan('chrome:private', url, { proxy: 'http://u:p@h:1' }, e)).toEqual({ file: 'open', args: ['-na', 'Google Chrome', '--args', '--incognito', url] });
    expect(openPlan('chrome:Profile 1', url, {}, e)).toEqual({ file: 'open', args: ['-na', 'Google Chrome', '--args', '--profile-directory=Profile 1', url] });
    expect(openPlan('chrome:../../evil', url, {}, e)).toEqual({ system: true });
    expect(openPlan('copy', url, {}, e)).toEqual({ copy: true });
    expect(openPlan('whatever', url, {}, e)).toEqual({ system: true });
  });
});
