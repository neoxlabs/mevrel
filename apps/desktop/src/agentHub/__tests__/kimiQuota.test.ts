/** O-08 Kimi /usages (假 fetch, 临时目录造登录文件, 不碰真 ~/.kimi-code) */
import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fetchKimiQuota, parseKimiUsages } from '../kimiQuota.js';

const home = (cred?: unknown) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'kimi-q-'));
  if (cred) { fs.mkdirSync(path.join(d, 'credentials')); fs.writeFileSync(path.join(d, 'credentials', 'kimi-code.json'), JSON.stringify(cred)); }
  return { KIMI_CODE_HOME: d } as NodeJS.ProcessEnv;
};

describe('Kimi 订阅额度', () => {
  it('解析 5 小时 / 7 天 / 本月, 剩余按 used_ratio', () => {
    const p = parseKimiUsages({ usages: { limit_5h: { used_ratio: 0.25, reset_time: '2026-11-27T12:00:00Z' }, limit_7d: { used_ratio: '0.1' }, limit_month_total: {} } });
    expect(p.windows).toEqual([
      { id: 'limit_5h', label: '5 小时', usedPercent: 25, resetsAt: Date.parse('2026-11-27T12:00:00Z') },
      { id: 'limit_7d', label: '7 天', usedPercent: 10, resetsAt: null },
    ]);
  });
  it('没登 / 过期不请求; 正常带 Bearer 去 /usages', async () => {
    const never = async () => { throw new Error('不该请求'); };
    expect(await fetchKimiQuota(home(), never, 1000)).toMatchObject({ ok: false, error: '没登 Kimi 账号 (kimi login)' });
    expect(await fetchKimiQuota(home({ access_token: 't', expires_at: 1 }), never, 10_000)).toMatchObject({ ok: false });
    let seen: { url: string; auth: string } | null = null;
    const f = async (url: string, init: { headers: Record<string, string> }) => { seen = { url, auth: init.headers.Authorization }; return { status: 200, json: async () => ({ usages: { limit_5h: { used_ratio: 0.5 } } }) }; };
    const r = await fetchKimiQuota(home({ access_token: 'tok', expires_at: 9e9 }), f, 1000);
    expect(r).toMatchObject({ ok: true, kind: 'windows' });
    expect(seen).toEqual({ url: 'https://api.kimi.com/coding/v1/usages', auth: 'Bearer tok' });
  });
});
