import { describe, it, expect, beforeEach } from 'vitest';
import {
  registerExternalExecutor, unregisterExternalExecutor, findExternalExecutor, listExternalExecutors,
  describeExternalExecutors, externalLaunchedReply, __resetExternalExecutorsForTest, type ExternalExecutor,
} from '../externalAgents.js';

const fake = (id: string, name: string, aliases: string[], installed = true): ExternalExecutor => ({
  id, name, aliases, available: () => installed, run: async () => ({ ok: true, text: 'done' }),
});

beforeEach(() => {
  __resetExternalExecutorsForTest();
  registerExternalExecutor(fake('codex', 'Codex', ['codex', 'Codex']));
  registerExternalExecutor(fake('deepseek_harness', 'DeepSeek Harness', ['dsh', 'DeepSeek Harness'], false));
});

describe('按用户的说法找执行者', () => {
  it('id / 显示名 / 命令名都认 (「让 dsh 跑」「交给 DeepSeek Harness」)', () => {
    expect(findExternalExecutor('Codex')?.id).toBe('codex');
    expect(findExternalExecutor('dsh')?.id).toBe('deepseek_harness');
    expect(findExternalExecutor('DeepSeek Harness')?.id).toBe('deepseek_harness');
    expect(findExternalExecutor('deepseek-harness')?.id).toBe('deepseek_harness');
    expect(findExternalExecutor('deepseek-v4.1-flash-promo')).toBeUndefined();
  });

  it('插件卸了就找不到; 没装的在说明里标出来', () => {
    expect(describeExternalExecutors()).toContain('(not installed)');
    unregisterExternalExecutor('codex');
    expect(findExternalExecutor('codex')).toBeUndefined();
    expect(listExternalExecutors().map((e) => e.id)).toEqual(['deepseek_harness']);
  });

  it('派出后的回话: 后台、不要重派', () => {
    const r = JSON.parse(externalLaunchedReply('Codex-1', { name: 'Codex' }));
    expect(r.status).toBe('background_launched');
    expect(r.do_not_redispatch).toBe(true);
  });
});
