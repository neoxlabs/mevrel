/**
 * 装没装、装在哪、什么版本 (A-01 / A-24)
 *
 *   GUI 进程的 PATH 常常不全 (Finder 启动的 Electron 拿不到 .zshrc 里加的 ~/.npm-global/bin),
 *   所以 PATH 找不到还要按各家的常见安装位置挨个看: npm 全局 / Homebrew / 随 App 自带 / 自己的安装脚本目录。
 *   找到的路径标上来源 (界面写「npm 全局」「Codex App 自带」), 用户升级时知道该去哪升。
 *
 *   只跑 `<cli> --version`, 不跑别的子命令 —— 有的子命令 (agy models) 会联网问账号。
 */

import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { versionGate, type VersionGate } from './capabilities.js';
import type { DirectorVendor } from './vendors.js';

export type InstallSource = 'npm-global' | 'brew' | 'bundled' | 'installer' | 'path';

export type InstallInfo = {
  vendor: DirectorVendor;
  installed: boolean;
  /** 实际要起的可执行文件 */
  path?: string;
  source?: InstallSource;
  /** `--version` 的第一行 */
  versionText?: string;
  gate: VersionGate;
  /** 没装 / 起不来时的一句话 */
  reason?: string;
};

type Candidate = { path: string; source: InstallSource };

/** 各家的命令名 + PATH 之外要看的位置 (~ 开头相对 home) */
export const INSTALL_CANDIDATES: Readonly<Record<DirectorVendor, { command: string; paths: readonly Candidate[] }>> = {
  codex: {
    command: 'codex',
    paths: [
      { path: '~/.npm-global/bin/codex', source: 'npm-global' },
      { path: '/opt/homebrew/bin/codex', source: 'brew' },
      { path: '/usr/local/bin/codex', source: 'brew' },
      /* Codex 桌面 App 自带的命令行 (2026-11 本机: Resources/codex-cli/bin/codex) */
      { path: '/Applications/Codex.app/Contents/Resources/codex-cli/bin/codex', source: 'bundled' },
      { path: '~/Applications/Codex.app/Contents/Resources/codex-cli/bin/codex', source: 'bundled' },
      { path: '/Applications/Codex.app/Contents/Resources/codex', source: 'bundled' },
    ],
  },
  antigravity: {
    command: 'agy',
    paths: [
      /* 官方安装脚本装在这 (2026-11 本机 1.5.10, 旁边有 agy.version.json); 下面 5 个是 Hub 目录里原有的位置 */
      { path: '~/.gemini/bin/agy', source: 'installer' },
      { path: '~/.local/bin/agy', source: 'installer' },
      { path: '~/.antigravity/bin/agy', source: 'installer' },
      { path: '~/.gemini/antigravity-cli/bin/agy', source: 'installer' },
      { path: '/opt/homebrew/bin/agy', source: 'brew' },
      { path: '/usr/local/bin/agy', source: 'brew' },
    ],
  },
  claude: {
    command: 'claude',
    paths: [
      { path: '~/.npm-global/bin/claude', source: 'npm-global' },
      { path: '~/.claude/local/claude', source: 'installer' },
      { path: '~/.local/bin/claude', source: 'installer' },
      { path: '/opt/homebrew/bin/claude', source: 'brew' },
      { path: '/usr/local/bin/claude', source: 'brew' },
    ],
  },
  opencode: {
    command: 'opencode',
    paths: [
      { path: '~/.opencode/bin/opencode', source: 'installer' },
      { path: '~/.npm-global/bin/opencode', source: 'npm-global' },
      { path: '/opt/homebrew/bin/opencode', source: 'brew' },
      { path: '/usr/local/bin/opencode', source: 'brew' },
    ],
  },
  pi: {
    command: 'pi',
    paths: [
      { path: '~/.npm-global/bin/pi', source: 'npm-global' },
      { path: '/opt/homebrew/bin/pi', source: 'brew' },
      { path: '/usr/local/bin/pi', source: 'brew' },
    ],
  },
  kimi: {
    command: 'kimi',
    paths: [
      { path: '~/.npm-global/bin/kimi', source: 'npm-global' },
      { path: '~/.local/bin/kimi', source: 'installer' },
      { path: '/opt/homebrew/bin/kimi', source: 'brew' },
      { path: '/usr/local/bin/kimi', source: 'brew' },
    ],
  },
  cline: {
    command: 'cline',
    paths: [
      { path: '~/.npm-global/bin/cline', source: 'npm-global' },
      { path: '/opt/homebrew/bin/cline', source: 'brew' },
      { path: '/usr/local/bin/cline', source: 'brew' },
    ],
  },
  droid: {
    command: 'droid',
    paths: [
      { path: '~/.local/bin/droid', source: 'installer' },
      { path: '/opt/homebrew/bin/droid', source: 'brew' },
      { path: '/usr/local/bin/droid', source: 'brew' },
    ],
  },
};

