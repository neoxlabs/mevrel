/**
 * 终端卡片拿工具结果兜底时, 不许把给 harness 的退出标 / 改动文件行当成终端输出显示出来。
 * 输入用真起进程的前台 shell 产出的原文, 不手写格式。
 */
import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import { splitShellResultTail } from '../shellResultTail';
import { extractRawStdoutFromShellResult } from '../../renderer/pages/workspace/hooks/useStreamHandler';
import { runForegroundShellCommand } from '../../../../../../packages/core/src/tools/shell/foregroundShellExecution.js';

const run = (command: string) => {
  const pm = new EventEmitter() as any;
  pm.register = () => {}; pm.appendOutput = () => {}; pm.markCompleted = () => {}; pm.killProcessGroup = () => {};
  return runForegroundShellCommand({
    command, workspaceRoot: process.cwd(), shellOption: true, emitShellStream: () => {}, timeoutMs: 30_000,
    services: { processManager: pm, shellEnv: { getShellEnv: () => process.env } } as any,
  });
};

describe.skipIf(process.platform === 'win32')('shell 结果尾标', () => {
  it('剥掉退出标、提示行和改动文件行, 只留终端输出', async () => {
    expect(splitShellResultTail(await run('echo hello'))).toEqual({ body: 'hello', exitCode: 0 });
    expect(splitShellResultTail(await run('echo oops; exit 3'))).toEqual({ body: 'oops', exitCode: 3 });
    expect(splitShellResultTail(await run('true'))).toEqual({ body: '', exitCode: 0 });
    const grep = splitShellResultTail(await run('grep zzz_never_zzz /dev/null'));
    expect(grep.exitCode).toBe(1);
    expect(grep.body).not.toMatch(/\[exit|\[hint\]/);
    const written = (await run('echo built')) + '\n[files written] ["src/a.ts"]';
    expect(splitShellResultTail(written)).toEqual({ body: 'built', exitCode: 0 });
    expect(extractRawStdoutFromShellResult(written)).toBe('built');
  });

  it('没有退出标的输出原样保留', () => {
    expect(splitShellResultTail('Timed out after 30s.')).toEqual({ body: 'Timed out after 30s.' });
    expect(splitShellResultTail('[exit 0]\nmore stdout')).toEqual({ body: '[exit 0]\nmore stdout' });
  });
});
