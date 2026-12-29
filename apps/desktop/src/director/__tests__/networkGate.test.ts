import { describe, it, expect, beforeEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  checkNetworkGate, decide, egressPrefix, fingerprintOf, listTrustedNetworks, noteAccountUse, noteRunStart, parseTrace,
  removeTrustedNetwork, setNetworkGateEnabled, trustCurrentNetwork, __resetGateCache, __resetRunStarts, type RawNetwork,
  subscriptionNetworkGate, decideGate, onGateBlocked, onGateResolved, renameTrustedNetwork, type GateBlocked,
  isDeniedCountry, denyCountries, setDenyCountries, noteGateBlock, recentGateBlocks,
} from '../networkGate.js';

const tmpFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'nx-gate-')), 'networks.json');
const home: RawNetwork = { gateway: '192.168.1.1', gatewayMac: 'aa:bb:cc:dd:ee:ff', ssid: 'HomeWiFi' };
const cafe: RawNetwork = { gateway: '10.0.0.1', gatewayMac: '11:22:33:44:55:66', ssid: 'Cafe' };

/* 拦截记录也写临时目录 (别碰真的 ~/.neox) */
const deps = (file: string, local: RawNetwork, egress: Pick<RawNetwork, 'egressPrefix' | 'country'> = {}, official = false) => ({
  file, logFile: path.join(path.dirname(file), 'gate-log.json'), officialServices: official, readLocal: async () => local, readEgress: async () => egress, now: () => 1_000,
});

beforeEach(() => { __resetGateCache(); __resetRunStarts(); });

describe('指纹', () => {
  it('出口 IP 只取网段', () => {
    expect(egressPrefix('203.0.113.77')).toBe('203.0.113.0/24');
    expect(egressPrefix('2001:db8:abcd:12::1')).toBe('2001:db8:abcd::/48');
    expect(egressPrefix('nonsense')).toBeUndefined();
  });
  it('解析 Cloudflare trace', () => {
    expect(parseTrace('fl=1\nip=203.0.113.77\nloc=US\n')).toEqual({ ip: '203.0.113.77', loc: 'US' });
  });
  it('只存哈希, 不含明文 IP / Wi-Fi 名', () => {
    const fp = fingerprintOf({ ...home, egressPrefix: '203.0.113.0/24', country: 'US' }, 'salt');
    const s = JSON.stringify(fp);
    expect(s).not.toContain('HomeWiFi');
    expect(s).not.toContain('192.168');
    expect(s).not.toContain('203.0');
    expect(fp.label).toBe('Wi-Fi · 出口 US');
  });
  it('换盐指纹就变', () => {
    expect(fingerprintOf(home, 'a').local).not.toBe(fingerprintOf(home, 'b').local);
  });
});

describe('decide', () => {
  const fp = fingerprintOf(home, 's');
  it('关掉 / 拿不到指纹 / 第一次 → 放行', () => {
    expect(decide(fp, { enabled: false, trusted: [] })).toMatchObject({ verdict: 'allow', reason: 'disabled' });
    expect(decide({ local: null, egress: null, label: '' }, { enabled: true, trusted: [{ id: 'x', local: 'q', egress: null, label: '', addedAt: 0, lastSeenAt: 0 }] }))
      .toMatchObject({ verdict: 'allow', reason: 'no-fingerprint' });
    expect(decide(fp, { enabled: true, trusted: [] })).toMatchObject({ verdict: 'allow', reason: 'first-network' });
  });
  it('有出口指纹时只看出口 (同一出口换 Wi-Fi 也放行)', () => {
    const a = fingerprintOf({ ...home, egressPrefix: '1.2.3.0/24', country: 'CN' }, 's');
    const b = fingerprintOf({ ...cafe, egressPrefix: '1.2.3.0/24', country: 'CN' }, 's');
    expect(decide(b, { enabled: true, trusted: [{ id: 'x', ...a, addedAt: 0, lastSeenAt: 0 }] }).verdict).toBe('allow');
    const abroad = fingerprintOf({ ...home, egressPrefix: '9.9.9.0/24', country: 'JP' }, 's');
    expect(decide(abroad, { enabled: true, trusted: [{ id: 'x', ...a, addedAt: 0, lastSeenAt: 0 }] }).verdict).toBe('ask');
  });
});

