import { describe, expect, it } from 'vitest';
import { capabilityCopy, capabilityFeatureName, capabilityStatus } from '../CapabilityGate';

describe('权限组件 (V-4)', () => {
  const caps = {
    'image.generate': { enabled: true, used: 3, limit: 100 },
    'legal.transcribe': { enabled: true, used: 600, limit: 600 },
    'mode.pilot': { enabled: false },
    'chat.web_search': { enabled: true, used: 9, limit: null },
  };
  it('没有账号体系 = 本机能力, 一律放行', () => {
    expect(capabilityStatus(false, null, 'image.generate')).toBe('on');
  });
  it('还没拿到快照 / 表里没有 = unknown, 不拦', () => {
    expect(capabilityStatus(true, null, 'image.generate')).toBe('unknown');
    expect(capabilityStatus(true, caps, 'image.other')).toBe('unknown');
  });
  it('没开通 / 用完 / 不限', () => {
    expect(capabilityStatus(true, caps, 'mode.pilot')).toBe('locked');
    expect(capabilityStatus(true, caps, 'legal.transcribe')).toBe('exhausted');
    expect(capabilityStatus(true, caps, 'image.generate')).toBe('on');
    expect(capabilityStatus(true, caps, 'chat.web_search')).toBe('on');
  });
  it('提示是一句人话 + 一个动作, 不带内部词', () => {
    const c = capabilityCopy('locked', capabilityFeatureName('legal.transcribe', true), true)!;
    expect(c).toEqual({ text: '当前套餐没有开通录音转写', action: '开通' });
    expect(capabilityCopy('exhausted', '录音转写', true)!.action).toBe('加购额度');
    expect(capabilityCopy('on', 'x', true)).toBeNull();
    expect(JSON.stringify(capabilityCopy('locked', capabilityFeatureName('mode.pilot', false), false))).not.toMatch(/capability|402|locked/);
  });
});
