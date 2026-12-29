import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { checkCustomAgent, loadCustomAgents, removeCustomAgent, slugId, splitArgs, toDefinition, upsertCustomAgent } from '../customAgents.js';

const file = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'nx-ca-')), 'custom-agents.json');

describe('自定义 Agent 预设 (V-03)', () => {
  it('参数按空白拆, 引号里算一个, 不展开变量', () => {
    expect(splitArgs(`-p {{prompt}} --output-format stream-json --model "gpt 5" '$HOME'`)).toEqual(['-p', '{{prompt}}', '--output-format', 'stream-json', '--model', 'gpt 5', '$HOME']);
  });
  it('id 由名字来, custom_ 开头不超长', () => {
    expect(slugId('Cursor Agent')).toBe('custom_cursor_agent');
    expect(slugId('！！')).toBe('custom_agent');
    expect(slugId('a'.repeat(60)).length).toBeLessThanOrEqual(31);
  });
  it('加 → 存盘 → 读回; 定义能过插件清单同一套校验; 删', () => {
    const f = file();
    const r = upsertCustomAgent({ name: 'Cursor Agent', command: 'cursor-agent', args: '-p {{prompt}} --output-format stream-json', format: 'claude-stream-json' }, f);
    expect(r.ok).toBe(true);
    const list = loadCustomAgents(f);
    expect(list.map((a) => a.id)).toEqual(['custom_cursor_agent']);
    expect(toDefinition(list[0])).toMatchObject({ command: 'cursor-agent', argsTemplate: ['-p', '{{prompt}}', '--output-format', 'stream-json'], isolation: 'worktree' });
    removeCustomAgent('custom_cursor_agent', f);
    expect(loadCustomAgents(f)).toEqual([]);
  });
  it('拒绝: 没 {{prompt}} / 带路径 / 解释器 / 认不出的格式', () => {
    const f = file();
    const bad = (x: object) => upsertCustomAgent({ name: 'x', command: 'foo', args: '{{prompt}}', format: 'text', ...x } as never, f);
    expect(bad({ args: '-p hi' })).toMatchObject({ ok: false });
    expect(bad({ command: '/usr/bin/foo' })).toMatchObject({ ok: false });
    expect(bad({ command: 'bash' })).toMatchObject({ ok: false });
    expect(bad({ format: 'yaml' })).toMatchObject({ ok: false });
    expect(checkCustomAgent({ id: 'custom_ok', name: 'ok', command: 'ok-cli', args: ['{{prompt}}'], format: 'text' })).toEqual([]);
  });
});
