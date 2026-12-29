import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import * as fs from 'node:fs/promises';
import * as fsSync from 'node:fs';
import * as path from 'node:path';
import { shadowGitDirFor } from './ShadowGitCheckpoint.js';

const execFileP = promisify(execFile);

export interface RestoreMissingFileResult {
  success: boolean;
  /** 恢复自哪个快照 (commit) 和它的时间 (ms) */
  commit?: string;
  at?: number;
  error?: string;
}

export async function restoreMissingFileFromCheckpoint(
  workspacePath: string,
  filePath: string,
): Promise<RestoreMissingFileResult> {
  const ws = path.resolve(workspacePath);
  const abs = path.resolve(ws, filePath);
  const rel = path.relative(ws, abs);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    return { success: false, error: '文件不在这个项目里, 快照里没有它' };
  }
  if (fsSync.existsSync(abs)) {
    return { success: false, error: '文件还在, 不需要恢复' };
  }
  const gitDir = shadowGitDirFor(ws);
  if (!fsSync.existsSync(gitDir)) {
    return { success: false, error: '这个项目还没有快照' };
  }
  const relPosix = rel.split(path.sep).join('/');
  const env = { ...process.env, GIT_DIR: gitDir, GIT_WORK_TREE: ws };
  const git = (args: string[], encoding: 'utf8' | 'buffer' = 'utf8') =>
    execFileP('git', args, { cwd: ws, env, timeout: 10_000, maxBuffer: 64 << 20, encoding: encoding as any });

  let log = '';
  try {
    log = String((await git(['log', '--all', '--format=%H %ct', '-n', '200', '--', relPosix])).stdout);
  } catch (e: any) {
    return { success: false, error: `读快照失败: ${e?.message ?? e}` };
  }
  for (const line of log.split('\n')) {
    const [hash, ct] = line.trim().split(' ');
    if (!hash) continue;
    const exists = await git(['cat-file', '-e', `${hash}:${relPosix}`]).then(() => true, () => false);
    if (!exists) continue;
    try {
      const { stdout } = await git(['show', `${hash}:${relPosix}`], 'buffer');
      await fs.mkdir(path.dirname(abs), { recursive: true });
      /* wx: 写之前又冒出来了 (用户刚好切回分支) 就别覆盖 */
      await fs.writeFile(abs, stdout as unknown as Buffer, { flag: 'wx' });
      return { success: true, commit: hash, at: Number(ct) * 1000 };
    } catch (e: any) {
      return { success: false, error: e?.code === 'EEXIST' ? '文件已经回来了, 没有覆盖' : `写回失败: ${e?.message ?? e}` };
    }
  }
  return { success: false, error: '快照里没有这个文件的任何版本' };
}
