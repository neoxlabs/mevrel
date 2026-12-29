import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { noteAgentWrite } from '../agentWriteLedger.js';
import { runWithChatSession } from '../../shell/chatSessionContext.js';

let tmpHome = '';
const realHome = process.env.HOME;

beforeAll(async () => {
  tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), 'neox-ckpt-home-'));
  process.env.HOME = tmpHome;
});
afterAll(async () => {
  process.env.HOME = realHome;
  await fs.rm(tmpHome, { recursive: true, force: true });
});

async function freshWorkspace(files: Record<string, string | Buffer> = {}) {
  const ws = await fs.mkdtemp(path.join(os.tmpdir(), 'neox-ckpt-ws-'));
  for (const [name, content] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(ws, name)), { recursive: true });
    await fs.writeFile(path.join(ws, name), content);
  }
  const { ShadowGitCheckpoint } = await import('../ShadowGitCheckpoint.js');
  const cp = new ShadowGitCheckpoint() as any;
  await cp.init(ws);
  const tree = (commit: string) =>
    execFileSync('git', ['--git-dir', cp.shadowGitDir, 'ls-tree', '-r', '--name-only', commit], { encoding: 'utf8' })
      .split('\n').filter(Boolean);
  const show = (commit: string, file: string) =>
    execFileSync('git', ['--git-dir', cp.shadowGitDir, 'show', `${commit}:${file}`], { encoding: 'utf8' });
  /** 跟文件工具一样: 在会话上下文里先登记, 再写 */
  const agentWrite = (sid: string, name: string, content: string | Buffer | null) =>
    runWithChatSession(sid, async () => {
      const abs = path.join(ws, name);
      await noteAgentWrite(abs);
      if (content === null) await fs.rm(abs, { recursive: true, force: true });
      else {
        await fs.mkdir(path.dirname(abs), { recursive: true });
        await fs.writeFile(abs, content);
      }
    });
  const cleanup = async () => { await cp.destroy(); await fs.rm(ws, { recursive: true, force: true }); };
  return { ws, cp, tree, show, agentWrite, cleanup };
}

