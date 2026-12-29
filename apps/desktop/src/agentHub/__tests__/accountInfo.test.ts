/** 11-27 账号 / 区域 / 套餐: 只读明文设置和客户端日志, 凭据只看在不在 */
import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { credentialRecordNames, dshInfo, parseZcodeBalance, workbuddyInfo, zcodeInfo } from '../accountInfo.js';

const balanceLine = (t: string) => `[${t}] [info] [pid:1] [main] [host-log] [usage-stats] billing/balance 请求完成 ${JSON.stringify({
  balanceCount: 2,
  balances: [{ entitlement_id: 'e1', show_name: 'GLM-5.4', total_units: 3_000_000, used_units: 120_000, remaining_units: 2_880_000 }],
  code: 0,
  payload: { code: 0, data: { plans: [{ name: 'ZCode Start Plan', status: 'active', priority: 90, ends_at: 1796140799 }], balances: [{ entitlement_id: 'e1', period_end: 1795795199, unit_type: 'token' }] } },
})}`;

describe('parseZcodeBalance', () => {
  it('取最后一条: 套餐名 / 到期 / 每个额度桶用了多少', () => {
    const log = [balanceLine('2026-11-27 02:40:00').replace('120000', '1'), 'other line', balanceLine('2026-11-27 02:42:03')].join('\n');
    const r = parseZcodeBalance(log);
    expect(r).toMatchObject({ plan: 'ZCode Start Plan', planEndsAt: 1796140799000, meters: [{ name: 'GLM-5.4', used: 120_000, total: 3_000_000, unit: 'token', resetAt: 1795795199000 }] });
    expect(r?.at).toBe(Date.parse('2026-11-27T02:42:03'));
  });
  it('没有余额行 / 坏 JSON → null', () => {
    expect(parseZcodeBalance('nothing')).toBeNull();
    expect(parseZcodeBalance('[x] billing/balance 请求完成 {bad')).toBeNull();
  });
});

describe('zcodeInfo', () => {
  it('bigmodel = 国内; coding-plan = 订阅; 凭据在 = 登过; 套餐从日志来', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'nx-zi-'));
    const d = path.join(home, '.zcode', 'v2');
    fs.mkdirSync(path.join(d, 'logs'), { recursive: true });
    fs.writeFileSync(path.join(d, 'setting.json'), JSON.stringify({ providerFamilyDomain: 'bigmodel', providerFamilyConnectionSelections: { bigmodel: { kind: 'individual-coding-plan' } } }));
    fs.writeFileSync(path.join(d, 'credentials.json'), '{"oauth:active_provider":"enc:..."}');
    fs.writeFileSync(path.join(d, 'logs', '2026-11-27.log'), balanceLine('2026-11-27 02:42:03'));
    expect(zcodeInfo(home)).toMatchObject({ loggedIn: true, region: 'cn', kind: 'subscription', plan: 'ZCode Start Plan' });
    fs.writeFileSync(path.join(d, 'setting.json'), JSON.stringify({ providerFamilyDomain: 'zai' }));
    expect(zcodeInfo(home).region).toBe('global');
  });
  it('什么都没有: 没登录, 区域不猜', () => {
    expect(zcodeInfo(fs.mkdtempSync(path.join(os.tmpdir(), 'nx-zi0-')))).toMatchObject({ loggedIn: false, region: null, kind: 'none', meters: [] });
  });
});

describe('M-07 DSH 官方账号', () => {
  const yaml = (extra = '') => `version: 1\nrecords:\n  client-connection/browser-session:\n    kind: secret\n    payload:\n      secret: sk-should-not-be-read\n${extra}`;
  it('只取 records 下的记录名, 值不碰', () => {
    expect(credentialRecordNames(yaml('  deepseek-account-platform/default:\n    kind: oauth\n'))).toEqual(['client-connection/browser-session', 'deepseek-account-platform/default']);
  });
  it('有 deepseek-account-platform/* = 登了 DeepSeek 账号; 只有浏览器会话 = 没登', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'nx-dsh-'));
    fs.mkdirSync(path.join(home, '.dsh'));
    fs.writeFileSync(path.join(home, '.dsh', '.credentials.yaml'), yaml());
    expect(dshInfo(home, {}).loggedIn).toBe(false);
    fs.writeFileSync(path.join(home, '.dsh', '.credentials.yaml'), yaml('  deepseek-account-platform/device:\n    kind: oauth\n'));
    expect(dshInfo(home, {})).toMatchObject({ loggedIn: true, kind: 'subscription' });
  });
});

describe('workbuddyInfo', () => {
  it('桌面 App 的 local_storage 有东西 = 登过, 国内', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'nx-wi-'));
    fs.mkdirSync(path.join(home, '.workbuddy', 'local_storage'), { recursive: true });
    fs.writeFileSync(path.join(home, '.workbuddy', 'local_storage', 'a.info'), '');
    expect(workbuddyInfo(home, {})).toMatchObject({ loggedIn: true, region: 'cn', kind: 'subscription' });
    expect(workbuddyInfo(fs.mkdtempSync(path.join(os.tmpdir(), 'nx-wi0-')), {})).toMatchObject({ loggedIn: false, kind: 'none' });
  });
});
