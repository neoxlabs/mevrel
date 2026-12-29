import { describe, expect, it, afterAll, beforeAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { ShadowGitCheckpoint } from '../checkpoint/ShadowGitCheckpoint.js';
import { noteAgentWrite } from '../checkpoint/agentWriteLedger.js';
import { runWithChatSession } from '../shell/chatSessionContext.js';

describe.skipIf(process.platform === 'win32')('checkpoint volume budget (real shadow git)', () => {
  const workspaces: string[] = [];
  /* 快照仓建在 ~/.neox/checkpoints 下 —— 指到临时 HOME, 不往用户真实目录里留测试仓 */
  const realHome = process.env.HOME;
  let tmpHome = '';

  beforeAll(async () => {
    tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), 'neox-volbudget-home-'));
    process.env.HOME = tmpHome;
  });

  afterAll(async () => {
    process.env.HOME = realHome;
    for (const ws of [...workspaces, tmpHome]) {
      await fs.rm(ws, { recursive: true, force: true }).catch(() => {});
    }
  });

  it('未登记的文件 (再小也) 不进快照; 登记过的 >5 MB 文件也不进; 起跑不提交任何东西', async () => {
    const ws = await fs.mkdtemp(path.join(os.tmpdir(), 'neox-volbudget-'));
    workspaces.push(ws);
    await fs.writeFile(path.join(ws, 'user-notes.txt'), 'mine\n');          // 用户自己的, 没人登记
    await fs.writeFile(path.join(ws, 'downloaded.dat'), Buffer.alloc(6 * 1024 * 1024, 7));

    const cp = new ShadowGitCheckpoint() as any;
    await cp.init(ws);
    const head0 = execFileSync('git', ['--git-dir', cp.shadowGitDir, 'rev-parse', 'HEAD'], { encoding: 'utf-8' }).trim();

    await cp.startWatching('s1', 0);
    expect(execFileSync('git', ['--git-dir', cp.shadowGitDir, 'rev-parse', 'HEAD'], { encoding: 'utf-8' }).trim()).toBe(head0);

    await runWithChatSession('s1', async () => {
      await noteAgentWrite(path.join(ws, 'a.txt'));
      await fs.writeFile(path.join(ws, 'a.txt'), 'alpha\n');
      await noteAgentWrite(path.join(ws, 'big.dat'));
      await fs.writeFile(path.join(ws, 'big.dat'), Buffer.alloc(6 * 1024 * 1024, 9));
    });

    const meta = await cp.createCheckpoint('Message completed', 's1');
    const tree = execFileSync('git', ['--git-dir', cp.shadowGitDir, 'ls-tree', '-r', '--name-only', meta.id], { encoding: 'utf-8' });
    expect(tree).toContain('a.txt');
    expect(tree).not.toContain('big.dat');
    expect(tree).not.toContain('user-notes.txt');
    expect(tree).not.toContain('downloaded.dat');

    await cp.destroy().catch(() => {});
  }, 60_000);
});
