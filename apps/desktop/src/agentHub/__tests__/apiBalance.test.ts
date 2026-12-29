/** 11-27 各家 API 余额: 按渠道走各自接口 (用假的 fetch, 不联网) */
import { describe, it, expect } from 'vitest';
import { fetchBalance } from '../apiBalance.js';

const fake = (routes: Record<string, { status?: number; body: unknown }>) => async (url: string) => {
  const hit = Object.entries(routes).find(([k]) => url.includes(k));
  return { status: hit ? hit[1].status ?? 200 : 404, json: async () => (hit ? hit[1].body : {}) };
};

describe('fetchBalance', () => {
  it('DeepSeek 官方: /user/balance', async () => {
    const b = await fetchBalance('https://api.deepseek.com', 'k', fake({ '/user/balance': { body: { balance_infos: [{ currency: 'CNY', total_balance: '12.30' }] } } }), 1);
    expect(b).toEqual({ ok: true, kind: 'balance', currency: 'CNY', available: 12.3, at: 1 });
  });
  it('中转令牌不限额: 报不限额 + 近 30 天用了多少 (美分转美元)', async () => {
    const b = await fetchBalance('https://a6.example/v1', 'k', fake({ '/dashboard/billing/subscription': { body: { hard_limit_usd: 100000000 } }, '/dashboard/billing/usage': { body: { total_usage: 32.0882 } } }), 1);
    expect(b).toEqual({ ok: true, kind: 'unlimited', currency: 'USD', used30d: 0.32, at: 1 });
  });
  it('中转令牌有上限: 剩 = 上限 - 已用', async () => {
    const b = await fetchBalance('https://x.example/v1', 'k', fake({ '/dashboard/billing/subscription': { body: { hard_limit_usd: 10 } }, '/dashboard/billing/usage': { body: { total_usage: 250 } } }), 1);
    expect(b).toMatchObject({ ok: true, kind: 'limit', limit: 10, available: 7.5, used30d: 2.5 });
  });
  it('Key 无效 → 说人话', async () => {
    const b = await fetchBalance('https://api.deepseek.com', 'k', fake({ '/user/balance': { status: 401, body: {} } }), 1);
    expect(b).toEqual({ ok: false, error: 'Key 无效或没权限查余额', at: 1 });
  });
});

describe('O-05 DeepSeek 官方账号余额 (DSH 客户端登录)', () => {
  const yaml = (issuer: string) => [
    'version: 1', 'records:',
    '  deepseek-account-platform/device:', '    kind: grant', '    payload:', '      id: dev-1',
    '  deepseek-account-platform/default:', '    kind: grant', '    payload:', '      version: 1', '      token: tok-abc', `      issuer: ${issuer}`, '',
  ].join('\n');
  it('只认 default 那条; token 走 x-dsh-auth-token; 充值 + 赠送合计, 赠送单列', async () => {
    let sent: Record<string, string> = {};
    const f = async (url: string, init: { headers: Record<string, string> }) => {
      sent = { url, ...init.headers };
      return { status: 200, json: async () => ({ code: 0, data: { biz_code: 0, biz_data: { normal_wallets: [{ currency: 'CNY', balance: '10.5' }], bonus_wallets: [{ currency: 'CNY', balance: '2' }] } } }) };
    };
    const { fetchDshAccountBalance } = await import('../apiBalance.js');
    const b = await fetchDshAccountBalance(yaml('https://platform.deepseek.com'), f, 1);
    expect(b).toEqual({ ok: true, kind: 'balance', currency: 'CNY', available: 12.5, bonus: 2, at: 1 });
    expect(sent.url).toBe('https://platform.deepseek.com/api/v0/users/get_user_summary');
    expect(sent['x-dsh-auth-token']).toBe('tok-abc');
  });
  it('登录来源不是 DeepSeek 官方 → 不送 token; 过期 → 说重新登', async () => {
    const { fetchDshAccountBalance } = await import('../apiBalance.js');
    const never = async () => { throw new Error('不该请求'); };
    expect(await fetchDshAccountBalance(yaml('https://evil.example.com'), never, 1)).toMatchObject({ ok: false });
    expect(await fetchDshAccountBalance('version: 1\nrecords:\n', never, 1)).toMatchObject({ ok: false, error: '没登 DeepSeek 账号' });
    const expired = async () => ({ status: 200, json: async () => ({ code: 40003 }) });
    expect(await fetchDshAccountBalance(yaml('https://platform.deepseek.com'), expired, 1)).toMatchObject({ ok: false, error: '登录过期了, 在客户端里重新登' });
  });
});

describe('O-06 new-api 中转: /api/usage/token', () => {
  it('不限额令牌: 令牌名 + 累计已用 ($ = quota / 500000)', async () => {
    const b = await fetchBalance('https://a6api.vip/v1', 'k', fake({ '/api/usage/token': { body: { code: true, data: { name: 'neox', total_used: 178_496, total_available: 0, total_granted: 178_496, unlimited_quota: true, expires_at: 0 } } } }), 1);
    expect(b).toEqual({ ok: true, kind: 'unlimited', currency: 'USD', usedTotal: 0.36, tokenName: 'neox', at: 1 });
  });
  it('有上限: 可用 / 上限; 不是 new-api 就退回 OpenAI 计费接口', async () => {
    const b = await fetchBalance('https://x.example/v1', 'k', fake({ '/api/usage/token': { body: { code: true, data: { total_used: 500_000, total_available: 1_500_000, total_granted: 2_000_000, unlimited_quota: false, expires_at: 1_800_000_000 } } } }), 1);
    expect(b).toMatchObject({ kind: 'limit', available: 3, limit: 4, usedTotal: 1, expiresAt: 1_800_000_000_000 });
    const c = await fetchBalance('https://y.example/v1', 'k', fake({ '/dashboard/billing/subscription': { body: { hard_limit_usd: 1e8 } } }), 1);
    expect(c).toMatchObject({ ok: true, kind: 'unlimited' });
  });
});
