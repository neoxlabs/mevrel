/**
 * runner 里的两道闸 (A-24) + 原始行回调 (Director 记账):
 *   · CLI 版本太旧 → 不起进程, 一句话说升级
 *   · 一串 JSON 一条都认不出 → 输出格式变了, 不算完成
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { delegateToExternalAgent, __resetDetectCache } from '../externalAgent/runner.js';
import { createStreamParser } from '../externalAgent/streamParsers.js';
import type { PluginExternalAgentDefinition } from '@mevrel/platform/shared/plugin-external-agent.js';

const CODEX: PluginExternalAgentDefinition = {
  id: 'codex',
  displayName: { en: 'Codex' },
  description: { en: 'codex' },
  command: 'codex-test-bin',
  detect: { args: ['--version'], installHint: { en: 'npm i -g @openai/codex' } },
  argsTemplate: ['exec', '--json', '{{prompt}}'],
  streamFormat: 'codex-json',
  isolation: 'workspace',
  timeoutMs: 5_000,
};

function fakeSpawn(version: string, runLines: string[], exit = 0) {
  const calls: string[][] = [];
  const impl = vi.fn((_cmd: string, args: string[]) => {
    calls.push(args);
    const child: any = new EventEmitter();
    child.pid = 9000 + calls.length;
    child.stdout = new Readable({ read() {} });
    child.stderr = new Readable({ read() {} });
    child.kill = () => true;
    queueMicrotask(() => {
      if (args[0] === '--version') {
        child.stdout.emit('data', Buffer.from(`${version}\n`));
        child.emit('close', 0);
        return;
      }
      for (const l of runLines) child.stdout.push(`${l}\n`);
      child.stdout.push(null);
      child.stdout.once('end', () => queueMicrotask(() => child.emit('close', exit)));
      child.stdout.resume();
    });
    return child;
  });
  return { impl: impl as any, calls };
}

beforeEach(() => { __resetDetectCache(); });

describe('agy 解析器宽容读法 (A-10: 真机格式没录到之前多认几种写法)', () => {
  it('事件名在 type、负载平铺、state 小写、CommandLine 补成 command、Gemini 写法的 usage', () => {
    const p = createStreamParser('agy-stream-json');
    const start = p.feed(JSON.stringify({ type: 'step_update', step_index: 3, state: 'running', step_type: 'tool', tool_name: 'run_command', tool_info: { parameters: { CommandLine: 'npm test' } } }));
    expect(start[0].step).toMatchObject({ phase: 'start', name: 'execute_shell', args: { command: 'npm test', CommandLine: 'npm test' } });
    const end = p.feed(JSON.stringify({ event: 'STEP_UPDATE', step_update: { step_index: 3, state: 'COMPLETED', step_type: 'tool', tool_name: 'run_command', tool_info: { output: 'ok' } } }));
    expect(end[0].step).toMatchObject({ phase: 'end', success: true, args: { command: 'npm test' } });
    const write = p.feed(JSON.stringify({ event: 'step_update', step_update: { step_index: 4, state: 'ACTIVE', step_type: 'tool', tool_name: 'write_to_file', tool_info: { params: { TargetFile: '/w/a.ts' } } } }));
    expect(write[0].step).toMatchObject({ name: 'write_file', targetPath: '/w/a.ts' });
    const res = p.feed(JSON.stringify({ type: 'result', status: 'success', response: 'ok', usage: { promptTokenCount: 10, candidatesTokenCount: 3, thoughtsTokenCount: 2, cachedContentTokenCount: 4 } }));
    expect(res.find((e) => e.usage)?.usage).toEqual({ input: 6, output: 5, cacheRead: 4 });
    expect(res.some((e) => e.done && !e.error)).toBe(true);
  });
});

describe('版本闸', () => {
  it('Codex 太旧: 不起真正的委派进程, 原因里带升级命令', async () => {
    const { impl, calls } = fakeSpawn('codex-cli 0.98.0', []);
    const r = await delegateToExternalAgent({ agent: CODEX, pluginName: 't', prompt: 'x', workspaceRoot: '/tmp', spawnImpl: impl });
    expect(r.ok).toBe(false);
    expect(r.error).toContain('太旧');
    expect(r.error).toContain('@openai/codex@latest');
    expect(calls).toHaveLength(1);
  });
});

describe('输出格式变了', () => {
  it('一串认不出的 JSON + 退出码 0 → 不算完成, 明说格式变了', async () => {
    const lines = Array.from({ length: 6 }, (_, i) => JSON.stringify({ kind: 'brand_new_event', n: i }));
    const { impl } = fakeSpawn('codex-cli 0.144.5', lines);
    const r = await delegateToExternalAgent({ agent: CODEX, pluginName: 't', prompt: 'x', workspaceRoot: '/tmp', spawnImpl: impl });
    expect(r.ok).toBe(false);
    expect(r.formatChanged).toBe(true);
    expect(r.error).toContain('输出格式变了');
    expect(r.cliVersion).toBe('codex-cli 0.144.5');
  });

  it('认得出的输出照常完成; 每一行原样交给 onRawLine (带时间戳)', async () => {
    const lines = [
      '{"type":"thread.started","thread_id":"t-1234567890"}',
      '{"type":"turn.started"}',
      '{"type":"item.completed","item":{"id":"i0","type":"agent_message","text":"done"}}',
      '{"type":"turn.completed","usage":{"input_tokens":10,"cached_input_tokens":0,"output_tokens":2,"reasoning_output_tokens":0}}',
    ];
    const { impl } = fakeSpawn('codex-cli 0.144.5', lines);
    const raw: Array<[string, number]> = [];
    const r = await delegateToExternalAgent({ agent: CODEX, pluginName: 't', prompt: 'x', workspaceRoot: '/tmp', spawnImpl: impl, onRawLine: (l, at) => raw.push([l, at]) });
    expect(r.ok).toBe(true);
    expect(r.formatChanged).toBeUndefined();
    expect(raw.map(([l]) => l)).toEqual(lines);
    expect(raw.every(([, at]) => typeof at === 'number' && at > 0)).toBe(true);
  });
});

describe('D-01 常用网络闸 / D-09 输出脱敏', () => {
  it('闸拦下: 不起委派进程, 原话交回', async () => {
    const { impl, calls } = fakeSpawn('codex-cli 0.144.5', ['{"type":"turn.started"}']);
    const r = await delegateToExternalAgent({
      agent: CODEX, pluginName: 't', prompt: 'x', workspaceRoot: '/tmp', spawnImpl: impl,
      networkGate: async () => '你现在用的不是平时那个网络',
    });
    expect(r.ok).toBe(false);
    expect(r.error).toContain('不是平时那个网络');
    expect(calls).toHaveLength(1);
  });

  it('它打印出来的密钥: 时间线 / 交回的正文里都抹掉, 记账拿原样', async () => {
    const key = `sk-proj-${'a'.repeat(40)}`;
    const lines = [
      '{"type":"thread.started","thread_id":"t-1234567890"}',
      JSON.stringify({ type: 'item.completed', item: { id: 'i1', type: 'command_execution', command: 'cat .env', aggregated_output: `OPENAI_API_KEY=${key}`, exit_code: 0, status: 'completed' } }),
      JSON.stringify({ type: 'item.completed', item: { id: 'i0', type: 'agent_message', text: `found ${key}` } }),
      '{"type":"turn.completed","usage":{"input_tokens":10,"cached_input_tokens":0,"output_tokens":2,"reasoning_output_tokens":0}}',
    ];
    const { impl } = fakeSpawn('codex-cli 0.144.5', lines);
    const seen: string[] = [];
    const raw: string[] = [];
    const r = await delegateToExternalAgent({
      agent: CODEX, pluginName: 't', prompt: 'x', workspaceRoot: '/tmp', spawnImpl: impl,
      onEvent: (ev) => seen.push(JSON.stringify(ev)),
      onProgress: (p) => seen.push(p.output),
      onRawLine: (l) => raw.push(l),
    });
    expect(r.ok).toBe(true);
    expect(r.text).not.toContain(key);
    expect(r.text).toContain('<REDACTED>');
    expect(seen.join('\n')).not.toContain(key);
    expect(raw.join('\n')).toContain(key);
  });
});

describe('E-02 续上', () => {
  it('带会话 id: Codex 走 exec … resume <id> <prompt>; 交回这一轮的会话 id', async () => {
    const lines = [
      '{"type":"thread.started","thread_id":"th-new-0001"}',
      '{"type":"item.completed","item":{"id":"i0","type":"agent_message","text":"done"}}',
      '{"type":"turn.completed","usage":{"input_tokens":1,"cached_input_tokens":0,"output_tokens":1,"reasoning_output_tokens":0}}',
    ];
    const { impl, calls } = fakeSpawn('codex-cli 0.144.5', lines);
    const r = await delegateToExternalAgent({ agent: CODEX, pluginName: 't', prompt: '接着改', workspaceRoot: '/tmp', spawnImpl: impl, resume: { id: 'th-old-0001' } });
    expect(r.ok).toBe(true);
    expect(calls[1].slice(-3)).toEqual(['resume', 'th-old-0001', '接着改']);
    expect(r.resumeId).toBe('th-new-0001');
  });
});
