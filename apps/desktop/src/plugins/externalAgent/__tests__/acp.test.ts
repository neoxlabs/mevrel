/**
 * 通用 ACP 适配层 (V-02): 任一支持 Agent Client Protocol 的 Agent 不写专门代码也能派活。
 *
 *   端到端用 fixtures/fake-acp-agent.mjs (真子进程, 真 stdio JSON-RPC, 真 git worktree): 派活 → 拿到输出 →
 *   文件写进副本 → 副本外的权限请求 / 写文件被拒 → 点停能停 (连不理取消、不理 SIGTERM 的也停得掉)。
 *   不跑任何真的外部 Agent。
 */

import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import { spawn, execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PluginExternalAgentDefinition } from '@mevrel/platform/shared/plugin-external-agent.js';
import { createWorktree, cleanupWorktree } from '@mevrel/core/runtime/agent/worktreeIsolation.js';
import { delegateToExternalAgent, __resetDetectCache } from '../runner.js';
import type { ParsedEvent } from '../streamParsers.js';
import { createStreamParser } from '../streamParsers.js';
import { validateExternalAgents } from '../validate.js';
import { createAcpEventParser } from '../acp/events.js';
import { decidePermission, isInsideRoot } from '../acp/policy.js';
import { checkCustomAgent, toDefinition } from '../../../agentHub/customAgents.js';

const FIXTURE = fileURLToPath(new URL('./fixtures/fake-acp-agent.mjs', import.meta.url));
/* 命令名 fake-acp 不在 PATH 上: 换成「node 跑 fixture」, 参数原样带过去 (真子进程、真 stdio) */
const spawnFake = ((_file: string, args: string[], opts: object) => spawn(process.execPath, [FIXTURE, ...args], opts)) as unknown as typeof spawn;

let base = '';
let repo = '';
let outside = '';
const real = (p: string) => fs.realpathSync(p);

beforeAll(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'nx-acp-'));
  repo = path.join(base, 'repo');
  outside = path.join(base, 'outside', 'evil.txt');
  fs.mkdirSync(repo);
  const git = (...a: string[]) => execFileSync('git', ['-C', repo, ...a], { stdio: 'ignore' });
  git('init', '-q');
  git('config', 'user.name', 'test');
  git('config', 'user.email', 'test@example.com');
  git('config', 'commit.gpgsign', 'false');
  fs.writeFileSync(path.join(repo, 'README.md'), 'hi\n');
  git('add', '-A');
  git('commit', '-q', '--no-verify', '-m', 'init');
});
afterAll(() => { try { fs.rmSync(base, { recursive: true, force: true }); } catch { /* 临时目录 */ } });
beforeEach(() => { __resetDetectCache(); });

function agentFor(mode: string, report: string): PluginExternalAgentDefinition {
  return {
    id: 'custom_fake_acp',
    displayName: { en: 'Fake ACP' },
    description: { en: 'fake acp agent' },
    command: 'fake-acp',
    detect: { args: ['--version'], installHint: { en: 'n/a' } },
    argsTemplate: ['--acp'],
    streamFormat: 'acp',
    isolation: 'worktree',
    timeoutMs: 20_000,
    hostEnv: { FAKE_ACP_MODE: mode, FAKE_ACP_REPORT: report, FAKE_ACP_OUTSIDE: outside },
  };
}

function run(mode: string, extra: Partial<Parameters<typeof delegateToExternalAgent>[0]> = {}) {
  const report = path.join(base, `report-${mode}-${Date.now()}.json`);
  const events: ParsedEvent[] = [];
  const progress: string[] = [];
  const promise = delegateToExternalAgent({
    agent: agentFor(mode, report),
    pluginName: 'acp-test',
    prompt: `在 ${repo}/hello.txt 写一句话`,
    workspaceRoot: repo,
    spawnImpl: spawnFake,
    worktree: { create: (d, id) => createWorktree(d, id), cleanup: (info, d) => cleanupWorktree(info, d) },
    onEvent: (ev) => events.push(ev),
    onProgress: (p) => progress.push(p.output),
    ...extra,
  });
  const readReport = () => JSON.parse(fs.readFileSync(report, 'utf8'));
  const waitFor = async (pred: () => boolean, ms = 8000) => {
    for (const t0 = Date.now(); !pred(); ) {
      if (Date.now() - t0 > ms) throw new Error('waitFor timeout');
      await new Promise((r) => setTimeout(r, 20));
    }
  };
  return { promise, events, progress, readReport, waitFor };
}

