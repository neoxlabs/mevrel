import { describe, it, expect } from 'vitest';
import { isExitPolicy, onAgentExit } from '../consoleExitPolicy';

describe('M-09 控制台退出策略', () => {
  it('停在这里 (默认) 永远不自动重开', () => {
    expect(onAgentExit('pause', 'new', [60_000])).toBe('stay');
  });
  it('一直保活: 退出就重开; 登录那一下不重开', () => {
    expect(onAgentExit('keep', 'continue', [60_000])).toBe('restart');
    expect(onAgentExit('keep', 'login', [60_000])).toBe('stay');
    /* 退出登录也是一次性的, 保活不能把退出命令一遍遍再跑 */
    expect(onAgentExit('keep', 'logout', [60_000])).toBe('stay');
  });
  it('连续 3 次起来不到 10 秒就退 = 崩溃循环, 停下; 中间有一次跑得久就不算', () => {
    expect(onAgentExit('keep', 'continue', [2000, 3000])).toBe('restart');
    expect(onAgentExit('keep', 'continue', [2000, 3000, 1000])).toBe('loop');
    expect(onAgentExit('keep', 'continue', [2000, 60_000, 1000])).toBe('restart');
  });
  it('存的值校验', () => {
    expect(isExitPolicy('keep')).toBe(true);
    expect(isExitPolicy('always')).toBe(false);
  });
});
