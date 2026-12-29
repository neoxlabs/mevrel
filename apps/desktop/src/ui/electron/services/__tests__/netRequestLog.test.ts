/** C-24 请求日志: 去 query、开发噪音不记 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('@mevrel/kernel/platform/neoxHome.js', () => ({ neoxHome: (...p: string[]) => `/tmp/neox-netlog-test/${p.join('/')}` }));
const { cleanUrl, isNoise } = await import('../netRequestLog.js');

describe('netRequestLog', () => {
  it('去掉 query / fragment (里面可能有 token)', () => {
    expect(cleanUrl('https://api.kimi.com/coding/v1/usages?token=abc#x')).toEqual({ host: 'api.kimi.com', path: '/coding/v1/usages' });
    expect(cleanUrl('file:///etc/passwd')).toBeNull();
    expect(cleanUrl('not a url')).toBeNull();
  });
  it('vite / devtools 噪音不记, 正常请求记', () => {
    expect(isNoise('127.0.0.1:5180', '/src/main.tsx', '127.0.0.1:5180')).toBe(true);
    expect(isNoise('localhost:3000', '/@vite/client', null)).toBe(true);
    expect(isNoise('platform.deepseek.com', '/api/v0/users/get_user_summary', '127.0.0.1:5180')).toBe(false);
  });
});
