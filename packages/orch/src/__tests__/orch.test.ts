import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { claudeModels, parseCatalogEntry } from '../models.js';
import { cliModelArgs, cliPermissionArgs, findNewCodexThread } from '../ipc.js';
import { codexOverridesFrom, FAST_MCP_TIMEOUT_SEC, listCodexMcpServers, permissionFor } from '../settings.js';
import { agentSpec, setupLaunch } from '../catalog.js';
import { codexApprovalOf, codexDecisionOf } from '../engines/codex/codexEngine.js';
import { claudeApprovalOf } from '../engines/claude/claudeEngine.js';
import { parseClaude, parseCodex } from '../transcript.js';

let dir = '';
const saved: Record<string, string | undefined> = {};
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orch-test-'));
  for (const k of ['CODEX_HOME', 'CLAUDE_CONFIG_DIR']) saved[k] = process.env[k];
  process.env.CODEX_HOME = join(dir, 'codex');
  process.env.CLAUDE_CONFIG_DIR = join(dir, 'claude');
  mkdirSync(process.env.CODEX_HOME, { recursive: true });
  mkdirSync(process.env.CLAUDE_CONFIG_DIR, { recursive: true });
});
afterEach(() => {
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  rmSync(dir, { recursive: true, force: true });
});

describe('Claude 模型目录 (从 claude 可执行文件里读)', () => {
  const entry = (id: string, family: string, name: string, caps: string[], def?: string) =>
    `{id:"${id}",family:"${family}",display_name:"${name}",context:{window:1e6},capabilities:[${caps.map((c) => `"${c}"`).join(',')}]${def ? `,default_effort:"${def}"` : ''},x:1}`;

  it('一条目录项: 展示名 + 档位 (按能力) + 默认档, 不串到下一条', () => {
    const raw = entry('claude-opus-4-6', 'opus', 'Opus 4.6', ['effort', 'max_effort']) + entry('claude-opus-4-7', 'opus', 'Opus 4.7', ['effort'], 'xhigh');
    expect(parseCatalogEntry(raw)).toEqual({ id: 'claude-opus-4-6', family: 'opus', name: 'Opus 4.6', efforts: ['low', 'medium', 'high', 'max'], defaultEffort: undefined });
    expect(parseCatalogEntry(entry('claude-haiku-4-5', 'haiku', 'Haiku 4.5', ['context_management']))?.efforts).toEqual([]);
  });

  it('整份目录: 每族最新在前, 其余从新到旧; 别名落到最新版; 档位继承用户设置; 3.x / mythos 不列', () => {
    const bin = join(dir, 'claude.exe');
    const junk = 'x'.repeat(5000);
    writeFileSync(bin, [
      junk, entry('claude-opus-4-8', 'opus', 'Opus 4.8', ['effort', 'xhigh_effort', 'max_effort'], 'high'),
      junk, entry('claude-opus-5-5', 'opus', 'Opus 5.5', ['effort', 'xhigh_effort', 'max_effort'], 'medium'),
      entry('claude-opus-5', 'opus', 'Opus 5', ['effort'], 'high'),
      entry('claude-sonnet-5-5', 'sonnet', 'Sonnet 5.5', ['effort'], 'medium'),
      entry('claude-haiku-5-5', 'haiku', 'Haiku 5.5', []),
      entry('claude-3-7-sonnet', 'sonnet', 'Sonnet 3.7', []),
      entry('claude-mythos-5', 'mythos', 'Mythos 5', ['effort']),
    ].join(''));
    writeFileSync(join(process.env.CLAUDE_CONFIG_DIR!, 'settings.json'), JSON.stringify({ model: 'opus[1m]', modelSettings: { 'claude-opus-5-5': { effortLevel: 'xhigh' } } }));
    const r = claudeModels(bin);
    expect(r.models.map((m) => m.id)).toEqual(['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-opus-5', 'claude-opus-4-8']);
    expect(r.models[0]).toMatchObject({ name: 'Claude Opus 5.5', defaultEffort: 'xhigh' });
    expect(r.defaultModel).toBe('claude-opus-5-5');
  });

  it('读不到目录: 用兜底表, 不报错', () => {
    const r = claudeModels(join(dir, 'nope'));
    expect(r.models[0]?.id).toBe('claude-opus-5-5');
  });
});

describe('CLI 启动参数 (胶囊选的模型 / 档位)', () => {
  it('Codex: -m + -c 覆盖; Claude: --model / --effort; 没选不传', () => {
    expect(cliModelArgs({ agent: 'codex', model: 'gpt-6-astra', effort: 'high', serviceTier: 'priority' }))
      .toEqual(['-m', 'gpt-6-astra', '-c', 'model_reasoning_effort="high"', '-c', 'service_tier="priority"']);
    expect(cliModelArgs({ agent: 'claude_code', model: 'claude-sonnet-5-5', effort: 'low' })).toEqual(['--model', 'claude-sonnet-5-5', '--effort', 'low']);
    expect(cliModelArgs({ agent: 'claude_code' })).toEqual([]);
  });
});

