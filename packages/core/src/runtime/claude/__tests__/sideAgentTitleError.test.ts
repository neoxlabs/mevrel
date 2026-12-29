import { describe, it, expect } from 'vitest';
import { looksLikeServiceError, looksLikeTitle } from '../sideAgentAdapterImpl.js';

describe('标题像服务报错就丢', () => {
  it('中转站 / 上游的报错句子', () => {
    for (const t of ['当前网络的请求存在异常，请稍后再试', '您的额度已用尽', '系统繁忙，请稍后重试', 'Rate limit exceeded, please try again later', 'Your quota has been exceeded']) {
      expect(looksLikeServiceError(t), t).toBe(true);
      expect(looksLikeTitle(t), t).toBe(false);
    }
  });
  it('跟报错有关的正常编码任务标题不误杀', () => {
    for (const t of ['修复接口调用失败', 'Fix error handling in parser', '处理请求超时重试', '限流中间件', '加 rename 和 clearDone']) {
      expect(looksLikeServiceError(t), t).toBe(false);
      expect(looksLikeTitle(t), t).toBe(true);
    }
  });
});
