/**
 * shell 退出标: 生产端 (真起进程的前台 shell) 和判读端 (kernel interpretResult) 必须对得上。
 * 12-12 审查发现两端脱节: 成功不标、失败标完紧贴 ━━━, 判读器全读成「未知」,
 * 用 shell 跑过的测试一次都算不上验证。单测只喂手写的 `[exit 0]`, 所以一直是绿的。
 */
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { interpretResult, TurnControl } from '../../../../../kernel/src/core/turnControl.js';
import { readShellCommandResult } from '../../../../../kernel/src/core/types/toolResult.js';
import { runForegroundShellCommand } from '../foregroundShellExecution.js';
import { filesWrittenLine } from '../shellFileChanges.js';

const services = () => {
  const pm = new EventEmitter() as any;
  pm.register = () => {}; pm.appendOutput = () => {}; pm.markCompleted = () => {};
  pm.killProcessGroup = () => {};
  return { processManager: pm, shellEnv: { getShellEnv: () => process.env } } as any;
};
const run = (command: string) => runForegroundShellCommand({
  command, workspaceRoot: process.cwd(), shellOption: true, services: services(),
  emitShellStream: () => {}, timeoutMs: 30_000,
});
/* 判读时用的命令是模型发的那条 (npm test), 真正执行的是能控制退出码的替身 */
const asTest = (output: string) =>
  interpretResult({ name: 'execute_shell', output, success: true }, JSON.stringify({ command: 'npm test' }));

describe.skipIf(process.platform === 'win32')('shell 退出标端到端', () => {
  it('测试通过 → passed; 测试失败 → failed (之前两个都是 unknown)', async () => {
    const ok = asTest(await run(`echo ' Tests  20 passed (20)'`));
    expect(ok).toMatchObject({ verify: true, disposition: 'succeeded', code: 0 });
    const bad = asTest(await run(`echo ' FAIL  a.test.ts'; exit 1`));
    expect(bad).toMatchObject({ verify: true, disposition: 'failed', code: 1 });
    const empty = asTest(await run('true'));
    expect(empty.disposition).toBe('succeeded');
  });

  it('grep 没匹配 (退出 1) 是命令成功, 不是失败', async () => {
    const out = await run(`grep zzz_never_there_zzz /dev/null`);
    expect(out).toContain('/ SUCCESS]');
    const fact = interpretResult({ name: 'execute_shell', output: out, success: true }, JSON.stringify({ command: 'grep foo src' }));
    expect(fact.disposition).toBe('succeeded');
  });

  it('shell 写过的文件让旧验证失效', async () => {
    const control = new TurnControl();
    control.observe(asTest(await run(`echo ok`)), 'test');
    expect(control.verification).toBe('passed');
    const out = (await run(`echo done`)) + filesWrittenLine(['src/a.ts']);
    const fact = interpretResult({ name: 'execute_shell', output: out, success: true }, JSON.stringify({ command: "sed -i '' s/a/b/ src/a.ts" }));
    expect(fact).toMatchObject({ mutation: true, files: ['src/a.ts'] });
    control.observe(fact, 'sed');
    expect(control.verification).toBe('stale');
    expect([...control.changed]).toEqual(['src/a.ts']);
  });

  it('没跑完 (超时 / 插话打断) 没有退出标 → 未知, stdout 里自带的 [exit 0] 不算', () => {
    expect(readShellCommandResult('Timed out after 30s.\n\nRecommended next step: ...')).toBeUndefined();
    expect(readShellCommandResult('Interrupted by user (steering): ...\n\n[exit 0]\npartial line')).toBeUndefined();
    expect(asTest('Interrupted by user (steering): ...\n\n[exit 0]\npartial').disposition).toBe('unknown');
  });

  it('`npm test 2>&1 | tail -20` 按测试框架的汇总行判 (退出码是 tail 的, 不可信)', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neox-pipe-'));
    try {
      fs.writeFileSync(path.join(dir, 'a.test.mjs'), "import test from 'node:test';\nimport assert from 'node:assert';\ntest('t', () => assert.equal(1, Number(process.env.WANT)));\n");
      const runIn = (want: number) => runForegroundShellCommand({ command: `WANT=${want} node --test 2>&1 | tail -20`, workspaceRoot: dir,
        shellOption: true, services: services(), emitShellStream: () => {}, timeoutMs: 30_000 });
      const judge = (output: string, command: string) => interpretResult({ name: 'execute_shell', output, success: true }, JSON.stringify({ command }));
      const pass = await runIn(1);
      const fail = await runIn(2);
      expect(fail).toContain('[exit 0]');   // 挂了也是 0 —— 正是要防的
      for (const command of ['npm test 2>&1 | tail -20', 'cd app && npm test 2>&1 | tail -n 40', 'npx vitest run | head -50']) {
        expect(judge(pass, command)).toMatchObject({ verify: true, disposition: 'succeeded', commandFailed: false });
        expect(judge(fail, command)).toMatchObject({ verify: true, disposition: 'failed', commandFailed: true });
      }
      expect(judge('no summary here\n[exit 0]', 'npm test | tail -5')).toMatchObject({ verify: true, disposition: 'unknown' });
      expect(judge(pass, 'npm test | grep ok').verify).toBe(false);
      expect(judge(pass, 'cd app && npm test').verify).toBe(true);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  it('stdout 是 JSON 也不会被当成工具协议', async () => {
    const out = await run(`echo '{"status":"error","success":false}'`);
    expect(interpretResult({ name: 'execute_shell', output: out, success: true }, JSON.stringify({ command: 'cat x.json' })).disposition).toBe('succeeded');
  });
});