describe('checkNetworkGate (开源版: 只看本机)', () => {
  it('第一次自动记为常用, 之后同网络放行, 换网络要问', async () => {
    const f = tmpFile();
    expect(await checkNetworkGate('dispatch', deps(f, home))).toMatchObject({ verdict: 'allow', reason: 'first-network' });
    expect(listTrustedNetworks(f).trusted).toHaveLength(1);
    expect(await checkNetworkGate('dispatch', deps(f, home))).toMatchObject({ verdict: 'allow', reason: 'trusted' });
    const v = await checkNetworkGate('login', deps(f, cafe));
    expect(v.verdict).toBe('ask');
    if (v.verdict === 'ask') expect(v.message).toContain('不是平时那个网络');
  });
  it('确认是我的网络 → 记住; 删掉后又要问; 关掉闸直接放行', async () => {
    const f = tmpFile();
    await checkNetworkGate('dispatch', deps(f, home));
    const added = await trustCurrentNetwork(deps(f, cafe));
    expect((await checkNetworkGate('dispatch', deps(f, cafe))).verdict).toBe('allow');
    removeTrustedNetwork(added.id, f);
    expect((await checkNetworkGate('dispatch', deps(f, cafe))).verdict).toBe('ask');
    setNetworkGateEnabled(false, f);
    expect(await checkNetworkGate('dispatch', deps(f, cafe))).toMatchObject({ verdict: 'allow', reason: 'disabled' });
  });
  it('开源版不出网: officialServices=false 时不调 readEgress', async () => {
    const f = tmpFile();
    let called = false;
    await checkNetworkGate('quota', { ...deps(f, home), readEgress: async () => { called = true; return {}; } });
    expect(called).toBe(false);
  });
  it('文件里没有明文网络信息, 权限 600', async () => {
    const f = tmpFile();
    await checkNetworkGate('dispatch', deps(f, home, { egressPrefix: '203.0.113.0/24', country: 'US' }, true));
    const raw = fs.readFileSync(f, 'utf8');
    expect(raw).not.toContain('HomeWiFi');
    expect(raw).not.toContain('203.0.113');
    if (process.platform !== 'win32') expect(fs.statSync(f).mode & 0o777).toBe(0o600);
  });
});

describe('D-12 异常并发', () => {
  it('10 分钟内第 7 次起提醒, 窗口外重新计', () => {
    for (let i = 0; i < 6; i++) expect(noteRunStart('codex:main', 1000 + i)).toBeNull();
    expect(noteRunStart('codex:main', 2000)).toContain('风控');
    expect(noteRunStart('codex:main', 2000 + 11 * 60_000)).toBeNull();
    expect(noteRunStart('claude:main', 2000)).toBeNull();
  });
});

describe('E-07 多账号轮换', () => {
  beforeEach(() => __resetRunStarts());
  it('同一家 30 分钟内换账号 → 提醒一次, 不重复说; 别家不算', () => {
    expect(noteAccountUse('codex', 'a', 1000)).toBeNull();
    expect(noteAccountUse('codex', 'a', 2000)).toBeNull();
    expect(noteAccountUse('claude', 'x', 2500)).toBeNull();
    expect(noteAccountUse('codex', 'b', 3000)).toContain('2 个账号');
    expect(noteAccountUse('codex', 'a', 4000)).toBeNull();
    /* 窗口过了只剩一个账号 → 不提醒 */
    expect(noteAccountUse('codex', 'a', 3000 + 31 * 60_000)).toBeNull();
  });
});

