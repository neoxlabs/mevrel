import { describe, it, expect } from 'vitest';
import * as net from 'node:net';
import { sleepUntilNetworkChange, loopbackRefusedPort, __emitNetworkChangeForTests } from '../networkChange.js';
import { isWatchIgnoredDirSegment } from '../watchIgnoreSpec.js';

describe('networkChange', () => {
  it('retry sleep wakes as soon as the network changes', async () => {
    const t0 = Date.now();
    const p = sleepUntilNetworkChange(30_000);
    setTimeout(() => __emitNetworkChangeForTests(true), 50);
    await p;
    expect(Date.now() - t0).toBeLessThan(2_000);
  });

  it('going offline does not wake the sleep', async () => {
    const t0 = Date.now();
    const p = sleepUntilNetworkChange(400);
    setTimeout(() => __emitNetworkChangeForTests(false), 50);
    await p;
    expect(Date.now() - t0).toBeGreaterThanOrEqual(350);
  });

  it('parses loopback ECONNREFUSED only', () => {
    expect(loopbackRefusedPort('Network error: connect ECONNREFUSED 127.0.0.1:7950')).toEqual({ host: '127.0.0.1', port: 7950 });
    expect(loopbackRefusedPort('connect ECONNREFUSED 10.0.0.2:443')).toBeNull();
    expect(loopbackRefusedPort('socket hang up')).toBeNull();
  });

  it('wakes when a refused local proxy port starts listening', async () => {
    const port = 40000 + Math.floor(Math.random() * 20000);
    const t0 = Date.now();
    const p = sleepUntilNetworkChange(20_000, undefined, `connect ECONNREFUSED 127.0.0.1:${port}`);
    const srv = net.createServer((s) => s.destroy());
    await new Promise<void>((r) => srv.listen(port, '127.0.0.1', () => r()));
    await p;
    srv.close();
    expect(Date.now() - t0).toBeLessThan(6_000);
  });
});

describe('watchIgnoreSpec venv names', () => {
  it('ignores suffixed venvs and site-packages, keeps lookalikes', () => {
    for (const s of ['.venv-psd311', 'venv_py311', '.venv311', 'site-packages', 'dist-packages']) {
      expect(isWatchIgnoredDirSegment(s)).toBe(true);
    }
    for (const s of ['venvironment', 'src', 'venues']) {
      expect(isWatchIgnoredDirSegment(s)).toBe(false);
    }
  });
});