describe.skipIf(process.platform === 'win32')('只记 agent 登记过的改动', () => {
  it('没登记 → 不跑 git、不进快照; 登记过的按现状提交', async () => {
    const t = await freshWorkspace({ 'a.txt': 'alpha\n' });
    await t.cp.startWatching('s1', 0);

    const statusCalls: number[] = [];
    const origStatus = t.cp.git.status.bind(t.cp.git);
    t.cp.git.status = (...args: any[]) => { statusCalls.push(Date.now()); return origStatus(...args); };

    /* 用户 / 命令在回合期间写的东西, 没人登记 */
    await fs.writeFile(path.join(t.ws, 'user.txt'), 'mine\n');
    const empty = await t.cp.createCheckpoint('Message completed', 's1');
    expect(empty.stats.total).toBe(0);

    await t.agentWrite('s1', 'a.txt', 'omega\n');
    const meta = await t.cp.createCheckpoint('Message completed', 's1');
    expect(statusCalls).toEqual([]);
    expect(meta.stats).toMatchObject({ modified: 1, total: 1 });
    expect(t.show(meta.id, 'a.txt')).toBe('omega\n');
    expect(t.tree(meta.id)).not.toContain('user.txt');
    await t.cleanup();
  }, 30_000);

  it('原样是 agent 动手前那一刻: 用户在两轮之间的手改, 回滚后还在 (08-10 那次丢数据)', async () => {
    const t = await freshWorkspace({ 'verify-a.txt': 'v0\n' });
    await t.cp.startWatching('s1', 0);
    await t.agentWrite('s1', 'verify-a.txt', 'agent-1\n');
    await t.cp.createCheckpoint('Message completed', 's1');
    await t.cp.stopWatching('s1');

    /* 两轮之间用户手写 */
    await fs.writeFile(path.join(t.ws, 'verify-a.txt'), 'alpha\n');
    const before = await t.cp.startWatching('s1', 1);
    await t.agentWrite('s1', 'verify-a.txt', 'omega\n');
    await t.cp.createCheckpoint('Message completed', 's1');
    await t.cp.stopWatching('s1');

    const r = await t.cp.rollbackSingleFile('verify-a.txt');
    expect(r.success, r.error).toBe(true);
    expect(await fs.readFile(path.join(t.ws, 'verify-a.txt'), 'utf8')).toBe('alpha\n');
    expect(before).toBeTruthy();
    await t.cleanup();
  }, 30_000);

  it('同一工作区两个会话各记各的; 一个会话收尾不带走另一个的登记', async () => {
    const t = await freshWorkspace();
    await t.cp.startWatching('A', 0);
    await t.cp.startWatching('B', 0);
    await t.agentWrite('A', 'from-a.txt', 'a\n');
    await t.agentWrite('B', 'from-b.txt', 'b\n');

    const metaA = await t.cp.createCheckpoint('Message completed', 'A');
    await t.cp.stopWatching('A');
    expect(metaA.changes.map((c: any) => c.path)).toEqual(['from-a.txt']);
    expect(t.tree(metaA.id)).not.toContain('from-b.txt');

    const metaB = await t.cp.createCheckpoint('Message completed', 'B');
    expect(metaB.changes.map((c: any) => c.path)).toEqual(['from-b.txt']);
    await t.cleanup();
  }, 30_000);

  it('整轮回滚只动登记过的路径: 用户的文件、命令产物一个字节不碰', async () => {
    const t = await freshWorkspace({ 'code.ts': 'v1\n', 'user.md': 'u1\n' });
    const base = await t.cp.startWatching('s1', 0);
    await t.agentWrite('s1', 'code.ts', 'v2\n');
    await t.agentWrite('s1', 'new.ts', 'n\n');
    await t.cp.createCheckpoint('Message completed', 's1');
    await t.cp.stopWatching('s1');

    /* 回合之后: 用户改了自己的文件, 命令生成了产物 */
    await fs.writeFile(path.join(t.ws, 'user.md'), 'u2\n');
    await fs.writeFile(path.join(t.ws, 'out.log'), 'build\n');

    const r = await t.cp.rollbackTo(base);
    expect(r.success, r.errors.join(';')).toBe(true);
    expect(await fs.readFile(path.join(t.ws, 'code.ts'), 'utf8')).toBe('v1\n');
    await expect(fs.stat(path.join(t.ws, 'new.ts'))).rejects.toThrow();
    expect(await fs.readFile(path.join(t.ws, 'user.md'), 'utf8')).toBe('u2\n');
    expect(await fs.readFile(path.join(t.ws, 'out.log'), 'utf8')).toBe('build\n');
    await t.cleanup();
  }, 30_000);
});

describe.skipIf(process.platform === 'win32')('体积 / 类型上限', () => {
  it('删整个目录: 目录下小文件可退回, 大文件不进; 登记后才长大的文件不进', async () => {
    const big = Buffer.alloc(6 * 1024 * 1024, 1);
    const t = await freshWorkspace({ 'models/small.txt': 'ok\n', 'models/weights.dat': big });
    await t.cp.startWatching('s1', 0);
    await t.agentWrite('s1', 'models', null);                 // delete_file recursive
    await t.agentWrite('s1', 'grow.dat', 'x');                // 先写 1 字节
    await fs.writeFile(path.join(t.ws, 'grow.dat'), big);     // 收尾前长到 6 MB (命令接着写)

    const meta = await t.cp.createCheckpoint('Message completed', 's1');
    const paths = meta.changes.map((c: any) => c.path).sort();
    expect(paths).toEqual(['models/small.txt']);
    expect(t.tree(meta.id)).not.toContain('grow.dat');

    const r = await t.cp.rollbackSingleFile('models/small.txt');
    expect(r.success, r.error).toBe(true);
    expect(await fs.readFile(path.join(t.ws, 'models', 'small.txt'), 'utf8')).toBe('ok\n');
    await t.cleanup();
  }, 30_000);

  it('安装包 / 模型 / 音频: 再小也不进快照', async () => {
    const t = await freshWorkspace();
    for (const f of ['tiny.dmg', 'app.apk', 'm.gguf', 'a.wav', 'x.zip']) {
      expect(t.cp.shouldIgnorePath(`dl/${f}`)).toBe(true);
    }
    expect(t.cp.shouldIgnorePath('design/logo.png')).toBe(false);
    await t.cp.startWatching('s1', 0);
    await t.agentWrite('s1', 'dl/tiny.dmg', 'dmg');
    await t.agentWrite('s1', 'dl/note.md', 'hi\n');
    const meta = await t.cp.createCheckpoint('Message completed', 's1');
    expect(meta.changes.map((c: any) => c.path)).toEqual(['dl/note.md']);
    await t.cleanup();
  }, 30_000);

  it('已经混进去的大文件 / 安装包: 超预算清理时移出跟踪, 工作区文件不动', async () => {
    const big = Buffer.alloc(6 * 1024 * 1024, 2);
    const t = await freshWorkspace({ 'legacy.dat': big });
    /* 模拟旧版本漏进来的: 绕过预算直接 add */
    await t.cp.git.raw(['add', '-f', '--', 'legacy.dat']);
    await t.cp.git.commit('Message completed');

    expect(await t.cp.untrackOversizedFiles()).toBe(1);
    expect(t.tree('HEAD')).not.toContain('legacy.dat');
    expect((await fs.stat(path.join(t.ws, 'legacy.dat'))).size).toBe(big.length);
    await t.cleanup();
  }, 30_000);
});

