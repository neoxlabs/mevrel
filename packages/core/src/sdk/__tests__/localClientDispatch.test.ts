import { describe, expect, it } from 'vitest';
import { LocalNeoxClient } from '../localNeoxClient.js';

/** 模拟 main.ts 里那段: 把请求分发到 hono app 的等价物 */
function bridgeWithDispatch(routes: Record<string, unknown>) {
  return {
    handleLocalRequest: async (method: string, path: string, body?: unknown) => {
      const key = `${method} ${path}`;
      if (!(key in routes)) throw new Error(`${key} → 404`);
      const v = routes[key];
      return typeof v === 'function' ? (v as (b?: unknown) => unknown)(body) : v;
    },
  };
}

describe('有 handleLocalRequest 时', () => {
  it('isMcpEnabled 拿得到路由的真实返回', async () => {
    const c = new LocalNeoxClient(() => bridgeWithDispatch({
      'GET /mcp/enabled': { enabled: true },
    }) as any);
    await expect(c.isMcpEnabled()).resolves.toBe(true);
  });

  it('post() 把 body 送到了路由', async () => {
    let seen: unknown = null;
    const c = new LocalNeoxClient(() => bridgeWithDispatch({
      'POST /mcp/enabled': (b: unknown) => { seen = b; return { status: 'ok' }; },
    }) as any);
    await (c as any).post('/mcp/enabled', { enabled: false });
    expect(seen).toEqual({ enabled: false });
  });

  /* setMcpEnabled 自己的契约: 不走 HTTP, 直接打 bridge (哪怕 bridge 有 handleLocalRequest) */
  it('setMcpEnabled 直接打 bridge, 不回落 HTTP', async () => {
    const calls: unknown[] = [];
    const c = new LocalNeoxClient(() => ({
      setMcpEnabled: (v: boolean) => { calls.push(v); },
      handleLocalRequest: async () => { throw new Error('不该走到 HTTP'); },
    }) as any);
    await c.setMcpEnabled(false);
    expect(calls).toEqual([false]);
  });

  it('listMcpServers / listSkills 这类 GET 也走得通', async () => {
    const c = new LocalNeoxClient(() => bridgeWithDispatch({
      'GET /mcp/servers': [{ name: 'fs' }],
      'GET /skills': { skills: [{ id: 'a' }] },
    }) as any);
    await expect(c.listMcpServers()).resolves.toEqual([{ name: 'fs' }]);
  });
});

describe('没有 handleLocalRequest 时', () => {
  /* 这正是用户碰到的形状 —— 但必须是**响亮的错误**, 不能是静默的 undefined */
  it('抛错而不是静默返回 undefined', async () => {
    const c = new LocalNeoxClient(() => ({}) as any);
    await expect(c.isMcpEnabled()).rejects.toThrow(/no handler in this runtime/);
  });

  it('post 同理', async () => {
    const c = new LocalNeoxClient(() => ({}) as any);
    await expect((c as any).post('/mcp/enabled', { enabled: true }))
      .rejects.toThrow(/no handler in this runtime/);
  });
});

describe('后台任务操作: 进程内必须直接打 bridge (不许回落 HTTP)', () => {
  function bridgeNoDispatch() {
    const calls: string[] = [];
    return {
      calls,
      /* 故意不提供 handleLocalRequest —— 复现桌面 bridge 的真实形状 */
      killBackgroundTask: (pid: number, force?: boolean) => { calls.push(`kill:${pid}:${!!force}`); },
      pauseBackgroundTask: (pid: number) => { calls.push(`pause:${pid}`); },
      resumeBackgroundTask: (pid: number) => { calls.push(`resume:${pid}`); },
    };
  }

  it('kill / pause / resume 都直达 bridge', async () => {
    const b = bridgeNoDispatch();
    const c = new LocalNeoxClient(() => b as never);
    await c.killBackgroundTask(4321, true);
    await c.pauseBackgroundTask(4321);
    await c.resumeBackgroundTask(4321);
    expect(b.calls).toEqual(['kill:4321:true', 'pause:4321', 'resume:4321']);
  });

  it('bridge 没实现这几个方法时也不抛 —— 上层已按 { ok } 判定, 抛了会变成裸 IPC 异常', async () => {
    const c = new LocalNeoxClient(() => ({}) as never);
    await expect(c.pauseBackgroundTask(1)).resolves.toBeUndefined();
    await expect(c.resumeBackgroundTask(1)).resolves.toBeUndefined();
    await expect(c.killBackgroundTask(1)).resolves.toBeUndefined();
  });
});
