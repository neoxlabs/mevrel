/**
 * 外部 Agent 运行的落盘登记 (V-13: 更新 / 崩溃后旧的后台进程不残留)。
 *
 *   正常退出时 stopAllExternalAgentRuns 会停掉还在跑的外部成员。但这条路不总走得完:
 *   崩溃、被强杀、更新安装时退出清理超过 3 秒硬超时、或 SIGTERM 之后补刀的 SIGKILL 计时器
 *   跟着 worker 一起被拆掉 —— 外部 CLI 是自成进程组 (detached) 起的, 父进程没了它照样跑,
 *   连同它起的 dev server / watcher 一起成孤儿 (竞品 Orca 更新后内存耗尽就是这个)。
 *
 *   所以每次起外部 CLI 都记一笔 { pid, 谁起的 (Neox 进程 pid), 命令名, 开始时间 },
 *   结束就划掉; 下次启动时扫一遍: 起它的 Neox 已经不在、它自己还活着、而且命令名对得上
 *   (防 pid 被系统复用给别的进程) → 连进程组一起停。
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { neoxHome } from '@mevrel/kernel/platform/neoxHome.js';

export type LiveRun = { pid: number; owner: number; command: string; startedAt: number };

const file = () => neoxHome('director', 'live-runs.json');

function readAll(f: string): LiveRun[] {
  try {
    const v = JSON.parse(fs.readFileSync(f, 'utf8'));
    return Array.isArray(v) ? v.filter((x) => Number.isInteger(x?.pid) && Number.isInteger(x?.owner) && typeof x?.command === 'string') : [];
  } catch { return []; }
}

function writeAll(f: string, runs: LiveRun[]): void {
  try {
    fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 });
    const tmp = `${f}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(runs), { mode: 0o600 });
    fs.renameSync(tmp, f);
  } catch { /* 登记失败不影响真正的运行 */ }
}

export function recordLiveRun(run: Omit<LiveRun, 'owner' | 'startedAt'> & Partial<Pick<LiveRun, 'owner' | 'startedAt'>>, f = file()): void {
  const all = readAll(f).filter((r) => r.pid !== run.pid);
  all.push({ pid: run.pid, owner: run.owner ?? process.pid, command: run.command, startedAt: run.startedAt ?? Date.now() });
  writeAll(f, all);
}

export function forgetLiveRun(pid: number, f = file()): void {
  const all = readAll(f);
  const next = all.filter((r) => r.pid !== pid);
  if (next.length !== all.length) writeAll(f, next);
}

export type ReapDeps = {
  isAlive: (pid: number) => boolean;
  /** 进程现在的命令行 (拿不到返回 null) */
  commandOf: (pid: number) => string | null;
  /** 停掉这个进程 (连进程组) */
  kill: (pid: number) => void;
};

const defaultDeps: ReapDeps = {
  isAlive: (pid) => {
    try { process.kill(pid, 0); return true; } catch (e: any) { return e?.code === 'EPERM'; }
  },
  commandOf: (pid) => {
    if (process.platform === 'win32') return null;
    try { return execFileSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8', timeout: 3000 }).trim() || null; } catch { return null; }
  },
  kill: (pid) => {
    /* 进程组长: 发给 -pid 连孙进程一起; 不是组长就只停它自己 */
    try { process.kill(-pid, 'SIGKILL'); } catch { try { process.kill(pid, 'SIGKILL'); } catch { /* 已经没了 */ } }
  },
};

/**
 * 启动时调: 停掉上一个 (已经不在的) Neox 留下的外部 Agent 进程。返回停了几个。
 * 起它的 Neox 还活着 (同一个 home 开着两个实例) 的一律不动。
 */
export function reapOrphanRuns(f = file(), deps: ReapDeps = defaultDeps): number {
  const all = readAll(f);
  if (!all.length) return 0;
  let reaped = 0;
  const keep: LiveRun[] = [];
  for (const r of all) {
    if (r.owner === process.pid || deps.isAlive(r.owner)) { keep.push(r); continue; }
    if (!deps.isAlive(r.pid)) continue;
    const cmd = deps.commandOf(r.pid);
    /* pid 可能已被系统复用: 命令行里要有当初那个命令名才动手; 拿不到命令行就不冒险 */
    if (!cmd || !cmd.includes(path.basename(r.command))) continue;
    deps.kill(r.pid);
    reaped += 1;
  }
  writeAll(f, keep);
  return reaped;
}
