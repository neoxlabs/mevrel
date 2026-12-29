import { describe, expect, it } from 'vitest';
import { getPresetsInRecommendedOrder } from '@mevrel/kernel/models/providerPresets.js';
import { presetForUrl } from '../ProviderPresetGallery';

describe('粘接口地址 → 选中哪张预设卡', () => {
  const presets = getPresetsInRecommendedOrder();
  const id = (u: string) => presetForUrl(presets, u)?.id;

  it('同 host 的按量 / 套餐按路径分开', () => {
    expect(id('https://open.bigmodel.cn/api/paas/v4')).toBe('glm');
    expect(id('https://open.bigmodel.cn/api/coding/paas/v4')).toBe('glm-coding-plan');
    expect(id('https://ark.cn-beijing.volces.com/api/v3')).toBe('doubao');
    expect(id('https://ark.cn-beijing.volces.com/api/coding/v3')).toBe('ark-coding-plan');
  });

  it('套餐独立 host', () => {
    expect(id('https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1')).toBe('bailian-token-plan');
    expect(id('https://coding.dashscope.aliyuncs.com/v1')).toBe('bailian-coding-plan');
    expect(id('https://api.kimi.com/coding/v1')).toBe('kimi-code');
    expect(id('https://token-plan-cn.xiaomimimo.com/v1')).toBe('mimo-token-plan');
    expect(id('https://api.lkeap.cloud.tencent.com/coding/v3')).toBe('tencent-coding-plan');
    expect(id('https://api.lkeap.cloud.tencent.com/plan/v3')).toBe('tencent-token-plan');
    expect(id('https://qianfan.baidubce.com/v2/coding')).toBe('qianfan-coding-plan');
    expect(id('https://ark.cn-beijing.volces.com/api/plan/v3')).toBe('ark-agent-plan');
    expect(id('https://api.z.ai/api/coding/paas/v4')).toBe('zai-coding-plan');
  });

  it('认不出的中转 → 不选', () => {
    expect(id('https://a6api.com/v1')).toBeUndefined();
  });
});
