import { spawn as nodeSpawn } from 'node:child_process';
import { isNewer } from './cliUpdate.js';

export type UpgradeFailure = 'permission' | 'network' | 'busy' | 'npm-missing' | 'version-unchanged' | 'exit';
export type UpgradeResult =
  | { ok: true; id: string; from: string; to: string }
  | { ok: false; id: string; from: string; reason: UpgradeFailure; message: string; manual: string; tail: string[] };

/** npm 的报错 → 一句人话 + 手动命令 (纯函数, 有单测) */
export function classifyUpgradeError(output: string, command: string): { reason: UpgradeFailure; message: string; manual: string } {
  const o = output;
  if (/EACCES|permission denied|EPERM/i.test(o)) {
    return { reason: 'permission', message: '没有权限写 npm 的全局目录', manual: `sudo ${command}` };
  }
  if (/ENOTFOUND|ETIMEDOUT|ECONNRESET|ECONNREFUSED|EAI_AGAIN|network|socket hang up|fetch failed/i.test(o)) {
    return { reason: 'network', message: '连不上 npm 仓库, 检查网络或代理后再试', manual: command };
  }
  if (/EBUSY|ETXTBSY|resource busy|text file busy/i.test(o)) {
    return { reason: 'busy', message: '文件正被占用 —— 先关掉正在跑的会话再升级', manual: command };
  }
  return { reason: 'exit', message: '升级没有完成', manual: command };
}

type Spawned = { stdout?: NodeJS.ReadableStream | null; stderr?: NodeJS.ReadableStream | null; on(ev: 'close', cb: (code: number | null) => void): unknown; on(ev: 'error', cb: (e: Error) => void): unknown; kill(sig?: string): unknown };
export type UpgradeDeps = {
  spawn?: (file: string, args: string[], opts: { env: NodeJS.ProcessEnv }) => Spawned;
  /** 找 npm (用跟派活一样的 PATH) */
  npmPath: () => string | null;
  env: () => NodeJS.ProcessEnv;
  /** 升完重新探版本 (要绕过探测缓存) */
  probeVersion: () => Promise<string | null>;
  onLine?: (line: string) => void;
  timeoutMs?: number;
};

export async function runCliUpgrade(
  u: { id: string; current: string; latest: string; pkg: string; command: string },
  deps: UpgradeDeps,
): Promise<UpgradeResult> {
  const npm = deps.npmPath();
  if (!npm) return { ok: false, id: u.id, from: u.current, reason: 'npm-missing', message: '这台机器上找不到 npm', manual: u.command, tail: [] };
  const spawn = deps.spawn ?? ((f, a, o) => nodeSpawn(f, a, { env: o.env, stdio: ['ignore', 'pipe', 'pipe'] }) as unknown as Spawned);
  const tail: string[] = [];
  let all = '';
  const code = await new Promise<number | null>((resolve) => {
    let child: Spawned;
    try { child = spawn(npm, ['i', '-g', `${u.pkg}@latest`, '--no-fund', '--no-audit'], { env: deps.env() }); } catch (e) { all += String(e); resolve(-1); return; }
    const timer = setTimeout(() => { all += '\nETIMEDOUT (升级超过时限)'; try { child.kill('SIGTERM'); } catch { /* gone */ } }, deps.timeoutMs ?? 5 * 60_000);
    const feed = (b: Buffer) => {
      const s = b.toString(); all += s;
      for (const line of s.split(/\r?\n/)) { const t = line.trim(); if (!t) continue; tail.push(t); if (tail.length > 12) tail.shift(); deps.onLine?.(t); }
    };
    child.stdout?.on('data', feed);
    child.stderr?.on('data', feed);
    child.on('error', (e) => { clearTimeout(timer); all += `\n${e.message}`; resolve(-1); });
    child.on('close', (c) => { clearTimeout(timer); resolve(c); });
  });
  if (code !== 0) {
    const c = classifyUpgradeError(all, u.command);
    return { ok: false, id: u.id, from: u.current, ...c, tail };
  }
  const now = await deps.probeVersion().catch(() => null);
  const v = now?.match(/\d+\.\d+\.\d+(?:-[\w.]+)?/)?.[0] ?? null;
  if (!v || (v !== u.latest && !isNewer(v, u.current))) {
    return { ok: false, id: u.id, from: u.current, reason: 'version-unchanged', message: v ? `npm 装完了, 但这里跑的还是 ${v} —— PATH 上可能有另一份` : '装完后读不到版本号', manual: u.command, tail };
  }
  return { ok: true, id: u.id, from: u.current, to: v };
}
