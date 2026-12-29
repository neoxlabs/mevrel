/** Pi / ZCode 额度适配: 响应解析、默认服务商挑选、JWT 选取 (不联网, 不碰真凭据) */
import { describe, it, expect } from 'vitest';
import { fetchNewApiBalance, newestZcodeJwt, parseZcodeBilling, pickPiProvider } from '../providerQuota.js';

const fake = (status: number, body: unknown) => (async () => ({ status, json: async () => body })) as any;

describe('ZCode 额度', () => {
  it('billing/balance → 套餐 + 每个权益的已用/总量 (token 单位)', () => {
    const p = parseZcodeBilling({
      code: 0,
      data: {
        plans: [
          { name: 'ZCode Start Plan', status: 'active', priority: 90, ends_at: 1796140799 },
          { name: 'old', status: 'expired', priority: 10 },
        ],
        balances: [
          { entitlement_id: 'e1', show_name: 'GLM-5.4', total_units: 3_000_000, used_units: 0, unit_type: 'token', period_end: 1796140799 },
          { entitlement_id: 'e2', show_name: 'GLM-5.3-Flash', total_units: 5_000_000, used_units: 52_759, unit_type: 'token' },
          { entitlement_id: 'e3', show_name: '空包', total_units: 0, used_units: 0 },
        ],
      },
    });
    expect(p).toMatchObject({ plan: 'ZCode Start Plan', planEndsAt: 1796140799000 });
    expect(p?.meters).toEqual([
      { name: 'GLM-5.4', used: 0, total: 3_000_000, unit: 'token', resetAt: 1796140799000 },
      { name: 'GLM-5.3-Flash', used: 52_759, total: 5_000_000, unit: 'token' },
    ]);
  });

  it('业务错误码不当成空额度', () => {
    expect(parseZcodeBilling({ code: 401, msg: 'expired' })).toBeNull();
    expect(parseZcodeBilling(null)).toBeNull();
  });

  it('多份 Local Storage 里挑 iat 最新的 JWT', () => {
    const mk = (iat: number, sig: string) => `eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.${Buffer.from(JSON.stringify({ user_id: 'u', iat })).toString('base64url')}.${sig}`;
    const older = mk(100, 'old_signature_value');
    const newer = mk(200, 'new_signature_value');
    expect(newestZcodeJwt([`x ${older} y`, `z ${newer} w`])).toBe(newer);
    expect(newestZcodeJwt(['no jwt here'])).toBeNull();
  });
});

describe('Pi / new-api 余额', () => {
  it('credit_grants → 可用 / 累计充值 / 累计已用', async () => {
    const b = await fetchNewApiBalance('https://a6api.vip/v1', 'sk-test', fake(200, {
      total_available: 0.58257, total_granted: 54.982471999999994, total_used: 54.399902,
    }), 1_000);
    expect(b).toEqual({ ok: true, kind: 'balance', currency: 'USD', available: 0.58, used: 54.4, granted: 54.98, at: 1_000 });
  });

  it('baseUrl 没有 /v1 时补上; 404 说清服务商没有余额接口', async () => {
    let seen = '';
    const f = (async (url: string) => { seen = url; return { status: 404, json: async () => ({}) }; }) as any;
    const b = await fetchNewApiBalance('https://relay.example.com/', 'sk', f, 1);
    expect(seen).toBe('https://relay.example.com/v1/dashboard/billing/credit_grants');
    expect(b).toMatchObject({ ok: false, error: '这个服务商没有余额接口' });
  });

  it('默认服务商优先; Key 支持写环境变量名', () => {
    const pick = pickPiProvider(
      { providers: { a6: { baseUrl: 'https://a6api.vip/v1', apiKey: 'sk-literal' }, other: { baseUrl: 'https://x/v1', apiKey: 'A6_KEY' } } },
      { defaultProvider: 'other' },
      {},
      { A6_KEY: 'sk-from-env' } as any,
    );
    expect(pick).toEqual({ name: 'other', baseUrl: 'https://x/v1', key: 'sk-from-env' });
  });
});