describe.skipIf(process.platform === 'win32')('回合起跑不拿 git 锁', () => {
  it('锁被占死时 startWatching 照样立刻返回 HEAD', async () => {
    const t = await freshWorkspace();
    const head = (await t.cp.git.raw(['rev-parse', 'HEAD'])).trim();
    t.cp.gitOperationLock = new Promise(() => {});

    const id = await Promise.race([
      t.cp.startWatching('s-maint', 0),
      new Promise((_, rej) => setTimeout(() => rej(new Error('startWatching 在等 git 锁')), 3_000)),
    ]);
    expect(id).toBe(head);

    t.cp.gitOperationLock = Promise.resolve();
    await t.cleanup();
  }, 30_000);

  it('锁被占死时登记 (存原样) 也不等锁 —— 写文件不会被快照拖住', async () => {
    const t = await freshWorkspace({ 'a.txt': 'alpha\n' });
    await t.cp.startWatching('s1', 0);
    t.cp.gitOperationLock = new Promise(() => {});
    await Promise.race([
      t.agentWrite('s1', 'a.txt', 'omega\n'),
      new Promise((_, rej) => setTimeout(() => rej(new Error('登记在等 git 锁')), 3_000)),
    ]);
    expect(t.cp.getChangeBuffer().map((c: any) => c.path)).toEqual(['a.txt']);
    t.cp.gitOperationLock = Promise.resolve();
    await t.cleanup();
  }, 30_000);
});

describe('finishMessageInBackground: 不挡这一轮, 也不挡下一轮; 回滚等它落完', () => {
  it('立刻返回; 下一轮 startMessage 不等; 回滚等收尾提交', async () => {
    const { RuntimeCheckpointService } = await import('../runtimeCheckpointService.js');
    const { CheckpointManager } = await import('../CheckpointManager.js');
    (CheckpointManager as any).isGitAvailable = async () => true;
    const order: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    const fakeManager = {
      detachTurn: (_ws: string, sid: string) => ({
        checkpoint: {
          commitDetachedTurn: async () => { order.push('finish:start'); await gate; order.push('finish:done'); return { id: 'c1' }; },
        },
        turn: { sessionId: sid },
      }),
      stopWatching: async () => {},
      startWatching: async () => { order.push('start'); return 'base'; },
      rollbackTo: async () => { order.push('rollback'); return { success: true, restored: [], errors: [] }; },
    } as any;
    const svc = new RuntimeCheckpointService(fakeManager);
    svc.setWorkspace('/tmp/ws-x');
    svc.isEnabled = () => true;

    svc.finishMessageInBackground('s1', 'Message completed');
    await svc.startMessage('s1');
    expect(order).toEqual(['finish:start', 'start']);

    let rollbackSettled = false;
    const rb = svc.rollbackToCheckpoint('c0');
    rb.then(() => { rollbackSettled = true; });
    await new Promise<void>(r => setImmediate(r));
    expect(rollbackSettled).toBe(false);

    release();
    await rb;
    expect(order).toEqual(['finish:start', 'start', 'finish:done', 'rollback']);
  });
});
