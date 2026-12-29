import { describe, it, expect } from 'vitest';
import { execSync } from 'node:child_process';
import { probeCommand, parseProbeOutput, inheritedShellValue, stripCachedProxyVars } from '../fixUserShellPath';
describe('显式代理例外', () => {
  it('启动传入的 NO_PROXY 不被 shell 覆盖，两个大小写保持一致', () => {
    expect(inheritedShellValue('NO_PROXY', 'localhost', 'mevrel.com,localhost')).toBe('mevrel.com,localhost');
    expect(inheritedShellValue('no_proxy', 'localhost', 'mevrel.com,localhost')).toBe('mevrel.com,localhost');
  });
  it('不改变 PATH 和其他代理变量的继承', () => {
    expect(inheritedShellValue('HTTP_PROXY', 'http://localhost:7950', 'mevrel.com')).toBe('http://localhost:7950');
    expect(inheritedShellValue('PATH', '/usr/bin', 'mevrel.com')).toBe('/usr/bin');
  });
  it('shell-env-cache 绝不落盘或恢复瞬态代理端口，只保留 PATH/LANG/NO_PROXY', () => {
    const cleaned = stripCachedProxyVars({
      PATH: '/opt/homebrew/bin:/usr/bin',
      LANG: 'en_US.UTF-8',
      NO_PROXY: 'localhost,127.0.0.1',
      HTTP_PROXY: 'http://127.0.0.1:7950',
      HTTPS_PROXY: 'http://127.0.0.1:7950',
      ALL_PROXY: 'http://127.0.0.1:7950',
      http_proxy: 'http://127.0.0.1:7950',
      https_proxy: 'http://127.0.0.1:7950',
      all_proxy: 'http://127.0.0.1:7950',
    });
    expect(cleaned).toEqual({
      PATH: '/opt/homebrew/bin:/usr/bin',
      LANG: 'en_US.UTF-8',
      NO_PROXY: 'localhost,127.0.0.1',
    });
  });
});

/* 07-21 ~ 10-26: 探测命令把 N 条 printf 用空格拼成了一条, 输出段数不对, 解析恒为 null ——
 * PATH / 代理从未继承, 缓存也写不进。用真 shell 跑一遍, 段数必须对得上。 */
describe.skipIf(process.platform === 'win32')('probeCommand', () => {
  it('真 shell 跑出来的每个变量各占一段', () => {
    const out = execSync(probeCommand('/bin/sh'), {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      env: { ...process.env, LANG: 'xx_TEST.UTF-8' },
    });
    const map = parseProbeOutput(out);
    expect(map).not.toBeNull();
    expect(map!.PATH).toContain('/');
    expect(map!.LANG).toBe('xx_TEST.UTF-8');
  });
});
