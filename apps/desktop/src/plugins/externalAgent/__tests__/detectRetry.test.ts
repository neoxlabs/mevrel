/**
 * 11-28: 探测 `--version` 超时不等于没装 —— 启动时十来家一起探, ZCode 的大 cjs 8 秒没回就被判成「去下载」。
 *   超时的当场再探一次 (更长); 真没装 / 真报错的不重试。用假子进程跑, 不起真 CLI。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import { detectExternalAgent, __resetDetectCache } from '../runner.js';
import type { PluginExternalAgentDefinition } from '@mevrel/platform/shared/plugin-external-agent.js';

const agent = {
  id: 'fake_cli',
  displayName: { en: 'Fake' },
  description: { en: 'fake' },
  command: 'node',
  detect: { args: ['--version'], installHint: { en: 'install it' } },
  argsTemplate: ['{{prompt}}'],
} as unknown as PluginExternalAgentDefinition;

type Plan = 'hang' | 'ok' | 'fail';
function fakeSpawn(plans: Plan[]) {
  const calls: Plan[] = [];
  const impl = vi.fn(() => {
    const plan = plans[calls.length] ?? 'fail';
    calls.push(plan);
    const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: (s?: string) => void };
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => { setTimeout(() => child.emit('close', null), 0); };
    if (plan === 'ok') setTimeout(() => { child.stdout.emit('data', Buffer.from('0.17.1\n')); child.emit('close', 0); }, 10);
    if (plan === 'fail') setTimeout(() => { child.stderr.emit('data', Buffer.from('boom\n')); child.emit('close', 1); }, 10);
    return child;
  });
  return { impl, calls };
}

describe('探测超时再给一次', () => {
  beforeEach(() => { __resetDetectCache(); vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('第一次超时、第二次回了版本 → 算装好', async () => {
    const { impl, calls } = fakeSpawn(['hang', 'ok']);
    const p = detectExternalAgent(agent, impl as never);
    await vi.advanceTimersByTimeAsync(8_100);
    await vi.advanceTimersByTimeAsync(100);
    await expect(p).resolves.toMatchObject({ ok: true, version: '0.17.1' });
    expect(calls).toEqual(['hang', 'ok']);
  });

  it('正常报错退出的不重试', async () => {
    const { impl, calls } = fakeSpawn(['fail', 'ok']);
    const p = detectExternalAgent(agent, impl as never);
    await vi.advanceTimersByTimeAsync(100);
    await expect(p).resolves.toMatchObject({ ok: false });
    expect(calls).toEqual(['fail']);
  });

  it('两次都超时 → 没装好', async () => {
    const { impl, calls } = fakeSpawn(['hang', 'hang']);
    const p = detectExternalAgent(agent, impl as never);
    await vi.advanceTimersByTimeAsync(8_100);
    await vi.advanceTimersByTimeAsync(20_100);
    await expect(p).resolves.toMatchObject({ ok: false });
    expect(calls).toEqual(['hang', 'hang']);
  });
});
