import { describe, expect, it } from 'vitest';
import { decideCrashConsent } from '../consent.js';

const fresh = { cfg: {}, installIdExists: false, officialServices: true };

describe('首启崩溃报告询问 (P0-16)', () => {
  it('新装: 先记成不发, 标记待问', () => {
    expect(decideCrashConsent(fresh)).toEqual({ action: 'ask', patch: { crashReports: false, crashReportsDecided: false } });
  });

  it('问了没回答就关掉 → 下次还问, 不改设置', () => {
    expect(decideCrashConsent({ ...fresh, cfg: { crashReports: false, crashReportsDecided: false } })).toEqual({ action: 'ask' });
  });

  it('老用户保留原设置, 只记已决定', () => {
    for (const input of [
      { ...fresh, installIdExists: true },
      { ...fresh, cfg: { hasSeenOnboarding: true } },
      { ...fresh, cfg: { crashReports: false } },
      { ...fresh, cfg: { crashReports: true } },
    ]) {
      expect(decideCrashConsent(input)).toEqual({ action: 'keep', patch: { crashReportsDecided: true } });
    }
  });

  it('答过就不再问', () => {
    expect(decideCrashConsent({ ...fresh, cfg: { crashReportsDecided: true } })).toEqual({ action: 'none' });
  });

  it('开源版不问', () => {
    expect(decideCrashConsent({ ...fresh, officialServices: false })).toEqual({ action: 'none' });
  });
});
