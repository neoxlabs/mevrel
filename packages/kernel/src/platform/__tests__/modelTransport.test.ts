import { describe, it, expect, afterEach } from 'vitest';
import https from 'node:https';
import { HttpsProxyAgent } from 'https-proxy-agent';
import { isNoProxyHost, envProxyForHttps, applyModelTransport } from '../modelTransport.js';

const KEYS = ['HTTPS_PROXY', 'https_proxy', 'ALL_PROXY', 'all_proxy', 'NO_PROXY', 'no_proxy', 'NEOX_MODEL_KEEPALIVE'] as const;
const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
function setEnv(v: Partial<Record<(typeof KEYS)[number], string>>) {
  for (const k of KEYS) delete process.env[k];
  Object.assign(process.env, v);
}
afterEach(() => {
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

describe('isNoProxyHost', () => {
  it('后缀 / 通配 / 端口', () => {
    expect(isNoProxyHost('api.example.com', 443, 'example.com')).toBe(true);
    expect(isNoProxyHost('api.example.com', 443, '.example.com')).toBe(true);
    expect(isNoProxyHost('badexample.com', 443, 'example.com')).toBe(false);
    expect(isNoProxyHost('x.com', 443, '*')).toBe(true);
    expect(isNoProxyHost('localhost', 443, 'localhost:8080')).toBe(false);
    expect(isNoProxyHost('localhost', 8080, 'localhost:8080')).toBe(true);
    expect(isNoProxyHost('a.com', 443, '')).toBe(false);
  });
});

describe('envProxyForHttps', () => {
  it('http 代理 → 返回代理; socks → unsupported; NO_PROXY 命中 → 直连', () => {
    const u = new URL('https://accounthub.mevrel.com/v1');
    expect(envProxyForHttps(u, { HTTPS_PROXY: 'http://127.0.0.1:7890' })).toBe('http://127.0.0.1:7890');
    expect(envProxyForHttps(u, { ALL_PROXY: 'socks5://127.0.0.1:7891' })).toBe('unsupported');
    expect(envProxyForHttps(u, { HTTPS_PROXY: 'http://127.0.0.1:7890', NO_PROXY: 'mevrel.com' })).toBeNull();
    expect(envProxyForHttps(u, {})).toBeNull();
  });
});

describe('applyModelTransport', () => {
  it('有 http 代理: 换成 CONNECT 隧道保活池, 关掉 axios 自己的代理; 同一代理复用同一个池', () => {
    setEnv({ HTTPS_PROXY: 'http://127.0.0.1:7890' });
    const a = applyModelTransport({ baseURL: 'https://accounthub.mevrel.com/v1', url: '/responses' } as Record<string, unknown>);
    expect(a.httpsAgent).toBeInstanceOf(HttpsProxyAgent);
    expect(a.proxy).toBe(false);
    const b = applyModelTransport({ baseURL: 'https://api.deepseek.com', url: '/chat/completions' } as Record<string, unknown>);
    expect(b.httpsAgent).toBe(a.httpsAgent);
  });
  it('直连: 保活直连池, 不动 proxy', () => {
    setEnv({});
    const c = applyModelTransport({ baseURL: 'https://api.deepseek.com' } as Record<string, unknown>);
    expect(c.httpsAgent).toBeInstanceOf(https.Agent);
    expect(c.httpsAgent).not.toBeInstanceOf(HttpsProxyAgent);
    expect(c.proxy).toBeUndefined();
  });
  it('不碰: http 目标 / socks 代理 / 调用方自带 agent / 开关关闭', () => {
    setEnv({ HTTPS_PROXY: 'http://127.0.0.1:7890' });
    expect(applyModelTransport({ baseURL: 'http://127.0.0.1:11434' } as Record<string, unknown>).httpsAgent).toBeUndefined();
    const own = {};
    expect(applyModelTransport({ baseURL: 'https://x.com', httpsAgent: own } as Record<string, unknown>).httpsAgent).toBe(own);
    setEnv({ ALL_PROXY: 'socks5://127.0.0.1:7891' });
    expect(applyModelTransport({ baseURL: 'https://x.com' } as Record<string, unknown>).httpsAgent).toBeUndefined();
    setEnv({ NEOX_MODEL_KEEPALIVE: '0' });
    expect(applyModelTransport({ baseURL: 'https://x.com' } as Record<string, unknown>).httpsAgent).toBeUndefined();
  });
});