const expand = (p: string, home: string) => (p.startsWith('~/') ? path.join(home, p.slice(2)) : p);

function isExecutable(p: string): boolean {
  try { fs.accessSync(p, fs.constants.X_OK); return fs.statSync(p).isFile(); } catch { return false; }
}

/** 从路径猜来源 (PATH 上找到的也标出是 npm 全局还是 brew) */
export function classifyInstallPath(p: string, home = os.homedir()): InstallSource {
  if (/\.app\/Contents\//.test(p)) return 'bundled';
  if (p.startsWith(path.join(home, '.npm-global')) || /\/lib\/node_modules\//.test(p) || /\/\.nvm\/versions\/node\//.test(p)) return 'npm-global';
  if (/^\/opt\/homebrew\/|^\/usr\/local\/(bin|Cellar|opt)\//.test(p)) return 'brew';
  if (p.startsWith(home)) return 'installer';
  return 'path';
}

/** 先 PATH, 再常见位置; 返回第一个存在且可执行的 */
export function findInstall(
  vendor: DirectorVendor,
  opts: { env?: NodeJS.ProcessEnv; home?: string; exists?: (p: string) => boolean } = {},
): Candidate | null {
  const home = opts.home ?? os.homedir();
  const exists = opts.exists ?? isExecutable;
  const spec = INSTALL_CANDIDATES[vendor];
  for (const dir of (opts.env?.PATH ?? process.env.PATH ?? '').split(path.delimiter)) {
    if (!dir) continue;
    const full = path.join(dir, spec.command);
    if (exists(full)) return { path: full, source: classifyInstallPath(full, home) };
  }
  for (const c of spec.paths) {
    const full = expand(c.path, home);
    if (exists(full)) return { path: full, source: c.source };
  }
  return null;
}

export type VersionRunner = (file: string, env: NodeJS.ProcessEnv) => Promise<{ ok: boolean; out: string }>;

const defaultVersionRunner: VersionRunner = (file, env) => new Promise((resolve) => {
  execFile(file, ['--version'], { env, timeout: 8000, encoding: 'utf8', maxBuffer: 64 * 1024 }, (err, stdout, stderr) => {
    resolve({ ok: !err, out: `${stdout ?? ''}${stderr ?? ''}` });
  });
});

/**
 * 探测一家: 找到可执行文件 → `--version` → 过版本闸。
 *   node 脚本类 CLI 的 shebang 要 PATH 上有 node —— 调用方传进来的 env 应该是派活时用的那份 (登录 shell 的)。
 */
export async function detectInstall(
  vendor: DirectorVendor,
  opts: { env?: NodeJS.ProcessEnv; home?: string; exists?: (p: string) => boolean; runVersion?: VersionRunner } = {},
): Promise<InstallInfo> {
  const env = opts.env ?? process.env;
  const found = findInstall(vendor, { ...opts, env });
  if (!found) {
    return { vendor, installed: false, gate: { ok: true }, reason: `没找到 ${INSTALL_CANDIDATES[vendor].command} 命令行` };
  }
  const r = await (opts.runVersion ?? defaultVersionRunner)(found.path, env);
  const versionText = r.out.trim().split('\n')[0]?.slice(0, 120) || undefined;
  if (!r.ok || !versionText) {
    return { vendor, installed: false, path: found.path, source: found.source, versionText, gate: { ok: true }, reason: `${found.path} 起不来（--version 没有正常返回）` };
  }
  const gate = versionGate(vendor, versionText);
  return { vendor, installed: true, path: found.path, source: found.source, versionText, gate, ...(gate.ok ? {} : { reason: gate.message }) };
}
