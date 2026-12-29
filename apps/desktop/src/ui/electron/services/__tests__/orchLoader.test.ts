import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockLoadConfig = vi.fn();

vi.mock('@mevrel/platform/utils/config.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@mevrel/platform/utils/config.js')>();
  return {
    ...actual,
    loadConfig: () => mockLoadConfig(),
  };
});

import { isOrchEnabled } from '../orchLoader.js';

describe('orchLoader.isOrchEnabled', () => {
  const prevEnv = process.env.NEOX_ORCH;

  beforeEach(() => {
    delete process.env.NEOX_ORCH;
    mockLoadConfig.mockReset();
    mockLoadConfig.mockReturnValue({});
  });

  afterEach(() => {
    if (prevEnv === undefined) delete process.env.NEOX_ORCH;
    else process.env.NEOX_ORCH = prevEnv;
  });

  it('defaults to OFF when neither env nor config enables Orch', () => {
    expect(isOrchEnabled()).toBe(false);
  });

  it('enables Orch when config.experimental.orchEnabled is true', () => {
    mockLoadConfig.mockReturnValue({ experimental: { orchEnabled: true } });
    expect(isOrchEnabled()).toBe(true);
  });

  it('allows NEOX_ORCH=1 to enable Orch even when config is off', () => {
    process.env.NEOX_ORCH = '1';
    mockLoadConfig.mockReturnValue({ experimental: { orchEnabled: false } });
    expect(isOrchEnabled()).toBe(true);
  });

  it('allows NEOX_ORCH=0 to force-disable Orch even when config is on', () => {
    process.env.NEOX_ORCH = '0';
    mockLoadConfig.mockReturnValue({ experimental: { orchEnabled: true } });
    expect(isOrchEnabled()).toBe(false);
  });
});
