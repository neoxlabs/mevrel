import { describe, expect, it } from 'vitest';
import { detectEndpoint, protocolForFormat, planKeyMismatch, formatOfProtocol, siblingEndpoint } from '../endpointDetect';

describe('detectEndpoint', () => {
  const d = (u: string) => detectEndpoint(u);

  it('官方按量地址 → chat + 各家线协议', () => {
    expect(d('https://api.deepseek.com')).toMatchObject({ format: 'chat', chatProtocol: 'deepseek' });
    expect(d('https://open.bigmodel.cn/api/paas/v4')).toMatchObject({ format: 'chat', chatProtocol: 'glm' });
    expect(d('https://api.moonshot.cn/v1')).toMatchObject({ format: 'chat', chatProtocol: 'kimi' });
    expect(d('https://dashscope.aliyuncs.com/compatible-mode/v1')).toMatchObject({ format: 'chat', chatProtocol: 'qwen', label: '百炼按量付费' });
    expect(d('https://ark.cn-beijing.volces.com/api/v3')).toMatchObject({ format: 'chat', chatProtocol: 'doubao' });
    expect(d('https://api.minimaxi.com/v1')).toMatchObject({ format: 'chat', chatProtocol: 'minimax' });
  });

  it('套餐地址: 认出名字, OpenAI / Anthropic 两种口都分得开', () => {
    expect(d('https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1')).toMatchObject({ format: 'chat', chatProtocol: 'qwen', label: '百炼 Token Plan', keyPrefix: 'sk-sp-' });
    expect(d('https://token-plan.cn-beijing.maas.aliyuncs.com/apps/anthropic')).toMatchObject({ format: 'anthropic', label: '百炼 Token Plan' });
    expect(d('https://coding.dashscope.aliyuncs.com/v1')).toMatchObject({ format: 'chat', label: '百炼 Coding Plan' });
    expect(d('https://coding.dashscope.aliyuncs.com/apps/anthropic')).toMatchObject({ format: 'anthropic' });
    expect(d('https://open.bigmodel.cn/api/coding/paas/v4')).toMatchObject({ format: 'chat', chatProtocol: 'glm', label: '智谱 Coding Plan' });
    expect(d('https://open.bigmodel.cn/api/anthropic')).toMatchObject({ format: 'anthropic' });
    expect(d('https://ark.cn-beijing.volces.com/api/coding/v3')).toMatchObject({ format: 'chat', chatProtocol: 'doubao', label: '方舟 Coding Plan' });
    expect(d('https://ark.cn-beijing.volces.com/api/coding')).toMatchObject({ format: 'anthropic', label: '方舟 Coding Plan' });
    expect(d('https://api.kimi.com/coding/v1')).toMatchObject({ format: 'chat', chatProtocol: 'kimi', label: 'Kimi Code' });
    expect(d('https://api.kimi.com/coding/')).toMatchObject({ format: 'anthropic' });
    expect(d('https://token-plan-cn.xiaomimimo.com/v1')).toMatchObject({ format: 'chat', label: 'MiMo Token Plan', keyPrefix: 'tp-' });
    expect(d('https://token-plan-cn.xiaomimimo.com/anthropic')).toMatchObject({ format: 'anthropic' });
    expect(d('https://api.deepseek.com/anthropic')).toMatchObject({ format: 'anthropic' });
  });

  it('粘完整请求地址: 去尾巴 + 尾巴决定格式', () => {
    expect(d('https://a6api.com/v1/chat/completions')).toMatchObject({ format: 'chat', baseUrl: 'https://a6api.com/v1' });
    expect(d('https://x.example.com/v1/responses')).toMatchObject({ format: 'responses', baseUrl: 'https://x.example.com/v1' });
    expect(d('https://x.example.com/v1/messages')).toMatchObject({ format: 'anthropic', baseUrl: 'https://x.example.com' });
  });

  it('认不出的中转: 有 /v1 当 chat, 别的不动', () => {
    expect(d('https://a6api.com/v1')).toMatchObject({ format: 'chat', chatProtocol: 'openai' });
    expect(d('https://relay-b.cfd').format).toBeUndefined();
    expect(d('不是地址').format).toBeUndefined();
  });

  it('protocolForFormat / formatOfProtocol', () => {
    expect(protocolForFormat('chat', 'https://api.deepseek.com')).toBe('deepseek');
    expect(protocolForFormat('chat', 'https://a6api.com/v1')).toBe('openai');
    expect(protocolForFormat('anthropic', 'https://api.deepseek.com/anthropic')).toBe('anthropic');
    expect(formatOfProtocol('qwen')).toBe('chat');
    expect(formatOfProtocol('kimi-claude')).toBe('anthropic');
    expect(formatOfProtocol('openai-images')).toBe('more');
  });

  it('新增套餐: 腾讯云 / 千帆 / MiniMax / 方舟 Agent', () => {
    expect(d('https://api.lkeap.cloud.tencent.com/coding/v3')).toMatchObject({ format: 'chat', label: '腾讯云 Coding Plan', keyPrefix: 'sk-sp-' });
    expect(d('https://api.lkeap.cloud.tencent.com/coding/anthropic')).toMatchObject({ format: 'anthropic', label: '腾讯云 Coding Plan' });
    expect(d('https://api.lkeap.cloud.tencent.com/plan/v3')).toMatchObject({ format: 'chat', label: '腾讯云 Token Plan' });
    expect(d('https://qianfan.baidubce.com/v2/coding')).toMatchObject({ format: 'chat', label: '千帆 Coding Plan' });
    expect(d('https://qianfan.baidubce.com/anthropic/coding')).toMatchObject({ format: 'anthropic', label: '千帆 Coding Plan' });
    expect(d('https://qianfan.baidubce.com/v2')).toMatchObject({ format: 'chat', label: '千帆按量付费' });
    expect(d('https://api.minimax.cn/anthropic')).toMatchObject({ format: 'anthropic', label: 'MiniMax Token Plan', keyPrefix: 'sk-cp-' });
    expect(d('https://ark.cn-beijing.volces.com/api/plan')).toMatchObject({ format: 'anthropic', label: '方舟 Agent Plan' });
  });

  it('共用的 Anthropic 口不乱报名字', () => {
    expect(d('https://open.bigmodel.cn/api/anthropic').label).toBeUndefined();
  });

  it('切格式换到同一套的另一个口', () => {
    expect(siblingEndpoint('https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1', 'anthropic'))
      .toBe('https://token-plan.cn-beijing.maas.aliyuncs.com/apps/anthropic');
    expect(siblingEndpoint('https://coding.dashscope.aliyuncs.com/apps/anthropic', 'chat')).toBe('https://coding.dashscope.aliyuncs.com/v1');
    expect(siblingEndpoint('https://api.deepseek.com', 'anthropic')).toBe('https://api.deepseek.com/anthropic');
    expect(siblingEndpoint('https://api.lkeap.cloud.tencent.com/plan/v3', 'anthropic')).toBe('https://api.lkeap.cloud.tencent.com/plan/anthropic');
    /* 智谱按量和 Coding Plan 共用 /api/anthropic: 没有 presetId 时不猜, 有就按卡走 */
    expect(siblingEndpoint('https://open.bigmodel.cn/api/anthropic', 'chat')).toBeUndefined();
    expect(siblingEndpoint('https://open.bigmodel.cn/api/anthropic', 'chat', 'glm-coding-plan')).toBe('https://open.bigmodel.cn/api/coding/paas/v4');
    expect(siblingEndpoint('https://open.bigmodel.cn/api/coding/paas/v4', 'anthropic')).toBe('https://open.bigmodel.cn/api/anthropic');
    /* 认不出的中转 / 已经在目标口上 → 不动 */
    expect(siblingEndpoint('https://a6api.com/v1', 'anthropic')).toBeUndefined();
    expect(siblingEndpoint('https://api.deepseek.com/anthropic', 'anthropic')).toBeUndefined();
    expect(siblingEndpoint('https://api.deepseek.com', 'responses')).toBeUndefined();
  });

  it('套餐 Key 和地址配错要提醒', () => {
    expect(planKeyMismatch('https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1', 'sk-abc123', true)).toMatch(/sk-sp-/);
    expect(planKeyMismatch('https://dashscope.aliyuncs.com/compatible-mode/v1', 'sk-sp-abc', true)).toMatch(/套餐/);
    expect(planKeyMismatch('https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1', 'sk-sp-abc', true)).toBeNull();
  });
});