describe('设置 → Codex 覆盖', () => {
  it('跳过启动慢的 MCP: 每个 MCP 的启动等待压到几秒, 子表 (.env) 不算', () => {
    writeFileSync(join(process.env.CODEX_HOME!, 'config.toml'), [
      'model = "x"', '[mcp_servers.node_repl]', 'command = "a"', '[mcp_servers.node_repl.env]', 'A = "1"',
      '[mcp_servers.computer-use]', 'enabled = false', '[mcp_servers."docs site"]', 'url = "u"',
    ].join('\n'));
    expect(listCodexMcpServers()).toEqual(['node_repl', 'computer-use', 'docs site']);
    expect(codexOverridesFrom({ defaultAgent: 'codex', permission: 'auto' })).toEqual([]);
    expect(codexOverridesFrom({ defaultAgent: 'codex', permission: 'auto', codexProvider: 'relay-h', fastMcp: true })).toEqual([
      'model_provider="relay-h"',
      `mcp_servers.node_repl.startup_timeout_sec=${FAST_MCP_TIMEOUT_SEC}`,
      `mcp_servers.computer-use.startup_timeout_sec=${FAST_MCP_TIMEOUT_SEC}`,
      `mcp_servers."docs site".startup_timeout_sec=${FAST_MCP_TIMEOUT_SEC}`,
    ]);
  });
});

