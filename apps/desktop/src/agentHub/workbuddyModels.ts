/**
 * C-17 WorkBuddy 能用哪些模型: CodeBuddy CLI 自己在 --help 的 --model 那行列出来 (跟账号 / 版本走),
 *   比写死的清单准。第一次要的时候后台跑一次 `codebuddy --help` (不联网, 不花额度), 记 6 小时;
 *   没跑完之前先回空 (调用方会补上常用的)。
 */
import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/** 纯函数: 从 --help 里取「Currently supported: (a, b, c)」 */
export function parseCodebuddyModels(help: string): string[] {
  const line = help.split('\n').find((l) => /--model\b/.test(l) && /supported/i.test(l));
  const m = line ? /supported:\s*\(([^)]*)\)/i.exec(line) : null;
  if (!m) return [];
  return m[1].split(',').map((s) => s.trim()).filter((s) => /^[\w.:-]{2,60}$/.test(s));
}

let cache: { at: number; models: string[] } | null = null;
let inflight = false;
const TTL = 6 * 60 * 60_000;

/* 桌面端起的进程 PATH 不一定带 npm 全局目录: 先找常见安装位置 */
function findBin(): string {
  const home = os.homedir();
  for (const p of [path.join(home, '.npm-global/bin/codebuddy'), '/opt/homebrew/bin/codebuddy', '/usr/local/bin/codebuddy']) if (fs.existsSync(p)) return p;
  return 'codebuddy';
}

export function workbuddyModels(bin = findBin()): string[] {
  if ((!cache || Date.now() - cache.at > TTL) && !inflight) {
    inflight = true;
    execFile(bin, ['--help'], { timeout: 8000, env: { ...process.env, NO_COLOR: '1' } }, (_err, stdout) => {
      inflight = false;
      const models = parseCodebuddyModels(String(stdout ?? ''));
      cache = { at: Date.now(), models: models.length ? models : cache?.models ?? [] };
    });
  }
  return cache?.models ?? [];
}
