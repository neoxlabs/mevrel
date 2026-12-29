import { describe, expect, it } from 'vitest';
import { resolveShellKillAfterMs } from '../executeShellTool.js';

describe('resolveShellKillAfterMs', () => {
  it('不到 1000 的值当秒', () => {
    expect(resolveShellKillAfterMs(60)).toBe(60_000);
    expect(resolveShellKillAfterMs(1)).toBe(1_000);
  });
  it('毫秒值照用', () => {
    expect(resolveShellKillAfterMs(120_000)).toBe(120_000);
    expect(resolveShellKillAfterMs(1000)).toBe(1000);
  });
  it('没给 / 非法 → 不设杀点', () => {
    expect(resolveShellKillAfterMs(undefined)).toBeUndefined();
    expect(resolveShellKillAfterMs(0)).toBeUndefined();
    expect(resolveShellKillAfterMs(-5)).toBeUndefined();
  });
});
