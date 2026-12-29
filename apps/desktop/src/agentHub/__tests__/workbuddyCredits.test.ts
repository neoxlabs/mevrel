/** WorkBuddy 账户积分: 响应解析 + 客户端没开时的报错 (不连真 socket, 不碰真登录态) */
import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fetchWorkbuddyCredits, parseWorkbuddyCredits } from '../workbuddyCredits.js';

describe('WorkBuddy 账户积分', () => {
  it('按 CreditGroups 汇总总量 / 已用 / 剩余, 套餐名照客户端', () => {
    const v = parseWorkbuddyCredits({
      code: 0,
      data: {
        TotalCredits: '1993.08000002',
        SubscriptionPackageName: '体验版',
        IsPaidUser: false,
        CreditGroups: [
          { Kind: 'plan_base', Name: '套餐基础积分', CycleTotalCapacity: '500', CycleRemainCapacity: '493.08000002', CycleUsedCapacity: '6.91999998' },
          { Kind: 'benefit', Name: '平台奖励积分', CycleTotalCapacity: '1500', CycleRemainCapacity: '1500', CycleUsedCapacity: '0' },
        ],
      },
    });
    expect(v).toMatchObject({ ok: true, total: 2000, used: 6.92, remaining: 1993.08, plan: '体验版', isPaid: false });
    expect(v.ok && v.groups).toEqual([
      { kind: 'plan_base', name: '套餐基础积分', total: 500, used: 6.92, remaining: 493.08 },
      { kind: 'benefit', name: '平台奖励积分', total: 1500, used: 0, remaining: 1500 },
    ]);
  });

  it('没有 CreditGroups 时退回 Packages; 老接口只给 TotalCredits 也能算', () => {
    const a = parseWorkbuddyCredits({ code: 0, data: { Packages: [{ PackageCode: 'X', CycleTotalCapacity: '10', CycleRemainCapacity: '7' }] } });
    expect(a).toMatchObject({ ok: true, total: 10, used: 3, remaining: 7 });
    const b = parseWorkbuddyCredits({ code: 0, data: { TotalCredits: '8' } });
    expect(b).toMatchObject({ ok: true, total: 8, remaining: 0, groups: [] });
  });

  it('业务错误码 / 空响应不当成 0 积分', () => {
    expect(parseWorkbuddyCredits({ code: 401, msg: 'not login' })).toMatchObject({ ok: false, error: 'not login' });
    expect(parseWorkbuddyCredits(null)).toMatchObject({ ok: false });
  });

  it('客户端没开: 找不到 endpoint.json 就报一句, 不发请求', async () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-credits-'));
    const r = await fetchWorkbuddyCredits(true, { home: d, env: {} as NodeJS.ProcessEnv });
    expect(r).toMatchObject({ ok: false, error: 'WorkBuddy 没在运行 (找不到本机登录态)' });
    fs.rmSync(d, { recursive: true, force: true });
  });
});
