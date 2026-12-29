/**
 * V-18: 外部 CLI 停在交互提示上 (等登录 / 等 y/n / 等回车) —— 不能一声不吭挂到 30 分钟上限。
 *
 *   判据: 很久没输出 + 末行像在问人, 两个同时成立才报; 一有新输出就撤。
 *   runner 用假子进程跑一遍 (不起真 CLI): 报出来的是末行原文 (抹过密钥), 进程结束时撤掉。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { looksLikePrompt, lastNonEmptyLine, watchAwaitingInput } from '../awaitingInput.js';
import { delegateToExternalAgent, __resetDetectCache } from '../runner.js';
import type { PluginExternalAgentDefinition } from '@mevrel/platform/shared/plugin-external-agent.js';

describe('末行像不像在问人', () => {
  it.each([
    'Do you want to continue? (y/n)',
    'Proceed? [Y/n] ',
    'Allow this command?',
    'Press Enter to continue',
    'Enter your API key:',
    'Open the following URL in your browser to log in: https://auth.example.com/device',
    'Waiting for authentication in the browser…',
    '是否继续？',
    '请输入验证码：',
  ])('是: %s', (s) => expect(looksLikePrompt(s)).toBe(true));

  it.each([
    'Running tests...',
    '✓ 23 passed',
    '{"type":"item.completed","item":{"type":"agent_message","text":"Should I proceed?"}}',
    '',
    'Compiling src/index.ts',
  ])('否: %s', (s) => expect(looksLikePrompt(s)).toBe(false));

  it('提示语常常不带换行, 也算末行; 颜色码剥掉', () => {
    expect(lastNonEmptyLine('step 1\nstep 2\n\x1b[1mContinue? (y/n) \x1b[0m')).toBe('Continue? (y/n)');
    expect(lastNonEmptyLine('done\n\n\n')).toBe('done');
  });
});

describe('盯输出', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('停住且末行在问 → 报一次; 再有输出 → 撤', () => {
    const seen: Array<string | null> = [];
    const w = watchAwaitingInput({ onChange: (p) => seen.push(p), idleMs: 1000 });
    w.note('Analyzing repo...\nDo you trust this folder? (y/n) ');
    vi.advanceTimersByTime(999);
    expect(seen).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(seen).toEqual(['Do you trust this folder? (y/n)']);
    vi.advanceTimersByTime(5000);
    expect(seen).toHaveLength(1);
    w.note('ok\n');
    expect(seen).toEqual(['Do you trust this folder? (y/n)', null]);
    w.stop();
  });

  it('只是慢 (末行不像在问) → 不报', () => {
    const seen: Array<string | null> = [];
    const w = watchAwaitingInput({ onChange: (p) => seen.push(p), idleMs: 1000 });
    w.note('Running 1200 tests...\n');
    vi.advanceTimersByTime(10_000);
    expect(seen).toEqual([]);
    w.stop();
  });

  it('说了一句带问号的话然后接着干活 → 不报', () => {
    const seen: Array<string | null> = [];
    const w = watchAwaitingInput({ onChange: (p) => seen.push(p), idleMs: 1000 });
    w.note('Why does this fail?\n');
    vi.advanceTimersByTime(500);
    w.note('Reading src/auth.ts\n');
    vi.advanceTimersByTime(5000);
    expect(seen).toEqual([]);
    w.stop();
  });

  it('进程结束时还挂着 → 撤掉', () => {
    const seen: Array<string | null> = [];
    const w = watchAwaitingInput({ onChange: (p) => seen.push(p), idleMs: 10 });
    w.note('Continue? ');
    vi.advanceTimersByTime(10);
    w.stop();
    expect(seen).toEqual(['Continue?', null]);
  });
});

/* ── runner 接线: 假子进程 (不起真 CLI) ── */
const AGENT: PluginExternalAgentDefinition = {
  id: 'demo_agent',
  displayName: { en: 'Demo', zh: '演示' },
  description: { en: 'demo agent', zh: '演示 agent' },
  command: 'demoagent',
  detect: { args: ['--version'], installHint: { en: 'npm i -g demoagent', zh: '装一下' } },
  argsTemplate: ['exec', '{{prompt}}'],
  streamFormat: 'text',
  isolation: 'none',
  timeoutMs: 5_000,
};

let pid = 7300;
function fakeChild() {
  const child: any = new EventEmitter();
  child.pid = ++pid;
  child.stdout = new Readable({ read() {} });
  child.stderr = new Readable({ read() {} });
  child.kill = () => true;
  child.finish = (code: number) => {
    child.stdout.push(null);
    child.stderr.push(null);
    child.stdout.once('end', () => queueMicrotask(() => child.emit('close', code)));
    child.stdout.resume();
    child.stderr.resume();
  };
  return child;
}
function fakeSpawn(onRun: (child: any) => void) {
  return vi.fn((_cmd: string, args: string[]) => {
    const child = fakeChild();
    if (args.length === 1 && args[0] === '--version') {
      queueMicrotask(() => { child.stdout.emit('data', Buffer.from('demoagent 1.0.0\n')); child.emit('close', 0); });
    } else {
      queueMicrotask(() => onRun(child));
    }
    return child;
  }) as any;
}

describe('runner: 外部 CLI 停在提示上', () => {
  beforeEach(() => { __resetDetectCache(); });

  it('stderr 上的登录提示停住 → 报给调用方 (密钥抹掉); 进程结束 → 撤', async () => {
    const seen: Array<string | null> = [];
    const r = await delegateToExternalAgent({
      agent: AGENT, pluginName: 'demo-plugin', prompt: '干活', workspaceRoot: '/tmp/does-not-matter',
      awaitingInputIdleMs: 30,
      onAwaitingInput: (p) => seen.push(p),
      spawnImpl: fakeSpawn((child) => {
        child.stdout.push('starting\n');
        child.stderr.push('Paste your token (current sk-abcdefghijklmnopqrstuvwxyz123456) and press Enter: ');
        setTimeout(() => child.finish(1), 120);
      }),
    });
    expect(r.ok).toBe(false);
    expect(seen).toHaveLength(2);
    expect(seen[0]).toMatch(/press Enter/);
    expect(seen[0]).not.toContain('sk-abcdefghijklmnopqrstuvwxyz123456');
    expect(seen[1]).toBeNull();
  });

  it('一直在吐输出的正常运行 → 一次都不报', async () => {
    const seen: Array<string | null> = [];
    await delegateToExternalAgent({
      agent: AGENT, pluginName: 'demo-plugin', prompt: '干活', workspaceRoot: '/tmp/does-not-matter',
      awaitingInputIdleMs: 50,
      onAwaitingInput: (p) => seen.push(p),
      spawnImpl: fakeSpawn((child) => {
        let n = 0;
        const t = setInterval(() => {
          child.stdout.push(n % 2 ? 'Is this right?\n' : `step ${n}\n`);
          if (++n >= 6) { clearInterval(t); child.stdout.push('done\n'); child.finish(0); }
        }, 10);
      }),
    });
    expect(seen).toEqual([]);
  });
});
