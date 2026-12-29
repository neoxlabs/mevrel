import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { ServerHealthHeartbeat } from '../serverHealthHeartbeat.js';


const originalFetch = globalThis.fetch;

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => {
  vi.useRealTimers();
  globalThis.fetch = originalFetch;
});

describe('心跳保活标识', () => {
  it('/health 请求必须带 x-neox-client — 否则 server 不认为有人在用', async () => {
    const seen: Array<Record<string, string>> = [];
    globalThis.fetch = vi.fn(async (_url: any, init: any) => {
      seen.push((init?.headers ?? {}) as Record<string, string>);
      return { ok: true, status: 200 } as any;
    }) as any;

    const hb = new ServerHealthHeartbeat({
      healthUrl: 'http://127.0.0.1:4399/health',
      intervalMs: 1000,
      onServerUnreachable: async () => {},
    });
    hb.start();
    await vi.advanceTimersByTimeAsync(1100);
    hb.stop();

    expect(seen.length).toBeGreaterThan(0);
    expect(seen[0]['x-neox-client']).toBe('cli-interactive');
  });
});

describe('恢复不会无限期挂住', () => {
  it('恢复卡死时心跳仍能继续 — 不是永久停摆', async () => {
    /* 模拟后端彻底不应答: 健康检查失败, 且恢复动作永不 resolve */
    globalThis.fetch = vi.fn(async () => { throw new Error('ECONNREFUSED'); }) as any;
    let recoveryStarted = 0;
    const hb = new ServerHealthHeartbeat({
      healthUrl: 'http://127.0.0.1:4399/health',
      intervalMs: 500,
      failThreshold: 1,
      onServerUnreachable: async () => {
        recoveryStarted += 1;
        await new Promise(() => { /* 永远不 resolve —— 正是现场那种情况 */ });
      },
    });
    hb.start();

    /* 第一次触发恢复 */
    await vi.advanceTimersByTimeAsync(600);
    expect(recoveryStarted).toBe(1);

    /* 恢复挂住期间, 推进远超单次恢复上限 (30s) 的时间。
     * 如果没有超时保护, recovering 会永远为 true, 恢复再也不会被触发第二次。 */
    await vi.advanceTimersByTimeAsync(40_000);
    expect(recoveryStarted).toBeGreaterThan(1);

    hb.stop();
  });

  it('stop() 之后不再发起检查', async () => {
    const calls: number[] = [];
    globalThis.fetch = vi.fn(async () => { calls.push(Date.now()); return { ok: true, status: 200 } as any; }) as any;
    const hb = new ServerHealthHeartbeat({
      healthUrl: 'http://127.0.0.1:4399/health',
      intervalMs: 500,
      onServerUnreachable: async () => {},
    });
    hb.start();
    await vi.advanceTimersByTimeAsync(1100);
    const before = calls.length;
    hb.stop();
    await vi.advanceTimersByTimeAsync(3000);
    expect(calls.length).toBe(before);
  });
});
