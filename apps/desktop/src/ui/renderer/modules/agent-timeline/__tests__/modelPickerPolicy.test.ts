import { describe, expect, it } from 'vitest';
import { filterPureByokModels, resolveModelPickerPolicy } from '../modelPickerPolicy';

describe('modelPickerPolicy — 不同模式 × 不同套餐的模型选择器策略', () => {
  it('编码模式 × 套餐不含编码 (mode.code=false)：云端来源标「本模式未开通」并禁选，BYOK 保持可见可用', () => {
    const p = resolveModelPickerPolicy({
      mode: 'code', isAuthenticated: true, modeEntitled: false, entitlementsSettled: true,
      subscriptionCount: 13, byokCount: 4, currentKind: 'subscription',
      hasModelProfileTab: true, hasProvidersTab: true, isZh: true,
    });
    expect(p.cloudLockedForMode).toBe(true);
    expect(p.subscriptionLockBadge).toBe('本模式未开通');
    expect(p.showByokRow).toBe(true);
    expect(p.showModeGateInSubmenu('subscription')).toBe(true);
    expect(p.showModeGateInSubmenu('platform')).toBe(true);
    expect(p.showModeGateInSubmenu('byok')).toBe(false);
    expect(p.isSubmenuLockedByMode('subscription')).toBe(true);
    expect(p.isSubmenuLockedByMode('byok')).toBe(false);
    expect(p.planLink).toEqual({ label: '升级套餐 →', tab: 'subscription' });
    expect(p.modeScopeNote('subscription', false)).toContain('BYOK');
  });

  it('办公模式 × 套餐未开通办公 (mode.work=false)：云端模型禁选、提示升级、不跳隐藏页', () => {
    const p = resolveModelPickerPolicy({
      mode: 'work', isAuthenticated: true, modeEntitled: false, entitlementsSettled: true,
      subscriptionCount: 10, byokCount: 2, currentKind: 'subscription',
      hasModelProfileTab: false, hasProvidersTab: false, isZh: true,
    });
    expect(p.cloudLockedForMode).toBe(true);
    expect(p.showModeGateInSubmenu('subscription')).toBe(true);
    expect(p.isSubmenuLockedByMode('subscription')).toBe(true);
    expect(p.planLink.tab).toBe('subscription');
    expect(p.footerSettings?.tab).toBe('subscription');
    expect(p.modeScopeNote('subscription', true)).toBeNull();
  });

  it('办公模式 × 任何套餐：modelprofile 已隐藏，底部与套餐链接统一跳 subscription', () => {
    const p = resolveModelPickerPolicy({
      mode: 'work', isAuthenticated: true, modeEntitled: true, entitlementsSettled: true,
      subscriptionCount: 8, byokCount: 2, currentKind: 'subscription',
      hasModelProfileTab: false, hasProvidersTab: true, isZh: true,
    });
    expect(p.showByokRow).toBe(true);
    expect(p.footerSettings).toEqual({ label: '查看套餐 →', tab: 'subscription' });
    expect(p.planLink).toEqual({ label: '查看套餐 →', tab: 'subscription' });
  });

  it('按量模型空态：加载完为空时不误报「正在获取」', () => {
    const p = resolveModelPickerPolicy({
      mode: 'work', isAuthenticated: true, modeEntitled: true, entitlementsSettled: true,
      subscriptionCount: 13, byokCount: 0, currentKind: 'subscription',
      hasModelProfileTab: false, hasProvidersTab: false, isZh: true,
    });
    expect(p.platformEmptyText(true)).toContain('正在获取');
    expect(p.platformEmptyText(false)).toContain('暂无');
  });

  it('filterPureByokModels 绝不把 neox-cloud-payg 混进 BYOK 列表', () => {
    const list = filterPureByokModels([
      { providerId: 'neox-cloud', isAutoRouted: false },
      { providerId: 'neox-cloud-payg', isAutoRouted: false },
      { providerId: 'deepseek', isAutoRouted: false },
      { providerId: 'openai', isAutoRouted: true },
    ]);
    expect(list).toEqual([{ providerId: 'deepseek', isAutoRouted: false }]);
  });
});
