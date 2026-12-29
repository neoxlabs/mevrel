import { describe, expect, it } from 'vitest';
import { gateScore, type GateFacts } from '../gateScore';

const now = 1_000_000_000;
const base: GateFacts = { guardOn: true, trusted: true, denied: null, country: 'US', ip: '1.1.1.1', hops: [{ ok: true, ms: 400 }, { ok: true, ms: 600 }], testedAt: now - 60_000, now };

describe('gateScore', () => {
  it('全都好: 防护 25 + 常用 25 + 接口通 15 + 测得新 10 = 75 → ok; 再锁 IP / 设期望国家一致 → 100 safe', () => {
    expect(gateScore(base)).toMatchObject({ score: 75, level: 'ok' });
    const full = gateScore({ ...base, lockIp: '1.1.1.1', expectCountry: 'us' });
    expect(full).toMatchObject({ score: 100, level: 'safe' });
    expect(full.tags.map((t) => t.label)).toEqual(['防护开', '常用网络', 'IP 已锁定', '只从 us', '600ms']);
  });
  it('一票否决: 禁止地区 / IP 变了 / 国家不对 → 0 分 blocked, 第一个标签说原因', () => {
    expect(gateScore({ ...base, denied: 'CN' })).toMatchObject({ score: 0, level: 'blocked', veto: '出口在禁止地区 (CN)' });
    expect(gateScore({ ...base, lockIp: '9.9.9.9' })).toMatchObject({ score: 0, level: 'blocked' });
    const c = gateScore({ ...base, expectCountry: 'JP' });
    expect(c).toMatchObject({ score: 0, level: 'blocked' });
    expect(c.tags[0]).toMatchObject({ key: 'veto', tone: 'bad' });
  });
  it('陌生网络 + 防护关 + 没测 → risky, 标签照实', () => {
    const r = gateScore({ ...base, guardOn: false, trusted: false, hops: null, testedAt: null });
    expect(r).toMatchObject({ score: 0, level: 'risky' });
    expect(r.tags.map((t) => t.label)).toEqual(['防护关', '陌生网络', 'IP 没锁', '还没测']);
  });
  it('慢 (>1.5s) 少给分; 接口不通不给; 测太久前提示重测', () => {
    expect(gateScore({ ...base, hops: [{ ok: true, ms: 1800 }] }).score).toBe(68);
    expect(gateScore({ ...base, hops: [{ ok: false, ms: null }] }).tags.find((t) => t.key === 'lat')).toMatchObject({ label: '接口不通', tone: 'bad' });
    expect(gateScore({ ...base, testedAt: now - 20 * 60_000 }).tags.at(-1)).toMatchObject({ label: '该重测了' });
  });
});
