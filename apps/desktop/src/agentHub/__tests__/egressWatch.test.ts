import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
/* 不读本机真的 Hub 设置 / 禁止名单, 拦截记录不写真的 ~/.neox */
vi.mock('../settings.js', () => ({ hubAgentSettings: () => ({}) }));
const blocks: Array<{ why: string; detail: string; kind: string }> = [];
vi.mock('../../director/networkGate.js', async (orig) => ({
  ...(await orig<typeof import('../../director/networkGate.js')>()),
  denyCountries: () => [],
  noteGateBlock: (e: { why: string; detail: string; kind: string }) => { blocks.push(e); },
}));
import { __resetEgressWatch, driftOf, egressDenied, egressDrift, expectedCountryGate, noteDispatchEgress, peekEgressDenied } from '../egressWatch.js';

let dir: string;
let file: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egress-')); file = path.join(dir, 'egress-seen.json'); __resetEgressWatch(); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

const tracer = (country: string | null) => async () => ({ ip: '1.2.3.4', country, colo: 'NRT' });
const flush = () => new Promise((r) => setTimeout(r, 0));

describe('driftOf', () => {
  it('不同国家 → 变了; 同国家 (大小写无关) / 缺一个 → null', () => {
    expect(driftOf({ country: 'jp', at: 1 }, 'US')).toEqual({ was: 'JP', now: 'US', wasAt: 1 });
    expect(driftOf({ country: 'JP', at: 1 }, 'jp')).toBeNull();
    expect(driftOf(undefined, 'US')).toBeNull();
    expect(driftOf({ country: 'JP', at: 1 }, null)).toBeNull();
  });
});

