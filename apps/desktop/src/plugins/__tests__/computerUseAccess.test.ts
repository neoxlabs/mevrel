import { describe, it, expect, vi } from 'vitest';

vi.mock('node:child_process', () => ({
  spawn: vi.fn(() => {
    throw new Error('ensureComputerUseAccessOnBoot must NEVER spawn os-bridge or pop System Settings on startup');
  }),
}));

import { ensureComputerUseAccessOnBoot } from '../computerUseAccess.js';

describe('computerUseAccess boot policy', () => {
  it('stays completely silent on startup without spawning os-bridge or popping System Settings', async () => {
    await expect(ensureComputerUseAccessOnBoot(true)).resolves.toBeUndefined();
    await expect(ensureComputerUseAccessOnBoot(false)).resolves.toBeUndefined();
  });
});
