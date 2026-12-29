import { describe, expect, it } from 'vitest';
import { curlRoute, maskProxy, parseTraceText, summarizeRuns } from '../netProbe.js';

const ok = (ttfb: number, conn = 50, tls = 120) => ({ ok: true, code: 401, conn, tls, ttfb });
const bad = (err = 'Connection timed out') => ({ ok: false, code: null, conn: null, tls: null, ttfb: null, err });

describe('summarizeRuns (F-01 中位数 + 抖动)', () => {
  it('三次取中位数, 抖动 = 最慢 − 最快', () => {
    const h = summarizeRuns('api.openai.com', [ok(900, 60, 200), ok(300, 40, 100), ok(420, 50, 150)]);
    expect(h).toMatchObject({ ok: true, ms: 420, connectMs: 50, tlsMs: 150, status: 401, jitterMs: 600, runs: 3, okRuns: 3 });
  });
  it('部分失败: 只用通的那几次, 仍算通', () => {
    const h = summarizeRuns('chatgpt.com', [bad(), ok(500), ok(700)]);
    expect(h).toMatchObject({ ok: true, ms: 500, jitterMs: 200, runs: 3, okRuns: 2 });
  });
  it('全不通: 带最后一条错误', () => {
    const h = summarizeRuns('claude.ai', [bad('a'), bad('Could not resolve proxy')]);
    expect(h).toMatchObject({ ok: false, ms: null, error: 'Could not resolve proxy', okRuns: 0 });
  });
  it('只测一次: 没有抖动', () => {
    expect(summarizeRuns('x', [ok(321)]).jitterMs).toBeNull();
  });
});

describe('curlRoute (F-08 socks5 远端解析)', () => {
  it('socks5:// 改成 socks5h://', () => {
    expect(curlRoute('socks5://127.0.0.1:1080')).toEqual(['-x', 'socks5h://127.0.0.1:1080']);
    expect(curlRoute('SOCKS5://u:p@h:1')).toEqual(['-x', 'socks5h://u:p@h:1']);
  });
  it('http / socks5h 原样, 没代理就强制直连', () => {
    expect(curlRoute('http://127.0.0.1:7890')).toEqual(['-x', 'http://127.0.0.1:7890']);
    expect(curlRoute('socks5h://h:1')).toEqual(['-x', 'socks5h://h:1']);
    expect(curlRoute(null)).toEqual(['--noproxy', '*']);
  });
});

describe('helpers', () => {
  it('maskProxy 遮账号密码', () => {
    expect(maskProxy('http://user:secret@h:8080')).toBe('http://•••@h:8080');
  });
  it('parseTraceText', () => {
    expect(parseTraceText('fl=1\nip=1.2.3.4\nloc=JP\ncolo=NRT\n')).toEqual({ ip: '1.2.3.4', country: 'JP', colo: 'NRT' });
  });
});