describe('F-07 expectedCountryGate', () => {
  it('没设 / 开源版 → 放行, 不出网', async () => {
    let called = 0;
    const t = async () => { called++; return { ip: null, country: 'US', colo: null }; };
    expect(await expectedCountryGate('codex', 'Codex', { trace: t, official: true, expect: '' })).toBeNull();
    expect(await expectedCountryGate('codex', 'Codex', { trace: t, official: false, expect: 'JP' })).toBeNull();
    expect(called).toBe(0);
  });
  it('国家对上放行 (大小写无关); 对不上 / 测不出来 → 挡下并说清楚', async () => {
    expect(await expectedCountryGate('codex', 'Codex', { trace: tracer('jp'), official: true, expect: 'JP' })).toBeNull();
    __resetEgressWatch();
    expect(await expectedCountryGate('codex', 'Codex', { trace: tracer('US'), official: true, expect: 'jp' })).toContain('现在从 US 出去, 用户设了只从 JP 出去');
    __resetEgressWatch();
    expect(await expectedCountryGate('codex', 'Codex', { trace: tracer(null), official: true, expect: 'JP' })).toContain('测不出它的出口国家');
  });
  it('L-03 控制台用的 (forUser): 写给用户看, 不写「请用户」', async () => {
    const m = await expectedCountryGate('codex', 'Codex', { trace: tracer('US'), official: true, expect: 'JP', forUser: true });
    expect(m).toBe('Codex 现在从 US 出去, 你设了只从 JP 出去。到「网络」里换出口, 或改「只从这里出去」。');
    __resetEgressWatch();
    expect(await expectedCountryGate('codex', 'Codex', { trace: tracer(null), official: true, expect: 'JP', forUser: true })).toContain('先不启动');
  });
  it('L-04 锁定出口 IP: 一样放行; 变了 / 测不出 → 挡 (派活话 / 控制台话各一套); 先看 IP 再看国家', async () => {
    const tr = (ip: string | null, country = 'US') => async () => ({ ip, country, colo: null });
    expect(await expectedCountryGate('codex', 'Codex', { trace: tr('1.2.3.4'), official: true, expect: '', lockIp: '1.2.3.4' })).toBeNull();
    __resetEgressWatch();
    expect(await expectedCountryGate('codex', 'Codex', { trace: tr('5.6.7.8'), official: true, expect: '', lockIp: '1.2.3.4' }))
      .toBe('Codex 这次没派: 出口 IP 变了 (用户锁定的是 1.2.3.4, 现在是 5.6.7.8)。这是 Mevrel 出口防护挡下的, 不是网络故障; 出口 IP 换回来之前重派也会被挡。请用户去 Agent Hub → Codex → 网络 看一下。');
    __resetEgressWatch();
    expect(await expectedCountryGate('codex', 'Codex', { trace: tr('5.6.7.8'), official: true, expect: '', lockIp: '1.2.3.4', forUser: true })).toContain('出口 IP 变了 (锁定的是 1.2.3.4, 现在是 5.6.7.8), 先不启动');
    __resetEgressWatch();
    expect(await expectedCountryGate('codex', 'Codex', { trace: tr(null), official: true, expect: '', lockIp: '1.2.3.4' })).toContain('测不出出口 IP');
    /* IP 对上了但国家不对 (锁 IP + 期望国家同时设): 照样按国家挡 */
    __resetEgressWatch();
    expect(await expectedCountryGate('codex', 'Codex', { trace: tr('1.2.3.4', 'US'), official: true, expect: 'JP', lockIp: '1.2.3.4' })).toContain('只从 JP 出去');
    /* 开源版: 不出网, 都不管 */
    expect(await expectedCountryGate('codex', 'Codex', { trace: tr('5.6.7.8'), official: false, expect: '', lockIp: '1.2.3.4' })).toBeNull();
  });
  it('L-06 禁止出口地区: 在名单里 / 测不出国家 → 挡 (先于锁 IP 和期望国家), 记一笔 why=deny; 不在名单放行', async () => {
    const tr = (ip: string | null, country: string | null) => async () => ({ ip, country, colo: null });
    blocks.length = 0;
    __resetEgressWatch();
    const m = await expectedCountryGate('codex', 'Codex', { trace: tr('1.2.3.4', 'cn'), official: true, expect: 'JP', lockIp: '9.9.9.9', deny: ['CN', 'SG'] });
    expect(m).toBe('Codex 这次没派: 它现在从 CN 出去, 这是用户设的禁止出口地区, 一个请求都没发。这是 Mevrel 出口防护挡下的, 不是网络故障; 出口换走之前重派也会被挡。请用户去 Agent Hub → Codex → 网络 看一下。');
    expect(blocks.at(-1)).toMatchObject({ why: 'deny', detail: '出口 CN (禁止地区)', kind: 'dispatch' });
    __resetEgressWatch();
    expect(await expectedCountryGate('codex', 'Codex', { trace: tr(null, null), official: true, expect: '', lockIp: '', deny: ['CN'], forUser: true }))
      .toBe('测不出 Codex 现在的出口国家, 你设了禁止出口地区, 为稳妥没有连接。到「网络」里测一下。');
    expect(blocks.at(-1)).toMatchObject({ why: 'deny', kind: 'console' });
    __resetEgressWatch();
    expect(await expectedCountryGate('codex', 'Codex', { trace: tr('1.2.3.4', 'US'), official: true, expect: '', lockIp: '', deny: ['CN', 'IN'] })).toBeNull();
  });
  it('L-06 egressDenied (测速 / 额度用): 在名单 → 国家码; 测不出 → ??; 不在 / 没名单 / 开源版 → null', async () => {
    const tr = (country: string | null) => async () => ({ ip: '1.1.1.1', country, colo: null });
    __resetEgressWatch();
    expect(await egressDenied('codex', { trace: tr('sg'), official: true, deny: ['SG'] })).toBe('SG');
    __resetEgressWatch();
    expect(await egressDenied('codex', { trace: tr(null), official: true, deny: ['SG'] })).toBe('??');
    __resetEgressWatch();
    expect(await egressDenied('codex', { trace: tr('US'), official: true, deny: ['SG'] })).toBeNull();
    expect(await egressDenied('codex', { trace: tr('SG'), official: true, deny: [] })).toBeNull();
    expect(await egressDenied('codex', { trace: tr('SG'), official: false, deny: ['SG'] })).toBeNull();
  });
  it('L-12 peekEgressDenied (列表用, 不阻塞): 没名单不测; 没缓存先后台测, 这次 null, 下次给结果', async () => {
    let called = 0;
    const tr = (country: string | null) => async () => { called++; return { ip: '1.1.1.1', country, colo: null }; };
    __resetEgressWatch();
    expect(peekEgressDenied('codex', { trace: tr('CN'), official: true, deny: [] })).toBeNull();
    expect(called).toBe(0);
    expect(peekEgressDenied('codex', { trace: tr('CN'), official: true, deny: ['CN'] })).toBeNull();
    await new Promise((r) => setTimeout(r, 0));
    expect(called).toBe(1);
    expect(peekEgressDenied('codex', { trace: tr('CN'), official: true, deny: ['CN'] })).toBe('CN');
    expect(peekEgressDenied('codex', { trace: tr('CN'), official: true, deny: ['SG'] })).toBeNull();
    expect(peekEgressDenied('codex', { trace: tr('CN'), official: true, deny: ['CN'], now: () => Date.now() + 6 * 60_000 })).toBeNull();
    expect(peekEgressDenied('codex', { trace: tr('CN'), official: false, deny: ['CN'] })).toBeNull();
  });
  it('passive 模式: 绝不主动触发后台外网探测 (防风控)', async () => {
    let called = 0;
    const tr = (country: string | null) => async () => { called++; return { ip: '1.1.1.1', country, colo: null }; };
    __resetEgressWatch();
    expect(peekEgressDenied('codex', { trace: tr('CN'), official: true, deny: ['CN'], passive: true })).toBeNull();
    fs.writeFileSync(file, JSON.stringify({ codex: { country: 'JP', at: Date.now() - 20 * 60_000 } }));
    expect(egressDrift('codex', { trace: tr('US'), official: true, file, passive: true })).toBeNull();
    await flush();
    expect(called).toBe(0);
  });
  it('1 分钟内复用测过的结果, 过了再测', async () => {
    let called = 0;
    const t = async () => { called++; return { ip: null, country: 'JP', colo: null }; };
    const base = Date.now();
    await expectedCountryGate('codex', 'Codex', { trace: t, official: true, expect: 'JP', now: () => base });
    await expectedCountryGate('codex', 'Codex', { trace: t, official: true, expect: 'JP', now: () => base + 30_000 });
    expect(called).toBe(1);
    await expectedCountryGate('codex', 'Codex', { trace: t, official: true, expect: 'JP', now: () => base + 61_000 });
    expect(called).toBe(2);
  });
});

