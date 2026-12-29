import { describe, expect, it } from 'vitest';
import { filterModelsForMode, isSubscriptionModelId } from '../modeModels';

describe('模式限定模型', () => {
  const models = [
    { id: 'neox-cloud:deepseek-v4.1-flash' },
    { id: 'neox-cloud:gpt-5.6-sol' },
    { id: 'neox-cloud-payg:claude-opus-5-5' },
    { id: 'neox-cloud:qwen4' },
    { id: 'my-openai:gpt-5.6-sol' },
  ];
  it('有名单的模式: 云端模型只留名单里的, 自己的 BYOK 不动', () => {
    expect(filterModelsForMode(models, ['deepseek-v4.1-flash', 'qwen4']).map((m) => m.id)).toEqual([
      'neox-cloud:deepseek-v4.1-flash', 'neox-cloud:qwen4', 'my-openai:gpt-5.6-sol',
    ]);
  });
  it('没下发名单 = 不限', () => {
    expect(filterModelsForMode(models, undefined)).toHaveLength(5);
    expect(filterModelsForMode(models, [])).toHaveLength(5);
  });
  it('云端模型识别', () => {
    expect(isSubscriptionModelId('neox-cloud-payg:x')).toBe(true);
    expect(isSubscriptionModelId('openai:x')).toBe(false);
  });
});
