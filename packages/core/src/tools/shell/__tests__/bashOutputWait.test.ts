import { afterEach, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { bashOutputTool } from '../bashOutputTool.js';
import { getToolServices, setToolServices } from '../../runtimeToolServices.js';

const services = getToolServices();
afterEach(() => setToolServices(services));

function setup() {
  const proc = { pid: 43, command: 'build', status: 'running' };
  const pm = Object.assign(new EventEmitter(), {
    get: vi.fn((): typeof proc | undefined => proc),
    getOutput: () => '',
    snapshotForDisplay: () => undefined,
    consumeServicesPreambleIfChanged: () => undefined,
  });
  setToolServices({ ...services, processManager: pm as unknown as typeof services.processManager });
  return { pm, proc };
}

it('rechecks the handle after the observation timeout and detaches the exit listener', async () => {
  const { pm } = setup();
  const result = await bashOutputTool.function({ pid: 43, block: true, timeout: 5 });
  expect(JSON.parse(String(result))).toMatchObject({ pid: 43, status: 'running', wait_outcome: 'timeout' });
  expect(pm.listenerCount('process:exit')).toBe(0);
});

it('never reports a verified wait from the stale pre-wait process when the handle disappeared', async () => {
  const { pm, proc } = setup();
  pm.get.mockReturnValueOnce(proc).mockReturnValue(undefined);
  const result = await bashOutputTool.function({ pid: 43, block: true, timeout: 5 });
  expect(JSON.parse(String(result))).toMatchObject({ status: 'unknown', wait_outcome: 'timeout' });
});

