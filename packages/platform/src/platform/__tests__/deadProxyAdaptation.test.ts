import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const ENV_KEYS = [
  'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY',
  'http_proxy', 'https_proxy', 'all_proxy', 'no_proxy',
  'NEOX_PROXY_ENV_SYNTHETIC',
] as const;
let saved: Record<string, string | undefined> = {};

beforeEach(() => {
  saved = {};
  for (const k of ENV_KEYS) { saved[k] = process.env[k]; delete process.env[k]; }
});
afterEach(async () => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  const { setGlobalDispatcher, Agent } = await import('undici');
  setGlobalDispatcher(new Agent());
});

async function freshModule() {
  vi.resetModules();
  return import('../systemProxy.js');
}

describe('① 我们转发的 env 副本不算"用户的明确意图"', () => {
  it('带指纹的 env 被跳过 —— 探测继续读真正的系统设置', async () => {
    const { proxyEnvFingerprint, PROXY_ENV_SYNTHETIC_MARKER } = await import('../proxy/types.js');
    process.env.HTTP_PROXY = 'http://127.0.0.1:7897';
    process.env.HTTPS_PROXY = 'http://127.0.0.1:7897';
    process.env[PROXY_ENV_SYNTHETIC_MARKER] = proxyEnvFingerprint(
      'http://127.0.0.1:7897', 'http://127.0.0.1:7897', '',
    );

    vi.resetModules();
    const { detectSystemProxy } = await import('../proxy/detect.js');
    /* 这台机器 (CI/开发机) 系统里没配代理 → 结果不该是 env 来源的那份快照 */
    expect(detectSystemProxy().source).not.toBe('env');
  });

  it('用户自己 export 的 (指纹对不上) 照旧最高优先', async () => {
    const { PROXY_ENV_SYNTHETIC_MARKER } = await import('../proxy/types.js');
    process.env.HTTP_PROXY = 'http://127.0.0.1:7897';
    /* 指纹是上一轮的旧值 → 说明现在这份是用户自己改的 */
    process.env[PROXY_ENV_SYNTHETIC_MARKER] = 'http://127.0.0.1:1111||';

    vi.resetModules();
    const { detectSystemProxy } = await import('../proxy/detect.js');
    const cfg = detectSystemProxy();
    expect(cfg.source).toBe('env');
    expect(cfg.http?.port).toBe(7897);
  });
});

describe('② 死代理隔离', () => {
  it('回环代理 ECONNREFUSED → 隔离, 之后按直连处理', async () => {
    process.env.HTTP_PROXY = 'http://127.0.0.1:59998';
    process.env.HTTPS_PROXY = 'http://127.0.0.1:59998';
    const mod = await freshModule();
    expect(mod.applySystemProxySync().detected).toBe(true);

    const outcome = mod.reportProxyUnreachableFromErrorText(
      'Network error: connect ECONNREFUSED 127.0.0.1:59998',
    );
    expect(outcome).toBe('quarantined');
    expect(mod.getProxyQuarantine().map((q) => q.endpoint)).toContain('127.0.0.1:59998');
    /* 隔离后当前生效配置里已经没有它了 = 直连，且 process.env 里指向死端口的变量也被同步清除（防止 axios/LLM 继续打死端口） */
    expect(mod.getSystemProxyResult()?.httpProxy).toBeNull();
    expect(mod.getSystemProxyResult()?.httpsProxy).toBeNull();
    expect(process.env.HTTP_PROXY).toBeUndefined();
    expect(process.env.HTTPS_PROXY).toBeUndefined();
  });

  it('远端代理拒连不隔离 —— 不替用户把流量改成直连', async () => {
    process.env.HTTP_PROXY = 'http://proxy.corp.example:8080';
    process.env.HTTPS_PROXY = 'http://proxy.corp.example:8080';
    const mod = await freshModule();
    mod.applySystemProxySync();

    expect(mod.reportProxyUnreachableFromErrorText(
      'connect ECONNREFUSED proxy.corp.example:8080',
    )).toBe('kept');
    expect(mod.getProxyQuarantine()).toHaveLength(0);
  });

  it('跟当前代理无关的 ECONNREFUSED 一律不动 (用户自己的本地服务)', async () => {
    process.env.HTTP_PROXY = 'http://127.0.0.1:59998';
    const mod = await freshModule();
    mod.applySystemProxySync();

    expect(mod.reportProxyUnreachableFromErrorText(
      'connect ECONNREFUSED 127.0.0.1:3000',
    )).toBe('not-proxy');
    expect(mod.getProxyQuarantine()).toHaveLength(0);
  });

  it('文案里没有 ECONNREFUSED 就什么都不做', async () => {
    const mod = await freshModule();
    expect(mod.reportProxyUnreachableFromErrorText('socket hang up')).toBe('not-proxy');
    expect(mod.reportProxyUnreachableFromErrorText(undefined)).toBe('not-proxy');
  });
});