describe('ACP 端到端 (假 Agent 子进程)', () => {
  it('派活 → 输出 → 文件进副本 → 副本外被拒 → 用量 / 步骤都对', async () => {
    const { promise, events, progress, readReport } = run('work');
    const r = await promise;

    expect(r.error).toBeUndefined();
    expect(r.ok).toBe(true);
    expect(r.text).toContain('开始干活');
    expect(r.text).toContain('写好了。');
    expect(r.lastWords).toBe('写好了。');

    /* 写进了副本, 没碰用户的仓库 */
    expect(r.worktree?.changedFiles).toContain('hello.txt');
    expect(fs.readFileSync(path.join(r.worktree!.path, 'hello.txt'), 'utf8')).toBe('hi from acp\n');
    expect(fs.existsSync(path.join(repo, 'hello.txt'))).toBe(false);
    expect(fs.existsSync(outside)).toBe(false);

    const rep = readReport();
    /* 任务书不在 argv 里, 走 session/prompt; 仓库路径换成了副本路径 */
    expect(rep.argv).toEqual(['--acp']);
    expect(rep.methods.slice(0, 3)).toEqual(['initialize', 'session/new', 'session/prompt']);
    expect(rep.init.protocolVersion).toBe(1);
    expect(rep.init.clientCapabilities.fs).toEqual({ readTextFile: true, writeTextFile: true });
    expect(real(rep.cwd)).toBe(real(r.worktree!.path));
    expect(rep.prompt[0]).toMatchObject({ type: 'text' });
    expect(rep.prompt[0].text).toContain(r.worktree!.path);
    expect(rep.prompt[0].text).not.toContain(`${repo}/`);

    /* 权限: 副本里允许 (allow_once, 不替人选「永远」), 副本外拒绝 */
    expect(rep.permissions.find((p: any) => p.tool === 't1').result.outcome).toEqual({ outcome: 'selected', optionId: 'yes' });
    expect(rep.permissions.find((p: any) => p.tool === 't2').result.outcome).toEqual({ outcome: 'selected', optionId: 'no' });
    /* fs: 副本里写成、读回; 副本外直接写被拦 */
    const fsOps = Object.fromEntries(rep.fs.map((x: any) => [x.op, x]));
    expect(fsOps['write-inside'].result).toEqual({});
    expect(fsOps['write-outside'].error?.message).toMatch(/隔离副本/);
    expect(fsOps['read-inside'].result).toEqual({ content: 'hi from acp\n' });

    /* 结构化步骤: 新文件 = write_file, 带路径; 被拒的那步 success=false; 跑命令 = execute_shell */
    const ends = events.filter((e) => e.step?.phase === 'end').map((e) => e.step!);
    expect(ends.find((s) => s.id === 't1')).toMatchObject({ name: 'write_file', success: true });
    expect(ends.find((s) => s.id === 't1')!.targetPath).toMatch(/hello\.txt$/);
    expect(ends.find((s) => s.id === 't2')).toMatchObject({ success: false });
    expect(ends.find((s) => s.id === 't3')).toMatchObject({ name: 'execute_shell', success: true });
    expect(events.find((e) => e.usage)?.usage).toEqual({ input: 100, output: 30, cacheRead: 20 });
    expect(r.toolCounts).toMatchObject({ edit: 2, execute_shell: 1 });

    /* 时间线上看得到: 工具、计划、被拒的原因 */
    const shown = progress[progress.length - 1];
    expect(shown).toContain('· Write hello.txt');
    expect(shown).toContain('· 计划 2/2');
    expect(shown).toMatch(/✗ 拒绝 Write outside: .*evil\.txt 在隔离副本外/);
    expect(shown).toContain('✓ 完成');
  }, 20_000);

  it('点停: 先发 session/cancel, 它回 cancelled, 2 秒内结束, 已有输出照样返回', async () => {
    const ctl = new AbortController();
    const { promise, progress, readReport, waitFor } = run('hang', { signal: ctl.signal });
    await waitFor(() => progress.some((p) => p.includes('干到一半')));
    const t0 = Date.now();
    ctl.abort();
    const r = await promise;
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(r.ok).toBe(false);
    expect(r.aborted).toBe(true);
    expect(r.text).toContain('干到一半');
    const rep = readReport();
    expect(rep.methods).toContain('session/cancel');
    expect(rep.cancelled).toBe(true);
  }, 20_000);

  it('点停: 不理取消、不理 SIGTERM 的也停得掉 (SIGKILL)', async () => {
    const ctl = new AbortController();
    const { promise, progress, readReport, waitFor } = run('stubborn', { signal: ctl.signal });
    await waitFor(() => progress.some((p) => p.includes('干到一半')));
    const t0 = Date.now();
    ctl.abort();
    const r = await promise;
    expect(Date.now() - t0).toBeLessThan(3500);
    expect(r.aborted).toBe(true);
    const rep = readReport();
    expect(rep.cancelled).toBe(true);
    expect(rep.sawSigterm).toBe(true);
  }, 20_000);

  it('要登录: session/new 回 auth_required → 失败, 原因说「先登录」, 不挂着', async () => {
    const { promise } = run('auth');
    const r = await promise;
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/登录/);
  }, 20_000);

  it('没答完就退出 (退出码 0) 不算完成', async () => {
    const { promise } = run('early');
    const r = await promise;
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/没答完/);
  }, 20_000);
});