describe('L-06 禁止出口地区 / L-05 拦截记录', () => {
  it('isDeniedCountry: 没名单不禁; 在名单 (大小写无关) 禁; 测不出国家 (有名单时) 禁', () => {
    expect(isDeniedCountry('CN', [])).toBe(false);
    expect(isDeniedCountry(null, [])).toBe(false);
    expect(isDeniedCountry('cn', ['CN', 'SG'])).toBe(true);
    expect(isDeniedCountry('US', ['CN', 'SG'])).toBe(false);
    expect(isDeniedCountry(null, ['CN'])).toBe(true);
    expect(isDeniedCountry('  ', ['CN'])).toBe(true);
  });
  it('setDenyCountries 去重 / 大写 / 丢掉不像国家码的; 读回来一样; 没设是空', () => {
    const f = tmpFile();
    expect(denyCountries(f)).toEqual([]);
    expect(setDenyCountries(['cn', 'SG', 'cn', 'india', 'in', 7], f)).toEqual(['CN', 'SG', 'IN']);
    expect(denyCountries(f)).toEqual(['CN', 'SG', 'IN']);
    expect(listTrustedNetworks(f).denyCountries).toEqual(['CN', 'SG', 'IN']);
  });
  it('拦截记录: 新的在前, 最多留 20 条, 读坏文件给空', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nx-glog-'));
    const log = path.join(dir, 'gate-log.json');
    for (let i = 0; i < 25; i++) noteGateBlock({ agentId: 'codex', why: 'deny', detail: `d${i}`, kind: 'dispatch', at: i }, log);
    const all = recentGateBlocks(50, log);
    expect(all).toHaveLength(20);
    expect(all[0]).toMatchObject({ detail: 'd24', at: 24 });
    expect(recentGateBlocks(3, log).map((x) => x.detail)).toEqual(['d24', 'd23', 'd22']);
    fs.writeFileSync(log, 'not json');
    expect(recentGateBlocks(5, log)).toEqual([]);
  });
  it('常用网络闸: 用户「先不派」/ 没界面 → 记一笔 why=network; 点「是我的网络」不记', async () => {
    const f = tmpFile();
    await checkNetworkGate('dispatch', deps(f, home));
    __resetGateCache();
    const d = deps(f, cafe);
    /* 没界面在听 */
    await subscriptionNetworkGate('codex', 'subscription', 'dispatch', d);
    expect(recentGateBlocks(5, d.logFile)[0]).toMatchObject({ agentId: 'codex', why: 'network', kind: 'dispatch' });
    /* 有界面: 放行不记, 挡下记 (kind 跟着来源) */
    const got: GateBlocked[] = [];
    const off = onGateBlocked((e) => got.push(e));
    const ok = subscriptionNetworkGate('codex', 'subscription', 'dispatch', d);
    await new Promise((r) => setTimeout(r, 0));
    await decideGate(got[0].id, 'trust', d);
    expect(await ok).toBeNull();
    expect(recentGateBlocks(5, d.logFile)).toHaveLength(1);
    off();
  });
});

describe('F-05 常用网络改名', () => {
  it('改名存 name, 自动名留着; 清空回到自动名; 超长截断; 不存在的 id 返回 false', async () => {
    const f = tmpFile();
    await checkNetworkGate('dispatch', deps(f, home));
    const id = listTrustedNetworks(f).trusted[0].id;
    expect(renameTrustedNetwork(id, '  家  ', f)).toBe(true);
    expect(listTrustedNetworks(f).trusted[0]).toMatchObject({ name: '家', label: 'Wi-Fi' });
    renameTrustedNetwork(id, 'x'.repeat(40), f);
    expect(listTrustedNetworks(f).trusted[0].name).toHaveLength(24);
    renameTrustedNetwork(id, '', f);
    expect(listTrustedNetworks(f).trusted[0].name).toBeUndefined();
    expect(renameTrustedNetwork('nope', '公司', f)).toBe(false);
  });
});