describe('noteDispatchEgress + egressDrift', () => {
  it('派活时 JP, 现在 US → 提醒; 再在 US 派一次 → 消失', async () => {
    await noteDispatchEgress('codex', { trace: tracer('JP'), official: true, file });
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).codex.country).toBe('JP');
    /* 刚测过 JP, 缓存里是 JP → 没变 */
    expect(egressDrift('codex', { trace: tracer('US'), official: true, file })).toBeNull();
    /* 缓存过期 → 后台测到 US, 下一次列表刷新出提醒 */
    const later = () => Date.now() + 10 * 60_000;
    expect(egressDrift('codex', { trace: tracer('US'), official: true, file, now: later })).toBeNull();
    await flush();
    expect(egressDrift('codex', { trace: tracer('US'), official: true, file, now: later })).toMatchObject({ was: 'JP', now: 'US' });
    await noteDispatchEgress('codex', { trace: tracer('US'), official: true, file });
    expect(egressDrift('codex', { trace: tracer('US'), official: true, file })).toBeNull();
  });
  it('测不到国家不覆盖上次的记录', async () => {
    await noteDispatchEgress('codex', { trace: tracer('JP'), official: true, file });
    await noteDispatchEgress('codex', { trace: tracer(null), official: true, file });
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).codex.country).toBe('JP');
  });
  it('开源版: 不出网、不提醒', async () => {
    let called = 0;
    const t = async () => { called++; return { ip: null, country: 'US', colo: null }; };
    await noteDispatchEgress('codex', { trace: t, official: false, file });
    expect(fs.existsSync(file)).toBe(false);
    expect(egressDrift('codex', { trace: t, official: false, file })).toBeNull();
    expect(called).toBe(0);
  });
});
