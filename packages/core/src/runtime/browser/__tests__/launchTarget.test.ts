import { describe, it, expect } from 'vitest';
import { isLocalOnlyUrl, noteLaunchTarget, takeLaunchTarget } from '../launchTarget.js';

describe('launchTarget (11-12 巡检: 打开本地小游戏也弹「带上登录状态?」)', () => {
  it('本机地址算本地', () => {
    for (const u of ['file:///a/snake.html', 'about:blank', 'http://localhost:8000/', 'http://127.0.0.1:5173', 'localhost:3000', 'http://[::1]:80/'])
      expect(isLocalOnlyUrl(u)).toBe(true);
  });
  it('真网站不算', () => {
    for (const u of ['https://github.com', 'https://localhost.evil.com', 'http://127.0.0.1.nip.io', 'https://example.com/?u=localhost', '', null])
      expect(isLocalOnlyUrl(u)).toBe(false);
  });
  it('只取一次, 过期作废', () => {
    noteLaunchTarget('file:///x.html', 1000);
    expect(takeLaunchTarget(2000)).toBe('file:///x.html');
    expect(takeLaunchTarget(2000)).toBeNull();
    noteLaunchTarget('file:///x.html', 1000);
    expect(takeLaunchTarget(1000 + 60_000)).toBeNull();
  });
});

import { localOriginKey } from '../launchTarget.js';
describe('localOriginKey', () => {
  it('localhost 与 127.0.0.1 同端口是同一个服务', () => {
    expect(localOriginKey('http://localhost:8000/')).toBe(localOriginKey('http://127.0.0.1:8000/games/'));
    expect(localOriginKey('localhost:5173')).toBe('http://local:5173');
  });
  it('端口不同 / 非本机 / file 不算', () => {
    expect(localOriginKey('http://localhost:8000')).not.toBe(localOriginKey('http://localhost:8001'));
    expect(localOriginKey('https://github.com')).toBeNull();
    expect(localOriginKey('file:///a.html')).toBeNull();
  });
});
