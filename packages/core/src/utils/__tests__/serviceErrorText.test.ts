import { describe, expect, it } from 'vitest';
import { sanitizeSessionTitle } from '../serviceErrorText.js';

describe('会话标题是上游报错原文 → 首条消息顶上 (12-03)', () => {
  it('报错标题换成首条消息开头', () => {
    expect(sanitizeSessionTitle('当前网络的请求存在异常，已被临时限制访问，请稍后再试。', '这个仓库 Codex 用 codex:~/.codex-a6 账号 (scope 只读)'))
      .toBe('这个仓库 Codex 用 codex:~/.co…');
  });
  it('正常标题 / 没有首条消息时不动', () => {
    expect(sanitizeSessionTitle('修复接口调用失败', '...')).toBe('修复接口调用失败');
    expect(sanitizeSessionTitle('当前网络的请求存在异常，请稍后再试', undefined)).toBe('当前网络的请求存在异常，请稍后再试');
  });
});