describe('会话记录 → 时间线', () => {
  const line = (o: unknown) => JSON.stringify(o);
  it('Codex: 对话 + 工具 (改文件带路径) + 出错; 新一轮开始清掉错误', () => {
    const text = [
      line({ type: 'event_msg', timestamp: '2026-11-30T01:00:00Z', payload: { type: 'task_started' } }),
      line({ type: 'event_msg', payload: { type: 'user_message', message: '修一下' } }),
      line({ type: 'response_item', payload: { type: 'custom_tool_call', name: 'apply_patch', input: '*** Begin Patch\n*** Update File: src/a.ts\n@@\n' } }),
      line({ type: 'response_item', payload: { type: 'function_call', name: 'exec_command', arguments: JSON.stringify({ cmd: 'npm test' }) } }),
      line({ type: 'event_msg', payload: { type: 'error', message: 'stream disconnected' } }),
      line({ type: 'event_msg', payload: { type: 'task_complete' } }),
    ].join('\n');
    const r = parseCodex(text, true);
    expect(r.items).toEqual([
      { kind: 'user', text: '修一下', at: undefined },
      { kind: 'tool', title: '改了 a.ts', path: 'src/a.ts', edit: true, at: undefined },
      { kind: 'tool', title: '运行 npm test', at: undefined },
    ]);
    expect(r).toMatchObject({ running: false, error: 'stream disconnected' });
    expect(parseCodex(`${text}\n${line({ type: 'event_msg', payload: { type: 'task_started' } })}`, true)).toMatchObject({ running: true, error: undefined });
  });

  it('Codex 0.17x: 对话只在 response_item message 里也认; exec 工具抠出命令; 旧版两种都写时不重复', () => {
    const msg = (role: string, type: string, t: string) => line({ type: 'response_item', payload: { type: 'message', role, content: [{ type, text: t }] } });
    const text = [
      line({ type: 'event_msg', payload: { type: 'task_started' } }),
      msg('developer', 'input_text', 'You are Codex'),
      msg('user', 'input_text', '<environment_context>\n</environment_context>'),
      msg('user', 'input_text', 'Review the diff'),
      line({ type: 'response_item', payload: { type: 'custom_tool_call', name: 'exec', input: 'await tools.exec_command({cmd:"git diff --",workdir:"/x"});\nawait tools.exec_command({cmd:"rg -n \\"qty\\" src"})' } }),
      msg('assistant', 'output_text', '- Solid'),
      line({ type: 'event_msg', payload: { type: 'task_complete' } }),
    ].join('\n');
    const r = parseCodex(text, false);
    expect(r.items).toEqual([
      { kind: 'user', text: 'Review the diff', at: undefined },
      { kind: 'tool', title: 'Ran git diff -- · rg -n "qty" src', at: undefined },
      { kind: 'assistant', text: '- Solid', at: undefined },
    ]);
    expect(r.running).toBe(false);
    const legacy = [line({ type: 'event_msg', payload: { type: 'user_message', message: 'hi' } }), msg('user', 'input_text', 'hi')].join('\n');
    expect(parseCodex(legacy, false).items).toEqual([{ kind: 'user', text: 'hi', at: undefined }]);
  });

  it('Claude: 读文件带路径; 上游报错不当回复, 标出错', () => {
    const text = [
      line({ type: 'user', message: { content: '看看 README' } }),
      line({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Read', input: { file_path: '/p/README.md' } }] } }),
      line({ type: 'assistant', isApiErrorMessage: true, message: { content: [{ type: 'text', text: 'API Error: 529 overloaded' }] } }),
    ].join('\n');
    const r = parseClaude(text, true);
    expect(r.items.map((i) => i.kind)).toEqual(['user', 'tool']);
    expect(r.items[1]).toMatchObject({ title: '读了 README.md', path: '/p/README.md' });
    expect(r).toMatchObject({ running: false, error: 'API Error: 529 overloaded' });
  });
});

describe('权限档 → CLI 参数 / 审批卡', () => {
  it('终端里的 CLI 跟时间线同一档; Claude 默认完全放开', () => {
    expect(cliPermissionArgs('claude_code', 'full')).toEqual(['--dangerously-skip-permissions']);
    expect(cliPermissionArgs('claude_code', 'auto')).toEqual(['--permission-mode', 'acceptEdits']);
    expect(cliPermissionArgs('claude_code', 'ask')).toEqual([]);
    expect(cliPermissionArgs('codex', 'ask')).toEqual(['-s', 'workspace-write', '-a', 'untrusted']);
    expect(cliPermissionArgs('codex', 'full')).toEqual(['--dangerously-bypass-approvals-and-sandbox']);
    expect(permissionFor({ defaultAgent: 'codex', permission: 'auto' } as any, 'claude_code')).toBe('full');
    expect(permissionFor({ defaultAgent: 'codex', permission: 'ask', claudePermission: 'readonly' }, 'codex')).toBe('ask');
  });

  it('Codex 的审批请求 → Neox 审批卡; 用户回答 → Codex 的 decision (新旧协议)', () => {
    expect(codexApprovalOf('item/commandExecution/requestApproval', { command: 'touch a.txt', cwd: '/p', reason: '要写文件' }))
      .toEqual({ toolName: 'execute_shell', args: { command: 'touch a.txt', cwd: '/p' }, category: 'execute', reason: '要写文件' });
    expect(codexApprovalOf('execCommandApproval', { command: ['ls', '-la'] }).args.command).toBe('ls -la');
    expect(codexApprovalOf('item/fileChange/requestApproval', { changes: { 'src/a.ts': {} } })).toMatchObject({ toolName: 'edit_file', args: { path: 'src/a.ts' } });
    expect(codexDecisionOf('item/commandExecution/requestApproval', { approved: true })).toEqual({ decision: 'accept' });
    expect(codexDecisionOf('item/commandExecution/requestApproval', { approved: true, remember: true })).toEqual({ decision: 'acceptForSession' });
    expect(codexDecisionOf('execCommandApproval', { approved: false })).toEqual({ decision: 'denied' });
  });

  it('Claude 的工具 → Neox 审批卡认得的名字', () => {
    expect(claudeApprovalOf('Bash', { command: 'npm test' })).toMatchObject({ toolName: 'execute_shell', args: { command: 'npm test' }, category: 'execute' });
    expect(claudeApprovalOf('Edit', { file_path: '/p/a.ts' })).toMatchObject({ toolName: 'edit_file', args: { path: '/p/a.ts' }, category: 'write' });
    expect(claudeApprovalOf('mcp__x__y', { a: 1 })).toMatchObject({ toolName: 'mcp__x__y', args: { a: 1 } });
  });
});

describe('安装 / 登录快捷通道', () => {
  it('安装走 npm 全局装官方包, 登录走这家自己的登录命令; 状态输出能认', () => {
    expect(setupLaunch('install:codex')).toMatchObject({ args: ['install', '-g', '@openai/codex'] });
    expect(setupLaunch('install:claude_code')?.args).toEqual(['install', '-g', '@anthropic-ai/claude-code']);
    expect(setupLaunch('login:claude_code')?.args.slice(-2)).toEqual(['auth', 'login']);
    expect(setupLaunch('install:neox')).toBeNull();
    const codex = agentSpec('codex')!;
    const claude = agentSpec('claude_code')!;
    expect(codex.loggedIn!('Logged in using ChatGPT')).toBe(true);
    expect(codex.loggedIn!('Not logged in')).toBe(false);
    expect(claude.loggedIn!('{"loggedIn": false}')).toBe(false);
    expect(claude.loggedIn!('{"loggedIn": true, "authMethod": "claude.ai"}')).toBe(true);
  });
});

describe('子进程认领 Codex 线程 (D2)', () => {
  it('同一目录两个 Codex 同时新开: 按建立先后各认各的, 已认走的跳过, 别的目录不认', () => {
    const d = new Date();
    const day = join(process.env.CODEX_HOME!, 'sessions', String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0'));
    mkdirSync(day, { recursive: true });
    const since = Date.now() - 1000;
    const write = (id: string, cwd: string) => writeFileSync(join(day, `rollout-x-${id}.jsonl`), `${JSON.stringify({ type: 'session_meta', payload: { id, cwd } })}\n`);
    write('t-other', '/elsewhere');
    write('t-a', dir);
    write('t-b', dir);
    const first = findNewCodexThread(dir, since, new Set());
    expect(first).toBe('t-a');
    expect(findNewCodexThread(dir, since, new Set([first!]))).toBe('t-b');
    expect(findNewCodexThread(dir, since, new Set(['t-a', 't-b']))).toBeNull();
  });
});