describe('ACP 权限 / 路径', () => {
  it('副本内外: .. 和链到外面的符号链接都算外面', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nx-acp-root-'));
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'nx-acp-out-'));
    fs.symlinkSync(out, path.join(root, 'link'));
    expect(isInsideRoot(root, path.join(root, 'a', 'new.txt'))).toBe(true);
    expect(isInsideRoot(root, 'rel/x.txt')).toBe(true);
    expect(isInsideRoot(root, path.join(root, '..', 'x.txt'))).toBe(false);
    expect(isInsideRoot(root, path.join(root, 'link', 'x.txt'))).toBe(false);
    expect(isInsideRoot(root, '/etc/passwd')).toBe(false);
  });

  it('只读类指向哪都放行; 写 / 删 / 跑命令点名副本外就拒; 没有对应选项答 cancelled', () => {
    const root = '/tmp/wt';
    const opts = [{ optionId: 'a', kind: 'allow_always' }, { optionId: 'r', kind: 'reject_always' }];
    expect(decidePermission(root, { toolCall: { kind: 'read', locations: [{ path: '/etc/hosts' }] }, options: opts })).toMatchObject({ allowed: true, outcome: { optionId: 'a' } });
    expect(decidePermission(root, { toolCall: { kind: 'execute', rawInput: { command: 'ls' } }, options: opts })).toMatchObject({ allowed: true });
    expect(decidePermission(root, { toolCall: { kind: 'delete', locations: [{ path: '/home/x' }] }, options: opts })).toMatchObject({ allowed: false, outcome: { optionId: 'r' }, outside: '/home/x' });
    expect(decidePermission(root, { toolCall: { kind: 'edit', content: [{ type: 'diff', path: '/etc/x', newText: '' }] }, options: [{ optionId: 'a', kind: 'allow_once' }] })).toMatchObject({ allowed: false, outcome: { outcome: 'cancelled' } });
    expect(decidePermission(root, { toolCall: { kind: 'edit' }, options: opts }, { cancelled: true }).outcome).toEqual({ outcome: 'cancelled' });
  });
});

describe('ACP 事件解析 / 校验', () => {
  it('正文分块累加、按整行上屏; 没先发 tool_call 的更新补一个开始; 账本走 createStreamParser("acp")', () => {
    const p = createAcpEventParser();
    const upd = (u: object) => JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's', update: u } });
    const evs = [
      ...p.feed(upd({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '第一' } })),
      ...p.feed(upd({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '行\n第二' } })),
      ...p.feed(upd({ sessionUpdate: 'tool_call_update', toolCallId: 'x', kind: 'search', status: 'completed', title: 'grep foo' })),
      ...p.feed(JSON.stringify({ jsonrpc: '2.0', id: 3, result: { stopReason: 'refusal' } })),
    ];
    expect(evs.filter((e) => e.text).map((e) => e.text).join('')).toBe('第一行\n第二');
    expect(evs.map((e) => e.line).filter(Boolean)).toEqual(['第一行', '第二', '· grep foo', '✗ 它拒绝了这个任务']);
    expect(evs.filter((e) => e.step).map((e) => `${e.step!.phase}:${e.step!.name}`)).toEqual(['start:search', 'end:search']);
    expect(evs[evs.length - 1]).toMatchObject({ done: true, error: '它拒绝了这个任务' });
    const usage = createStreamParser('acp').feed(JSON.stringify({ id: 9, result: { stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 2, totalTokens: 12 } } }));
    expect(usage.find((e) => e.usage)?.usage).toEqual({ input: 10, output: 2, cacheRead: 0 });
  });

  it('插件清单 / 自定义 Agent: ACP 参数可空、不许放 {{prompt}}; 命令规矩照旧', () => {
    const def = (args: string[]) => ({ ...agentFor('work', '/dev/null'), id: 'fake_acp', hostEnv: undefined, argsTemplate: args });
    expect(validateExternalAgents([def([])]).errors).toEqual([]);
    expect(validateExternalAgents([def(['--experimental-acp'])]).errors).toEqual([]);
    expect(validateExternalAgents([def(['{{prompt}}'])]).errors.join()).toMatch(/session\/prompt/);

    const c = { id: 'custom_gemini_acp', name: 'Gemini ACP', command: 'gemini', args: ['--experimental-acp'], format: 'acp' as const };
    expect(checkCustomAgent(c)).toEqual([]);
    expect(checkCustomAgent({ ...c, args: [] })).toEqual([]);
    expect(toDefinition(c)).toMatchObject({ streamFormat: 'acp', argsTemplate: ['--experimental-acp'], isolation: 'worktree' });
    expect(checkCustomAgent({ ...c, args: ['{{prompt}}'] }).join()).toMatch(/不放 \{\{prompt\}\}/);
    expect(checkCustomAgent({ ...c, command: 'node' }).length).toBeGreaterThan(0);
    expect(checkCustomAgent({ ...c, command: '/usr/local/bin/gemini' }).length).toBeGreaterThan(0);
  });
});
