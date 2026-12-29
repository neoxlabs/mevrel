import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { accountId, dispatchAccount, listAccounts, loadStoredAccounts, nextAccountDir, removeStoredAccount, setDispatchAccount, setPreferredAccount, upsertStoredAccount } from '../vendors.js';

describe('多账号 (G-06)', () => {
  it('新目录取第一个没被占的编号; 不支持换目录的家返回 null', () => {
    const home = '/h';
    const taken = new Set(['/h/.codex-2']);
    expect(nextAccountDir('codex', home, (p) => taken.has(p))).toBe('/h/.codex-3');
    expect(nextAccountDir('claude', home, () => false)).toBe('/h/.claude-2');
    expect(nextAccountDir('antigravity', home)).toBeNull();
  });
  it('加 → 出现在列表 (非默认); 删只删登记, 目录还在', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'nx-acc-'));
    const file = path.join(home, 'accounts.json');
    const dir = path.join(home, '.codex-2');
    fs.mkdirSync(dir);
    upsertStoredAccount({ vendor: 'codex', configDir: dir }, file, home);
    const list = listAccounts('codex', { env: {}, home, stored: loadStoredAccounts(file) });
    expect(list.map((a) => [a.configDir, a.isDefault])).toEqual([[path.join(home, '.codex'), true], [dir, false]]);
    removeStoredAccount('codex', accountId('codex', dir, home), file, home);
    expect(loadStoredAccounts(file)).toEqual([]);
    expect(fs.existsSync(dir)).toBe(true);
  });
  it('家目录里登过的 .claude-* 自动发现 (11-26: 「两个账号只识别一个」); 没登过 / backup 的不算', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'nx-disc-'));
    const mk = (n: string, json?: object) => { fs.mkdirSync(path.join(home, n)); if (json) fs.writeFileSync(path.join(home, n, '.claude.json'), JSON.stringify(json)); };
    mk('.claude-bnb3', { oauthAccount: { emailAddress: 'x@y' } });
    mk('.claude-empty', { projects: {} });
    mk('.claude-bnb3-backup', { oauthAccount: {} });
    const list = listAccounts('claude', { env: {}, home, stored: [], discover: true });
    expect(list.map((a) => path.basename(a.configDir))).toEqual(['.claude', '.claude-bnb3']);
  });
  it('设默认账号: 每家只一个; 发现来的目录第一次设时登记进去', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'nx-pref-'));
    const file = path.join(home, 'accounts.json');
    fs.mkdirSync(path.join(home, '.claude-bnb3'));
    fs.writeFileSync(path.join(home, '.claude-bnb3', '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: 'x@y' } }));
    const id = accountId('claude', path.join(home, '.claude-bnb3'), home);
    expect(setPreferredAccount('claude', id, file, home)).toBe(true);
    const list = listAccounts('claude', { env: {}, home, stored: loadStoredAccounts(file), discover: true });
    expect(list.filter((a) => a.preferred).map((a) => a.id)).toEqual([id]);
    expect(list.find((a) => a.isDefault)?.preferred).toBe(false);
  });
  it('G-03 派活账号跟默认分开: 设了派活用它, 默认不变; 清掉回到默认; 改名 / 改默认不丢派活标记', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'nx-disp-'));
    const file = path.join(home, 'accounts.json');
    for (const n of ['.codex-bnb1', '.codex-bnb3']) { fs.mkdirSync(path.join(home, n)); fs.writeFileSync(path.join(home, n, 'auth.json'), '{}'); }
    const bnb1 = accountId('codex', path.join(home, '.codex-bnb1'), home);
    const bnb3 = accountId('codex', path.join(home, '.codex-bnb3'), home);
    const list = () => listAccounts('codex', { env: {}, home, stored: loadStoredAccounts(file), discover: true });
    setPreferredAccount('codex', bnb3, file, home);
    /* 没设派活: dispatchAccount = 默认 */
    expect(dispatchAccount('codex', { env: {}, home, stored: loadStoredAccounts(file), discover: true }).id).toBe(bnb3);
    expect(setDispatchAccount('codex', bnb1, file, home)).toBe(true);
    expect(list().find((a) => a.dispatch)?.id).toBe(bnb1);
    expect(list().find((a) => a.preferred)?.id).toBe(bnb3);
    expect(dispatchAccount('codex', { env: {}, home, stored: loadStoredAccounts(file), discover: true }).id).toBe(bnb1);
    /* 改默认 / 改名不丢派活标记 */
    setPreferredAccount('codex', bnb1, file, home);
    setPreferredAccount('codex', bnb3, file, home);
    upsertStoredAccount({ ...loadStoredAccounts(file).find((s) => accountId('codex', s.configDir, home) === bnb1)!, label: '公司' }, file, home);
    expect(list().find((a) => a.dispatch)?.id).toBe(bnb1);
    /* 每家只一个: 换成 bnb3 */
    setDispatchAccount('codex', bnb3, file, home);
    expect(list().filter((a) => a.dispatch).map((a) => a.id)).toEqual([bnb3]);
    /* 清掉 = 跟默认 */
    expect(setDispatchAccount('codex', null, file, home)).toBe(true);
    expect(list().some((a) => a.dispatch)).toBe(false);
    expect(setDispatchAccount('codex', 'codex:~/nope', file, home)).toBe(false);
  });
});
