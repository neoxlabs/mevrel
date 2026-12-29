/**
 * V-14 大仓检查点: 10 万文件的工作区里, 一轮改几个文件的检查点 < 5s, 不留临时目录。
 *
 *   造 10 万个文件要十几秒, 平时不跑: NEOX_PERF=1 npx vitest run checkpointLargeRepo.perf
 *   HOME 指到临时目录, 影子仓库不落用户的 ~/.neox。
 */
import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const RUN = process.env.NEOX_PERF === '1';
const FILES = Number(process.env.NEOX_PERF_FILES || 100_000);

describe.skipIf(!RUN)('大仓检查点 (V-14)', () => {
  it(`${FILES} 个文件的工作区: 初始化 + 一轮检查点 < 5s, 不留临时目录`, async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nx-bigrepo-'));
    const home = path.join(root, 'home');
    const ws = path.join(root, 'ws');
    fs.mkdirSync(home);
    for (let d = 0; d < FILES / 1000; d++) {
      const dir = path.join(ws, `pkg${d}`, 'src');
      fs.mkdirSync(dir, { recursive: true });
      for (let f = 0; f < 1000; f++) fs.writeFileSync(path.join(dir, `f${f}.ts`), `export const v${f} = ${f};\n`);
    }
    const oldHome = process.env.HOME;
    process.env.HOME = home;
    const tmpBefore = new Set(fs.readdirSync(os.tmpdir()));
    try {
      const { ShadowGitCheckpoint } = await import('../ShadowGitCheckpoint.js');
      const { noteAgentWrite } = await import('../agentWriteLedger.js');
      const cp = new ShadowGitCheckpoint();

      const t0 = Date.now();
      await cp.init(ws);
      await cp.startWatching('s1', 0);
      const tInit = Date.now() - t0;

      const touched = ['pkg0/src/f1.ts', 'pkg50/src/f2.ts', `pkg${FILES / 1000 - 1}/src/new.ts`];
      for (const rel of touched) {
        const abs = path.join(ws, rel);
        await noteAgentWrite(abs);
        fs.writeFileSync(abs, '// changed by agent\n');
      }
      const t1 = Date.now();
      const meta = await cp.createCheckpoint('turn done', 's1');
      const tCommit = Date.now() - t1;

      // eslint-disable-next-line no-console
      console.log(`[V-14] files=${FILES} init+start=${tInit}ms checkpoint=${tCommit}ms changes=${meta.stats.total}`);
      expect(meta.stats.total).toBe(3);
      expect(tInit + tCommit).toBeLessThan(5_000);

      const leaked = fs.readdirSync(os.tmpdir()).filter((n) => !tmpBefore.has(n) && /neox|cdundo|checkpoint/i.test(n));
      expect(leaked).toEqual([]);
      expect(fs.existsSync(path.join(ws, '.cdundo'))).toBe(false);
      await cp.destroy();
    } finally {
      process.env.HOME = oldHome;
      fs.rmSync(root, { recursive: true, force: true });
    }
  }, 180_000);
});