describe('F-04 挂住派活等用户', () => {
  /* 先在家里派一次 (自动记为常用), 再换到咖啡馆 */
  const atCafe = async () => {
    const f = tmpFile();
    await checkNetworkGate('dispatch', deps(f, home));
    __resetGateCache();
    return f;
  };
  const listen = () => {
    const got: GateBlocked[] = [];
    const off = onGateBlocked((e) => got.push(e));
    return { got, off };
  };

  it('没有界面在听: 直接挡下 (老行为)', async () => {
    const f = await atCafe();
    expect(await subscriptionNetworkGate('codex', 'subscription', 'dispatch', deps(f, cafe))).toContain('是我的网络');
  });
  it('API Key 不管', async () => {
    const f = await atCafe();
    const { off } = listen();
    expect(await subscriptionNetworkGate('codex', 'api_key', 'dispatch', deps(f, cafe))).toBeNull();
    off();
  });
  it('弹窗带会话 / 任务 / 目录; 点「是我的网络」→ 记常用, 挂着的两家都放行', async () => {
    const f = await atCafe();
    const { got, off } = listen();
    const resolved: string[] = [];
    const offR = onGateResolved((ids) => resolved.push(...ids));
    const a = subscriptionNetworkGate('codex', 'subscription', 'dispatch', deps(f, cafe), { sessionId: 's1', task: '  修一下\n 登录页  ', cwd: '/w/app' });
    const b = subscriptionNetworkGate('antigravity', undefined, 'dispatch', deps(f, cafe));
    await new Promise((r) => setTimeout(r, 0));
    expect(got).toHaveLength(2);
    expect(got[0]).toMatchObject({ agentId: 'codex', sessionId: 's1', task: '修一下 登录页', cwd: '/w/app' });
    expect(await decideGate(got[0].id, 'trust', deps(f, cafe))).toBe(2);
    expect(await a).toBeNull();
    expect(await b).toBeNull();
    expect(resolved.sort()).toEqual(got.map((g) => g.id).sort());
    expect(listTrustedNetworks(f).trusted).toHaveLength(2);
    off(); offR();
  });
  it('L-03 控制台启动: 事件带 kind=console (弹窗文案用); 不传默认 dispatch', async () => {
    const f = await atCafe();
    const { got, off } = listen();
    const a = subscriptionNetworkGate('antigravity', undefined, 'dispatch', deps(f, cafe), { task: '控制台 · 开新会话', kind: 'console' });
    const b = subscriptionNetworkGate('codex', 'subscription', 'dispatch', deps(f, cafe));
    await new Promise((r) => setTimeout(r, 0));
    expect(got.map((g) => g.kind)).toEqual(['console', 'dispatch']);
    await decideGate(got[0].id, 'deny');
    await decideGate(got[1].id, 'deny');
    expect(await a).toContain('是我的网络');
    expect(await b).toContain('是我的网络');
    off();
  });
  it('「先不派」只挡这一个; 已处理过的再回话无效', async () => {
    const f = await atCafe();
    const { got, off } = listen();
    const a = subscriptionNetworkGate('codex', 'subscription', 'dispatch', deps(f, cafe));
    await new Promise((r) => setTimeout(r, 0));
    expect(await decideGate(got[0].id, 'deny')).toBe(1);
    expect(await a).toContain('是我的网络');
    expect(await decideGate(got[0].id, 'trust')).toBe(0);
    expect(listTrustedNetworks(f).trusted).toHaveLength(1);
    off();
  });
  it('超时 / 对话里停掉 → 挡下', async () => {
    const f = await atCafe();
    const { off } = listen();
    expect(await subscriptionNetworkGate('codex', 'subscription', 'dispatch', { ...deps(f, cafe), waitMs: 5 })).toContain('是我的网络');
    const ac = new AbortController();
    const p = subscriptionNetworkGate('codex', 'subscription', 'dispatch', deps(f, cafe), { signal: ac.signal });
    await new Promise((r) => setTimeout(r, 0));
    ac.abort();
    expect(await p).toContain('是我的网络');
    off();
  });
});
