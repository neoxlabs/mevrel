/** M-02 桌面客户端: 只认写死的包名, /Applications 先于 ~/Applications, 不认识的家 → null */
import { describe, it, expect } from 'vitest';
import { findAgentApp } from '../agentApps.js';

describe('findAgentApp', () => {
  it('第一个找到的包名; 系统目录优先', () => {
    const have = new Set(['/Applications/WorkBuddy.app', '/Users/u/Applications/WorkBuddy.app', '/Users/u/Applications/Antigravity IDE.app']);
    const exists = (p: string) => have.has(p);
    expect(findAgentApp('workbuddy', '/Users/u', exists, 'darwin')).toBe('/Applications/WorkBuddy.app');
    expect(findAgentApp('antigravity', '/Users/u', exists, 'darwin')).toBe('/Users/u/Applications/Antigravity IDE.app');
  });
  it('没装 / 不认识的家 → null', () => {
    expect(findAgentApp('zcode', '/Users/u', () => false, 'darwin')).toBeNull();
    expect(findAgentApp('opencode', '/Users/u', () => true, 'darwin')).toBeNull();
  });
});
