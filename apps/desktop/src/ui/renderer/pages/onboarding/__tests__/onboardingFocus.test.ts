import { describe, expect, it } from 'vitest';
import { onboardingFocus } from '../OnboardingV3';

describe('登录后首次引导按版本区分 (V-6)', () => {
  it('产品线 → 聚焦的模式; 通用 / One / 没有 / 下线的产品线 → 不聚焦 (列全部开通的模式)', () => {
    expect(onboardingFocus('neox-code')).toBe('code');
    expect(onboardingFocus('neox-office')).toBe('work');
    expect(onboardingFocus(' NEOX-CODE ')).toBe('code');
    expect(onboardingFocus('neox')).toBeNull();
    expect(onboardingFocus('neox-one')).toBeNull();
    expect(onboardingFocus('neox-legal')).toBeNull();
    expect(onboardingFocus(undefined)).toBeNull();
  });
});
