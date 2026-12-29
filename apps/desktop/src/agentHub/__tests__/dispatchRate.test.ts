import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { dispatchLimits, rateVerdict, takeDispatchToken } from '../dispatchRate.js';

const MIN = 60_000;
let dir: string;
let file: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rate-')); file = path.join(dir, 'times.json'); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

describe('rateVerdict (纯函数)', () => {
  it('每小时 3 次: 第 4 次挡, 最早那次满 1 小时后能再派', () => {
    const now = 1_000 * MIN;
    const t = [now - 50 * MIN, now - 30 * MIN, now - 10 * MIN];
    expect(rateVerdict(t, now, { perHour: 3 })).toEqual({ ok: false, window: 'hour', used: 3, limit: 3, nextAt: now - 50 * MIN + 60 * MIN });
    expect(rateVerdict(t, now, { perHour: 4 })).toEqual({ ok: true });
    /* 1 小时外的不算 */
    expect(rateVerdict([now - 70 * MIN, ...t.slice(1)], now, { perHour: 3 })).toEqual({ ok: true });
  });
  it('每天上限: 24 小时窗口', () => {
    const now = 3_000 * MIN;
    const t = [now - 23 * 60 * MIN, now - 2 * 60 * MIN];
    expect(rateVerdict(t, now, { perDay: 2 })).toMatchObject({ ok: false, window: 'day', nextAt: now - 23 * 60 * MIN + 24 * 60 * MIN });
    expect(rateVerdict(t, now, { perDay: 3 })).toEqual({ ok: true });
  });
});

describe('takeDispatchToken', () => {
  it('没设上限: 放行且不写盘', () => {
    expect(takeDispatchToken('codex', 'Codex', {}, { file })).toBeNull();
    expect(fs.existsSync(file)).toBe(false);
  });
  it('每小时 2 次: 前两次放行并记下, 第三次挡下 (话里有几点能再派、别重试), 不记; 按账号分开', () => {
    const now = 10_000 * MIN;
    expect(takeDispatchToken('codex:~/.codex', 'Codex', { perHour: 2 }, { file, now })).toBeNull();
    expect(takeDispatchToken('codex:~/.codex', 'Codex', { perHour: 2 }, { file, now: now + MIN })).toBeNull();
    const msg = takeDispatchToken('codex:~/.codex', 'Codex', { perHour: 2 }, { file, now: now + 2 * MIN });
    expect(msg).toMatch(/Codex 这次没派: 最近 1 小时内已经派了 2 次.*每小时 2 次.*\d\d:\d\d 以后能再派.*别重试/);
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))['codex:~/.codex']).toHaveLength(2);
    expect(takeDispatchToken('codex:~/.codex-a6', 'Codex', { perHour: 2 }, { file, now: now + 2 * MIN })).toBeNull();
    /* 1 小时后又能派; 24 小时外的记录被清掉 */
    expect(takeDispatchToken('codex:~/.codex', 'Codex', { perHour: 2 }, { file, now: now + 61 * MIN })).toBeNull();
    takeDispatchToken('pi', 'Pi', { perDay: 9 }, { file, now: now + 26 * 60 * MIN });
    expect(Object.keys(JSON.parse(fs.readFileSync(file, 'utf8')))).toEqual(['pi']);
  });
});

describe('E-02 订阅账号默认上限', () => {
  it('没设过 + 订阅 → 每小时 20 / 每天 200', () => {
    expect(dispatchLimits({}, 'subscription')).toEqual({ perHour: 20, perDay: 200 });
  });
  it('用户选了不限 (0) → 不限; Key 账号没默认', () => {
    expect(dispatchLimits({ maxPerHour: 0, maxPerDay: 0 }, 'subscription')).toEqual({ perHour: 0, perDay: 0 });
    expect(dispatchLimits({}, 'api_key')).toEqual({ perHour: undefined, perDay: undefined });
    expect(dispatchLimits({ maxPerHour: 5 }, 'subscription')).toEqual({ perHour: 5, perDay: 200 });
  });
});
