import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMemoryBindingStore } from '../bindings.js';
import { createOrchResolver, type OrchAccountHooks } from '../resolver.js';
import { findNewCodexThread, orchTerminalLaunch } from '../ipc.js';
import { readTranscript } from '../transcript.js';

/* 12-16 Orch 多账号: 会话钉账号目录, 起进程带账号环境, 记录按那个目录找 */
let dir = '';
let saved: string | undefined;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orch-acc-'));
  saved = process.env.CODEX_HOME;
  process.env.CODEX_HOME = join(dir, 'default');
  mkdirSync(process.env.CODEX_HOME, { recursive: true });
});
afterEach(() => {
  if (saved === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = saved;
  rmSync(dir, { recursive: true, force: true });
});

const rollout = (home: string, id: string, cwd = '/w') => {
  const d = new Date();
  const day = join(home, 'sessions', String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0'));
  mkdirSync(day, { recursive: true });
  writeFileSync(join(day, `rollout-x-${id}.jsonl`), `${JSON.stringify({ type: 'session_meta', payload: { id, cwd } })}\n`);
};

describe('Orch 多账号', () => {
  it('新会话钉宿主的默认账号; 之后宿主换默认账号, 老会话不跟着变', () => {
    const bindings = createMemoryBindingStore();
    let pref = join(dir, '.codex-2');
    const accounts: OrchAccountHooks = { pick: () => pref, env: (_a, d) => (d ? { CODEX_HOME: d } : {}) };
    const r = createOrchResolver({ bindings, accounts });
    expect(r.resolve('s1', { metadata: { orchAgent: 'codex' } })?.id).toBe('codex');
    expect(bindings.get('s1')?.configDir).toBe(join(dir, '.codex-2'));
    pref = join(dir, '.codex-3');
    r.resolve('s1', null);
    expect(bindings.get('s1')?.configDir).toBe(join(dir, '.codex-2'));
    /* ACP 这些不归账号管 */
    r.resolve('s2', { metadata: { orchAgent: 'kimi_code' } });
    expect(bindings.get('s2')?.configDir).toBeUndefined();
  });

  it('账号环境变了 (改了这个号的代理) → 下一轮换新进程; 没变复用', () => {
    const bindings = createMemoryBindingStore();
    let proxy = 'socks5://127.0.0.1:1';
    const r = createOrchResolver({ bindings, accounts: { pick: () => '/h/.codex-2', env: (_a, d) => ({ CODEX_HOME: d ?? '', HTTPS_PROXY: proxy }) } });
    const e1 = r.resolve('s', { metadata: { orchAgent: 'codex' } });
    expect(r.resolve('s', null)).toBe(e1);
    proxy = 'socks5://127.0.0.1:2';
    expect(r.resolve('s', null)).not.toBe(e1);
  });

  it('终端: 带账号目录和出口; 直连的变量进 unsetEnv; 线程在账号目录里就 resume 它', () => {
    const bindings = createMemoryBindingStore();
    const home2 = join(dir, '.codex-2');
    rollout(home2, 'th-1');
    const now = Date.now();
    bindings.set({ sessionId: 's', agent: 'codex', agentSessionId: 'th-1', cwd: '/w', configDir: home2, createdAt: now, updatedAt: now });
    const l = orchTerminalLaunch(bindings, 's', [], { accounts: { pick: () => undefined, env: (_a, d) => ({ CODEX_HOME: d!, HTTPS_PROXY: '' }) } })!;
    expect(l.env).toEqual({ CODEX_HOME: home2 });
    expect(l.unsetEnv).toContain('HTTPS_PROXY');
    expect(l.args.join(' ')).toContain('resume th-1');
    expect(bindings.get('s')?.agentSessionId).toBe('th-1');
  });

  it('记录 / 新线程认领都在钉的账号目录里找, 不去默认目录', () => {
    const home2 = join(dir, '.codex-2');
    rollout(home2, 'th-2');
    expect(readTranscript('codex', 'th-2', '/w', { configDir: home2 }).file).toContain('.codex-2');
    expect(readTranscript('codex', 'th-2', '/w').file).toBeNull();
    expect(findNewCodexThread('/w', Date.now() - 60_000, new Set(), home2)).toBe('th-2');
    expect(findNewCodexThread('/w', Date.now() - 60_000, new Set())).toBeNull();
  });
});
