import { beforeEach, describe, expect, it } from 'vitest';
import { __resetSlots, acquireSlot, recheckSlots, slotsActive, slotsQueued } from '../runSlots.js';

beforeEach(() => __resetSlots());
const tick = () => new Promise((r) => setTimeout(r, 0));

describe('runSlots (G-01 排队 / G-02 按账号)', () => {
  it('没上限: 随便进', async () => {
    const a = await acquireSlot('codex', () => undefined);
    const b = await acquireSlot('codex', () => undefined);
    expect(a && b).toBeTruthy();
    expect(slotsActive('codex')).toBe(2);
  });

  it('上限 2: 第三个排队并报一次; 前面放一个就轮到它 (先到先跑)', async () => {
    const cap = () => 2;
    const r1 = await acquireSlot('codex:~/.codex', cap);
    await acquireSlot('codex:~/.codex', cap);
    const queued: Array<{ running: number; cap: number; ahead: number }> = [];
    const order: string[] = [];
    const p3 = acquireSlot('codex:~/.codex', cap, { onQueued: (i) => queued.push(i) }).then((r) => { order.push('3'); return r; });
    const p4 = acquireSlot('codex:~/.codex', cap, { onQueued: (i) => queued.push(i) }).then((r) => { order.push('4'); return r; });
    await tick();
    expect(queued).toEqual([{ running: 2, cap: 2, ahead: 0 }, { running: 2, cap: 2, ahead: 1 }]);
    expect(slotsQueued('codex:~/.codex')).toBe(2);
    r1!();
    r1!(); /* 重复释放不多放一个 */
    await tick();
    expect(order).toEqual(['3']);
    expect(slotsActive('codex:~/.codex')).toBe(2);
    (await p3)!();
    await tick();
    expect(order).toEqual(['3', '4']);
    expect(await p4).toBeTypeOf('function');
  });

  it('按账号分别算: 两个账号各 2 个', async () => {
    const cap = () => 2;
    for (const k of ['codex:~/.codex', 'codex:~/.codex', 'codex:~/.codex-bnb1', 'codex:~/.codex-bnb1']) {
      expect(await acquireSlot(k, cap)).toBeTypeOf('function');
    }
    let queued = false;
    void acquireSlot('codex:~/.codex-bnb1', cap, { onQueued: () => { queued = true; } });
    await tick();
    expect(queued).toBe(true);
  });

  it('排队时被停掉: 返回 null, 退出队列', async () => {
    await acquireSlot('pi', () => 1);
    const ac = new AbortController();
    const p = acquireSlot('pi', () => 1, { signal: ac.signal });
    await tick();
    expect(slotsQueued('pi')).toBe(1);
    ac.abort();
    expect(await p).toBeNull();
    expect(slotsQueued('pi')).toBe(0);
  });

  it('上限调大后 recheck: 排着的马上进', async () => {
    let cap = 1;
    await acquireSlot('pi', () => cap);
    let got = false;
    void acquireSlot('pi', () => cap).then(() => { got = true; });
    await tick();
    expect(got).toBe(false);
    cap = 2;
    recheckSlots();
    await tick();
    expect(got).toBe(true);
  });

  it('9.7 Director 总位: 先占总位再占各家, 跨家合计到上限就排队; 关掉 (cap undefined) 排着的放行', async () => {
    let cap: number | undefined = 1;
    const take = async (own: string) => {
      const all = await acquireSlot('director:all', () => cap);
      const mine = await acquireSlot(own, () => undefined);
      return () => { mine!(); all!(); };
    };
    const r1 = await take('codex');
    let second = false;
    void take('claude').then(() => { second = true; });
    await tick();
    expect(second).toBe(false);
    expect(slotsQueued('director:all')).toBe(1);
    r1();
    await tick();
    expect(second).toBe(true);
    expect(slotsActive('codex')).toBe(0);
    let third = false;
    void take('antigravity').then(() => { third = true; });
    await tick();
    expect(third).toBe(false);
    cap = undefined;
    recheckSlots();
    await tick();
    expect(third).toBe(true);
  });
});
