/**
 * C-22 / M-10 CLI 有新版提示 + 一键升级: npm 装的几家 (Claude Code / Codex / Kimi / CodeBuddy / OpenCode / DSH / Pi)
 *   问 npm 官方仓库 GET registry.npmjs.org/<包>/latest 拿最新版本号 (公开信息, 不带任何账号), 6 小时缓存;
 *   比本机版本新 → 列表行 / 详情页头挂「新版 x.y.z」, 点了在控制台里跑 `npm i -g <包>@latest` (用户看得见)。
 *   不是 npm 装的 (agy 走官方脚本、ZCode / WorkBuddy 桌面版自己升级) 不管。
 */
import { HUB_AGENTS } from './catalog.js';
import { neoxUa as getNeoxUserAgent } from './neoxUa.js';

export type CliUpdate = { current: string; latest: string; pkg: string; command: string };

/** catalog 里的安装命令 → npm 包名 (纯函数) */
export function npmPackageOf(installCommand: string | undefined): string | null {
  const m = /npm\s+i(?:nstall)?\s+-g\s+(@?[\w.-]+(?:\/[\w.-]+)?)/.exec(installCommand ?? '');
  return m ? m[1] : null;
}

/** a 比 b 新? 只比数字段 (2.8.1 > 2.1.1; 0.2.2-rc.5 > 0.1.5-rc.3; 预发布号比正式版小) */
export function isNewer(a: string, b: string): boolean {
  const parse = (v: string) => { const [core, pre] = v.replace(/^v/, '').split('-', 2); return { nums: core.split('.').map((x) => Number(x) || 0), pre: pre ?? null }; };
  const x = parse(a), y = parse(b);
  for (let i = 0; i < Math.max(x.nums.length, y.nums.length); i++) {
    const d = (x.nums[i] ?? 0) - (y.nums[i] ?? 0);
    if (d) return d > 0;
  }
  if (x.pre === y.pre) return false;
  if (x.pre === null) return true;
  if (y.pre === null) return false;
  return x.pre.localeCompare(y.pre, undefined, { numeric: true }) > 0;
}

const cache = new Map<string, { at: number; latest: string | null }>();
type Fetch = (url: string, init: { headers: Record<string, string>; signal?: AbortSignal }) => Promise<{ ok: boolean; json(): Promise<any> }>;

export async function latestVersion(pkg: string, f: Fetch = fetch as unknown as Fetch, now = Date.now()): Promise<string | null> {
  const c = cache.get(pkg);
  if (c && now - c.at < 6 * 3_600_000) return c.latest;
  let latest: string | null = null;
  try {
    const r = await f(`https://registry.npmjs.org/${pkg.replace('/', '%2F')}/latest`, { headers: { accept: 'application/json', 'user-agent': getNeoxUserAgent() }, signal: AbortSignal.timeout(8000) });
    if (r.ok) { const j = await r.json(); if (typeof j?.version === 'string') latest = j.version; }
  } catch { /* 连不上就不提示 */ }
  cache.set(pkg, { at: now, latest });
  return latest;
}

/** 装了的几家: 有新版的才回 */
export async function cliUpdates(installed: Array<{ id: string; version?: string }>, f?: Fetch): Promise<Record<string, CliUpdate>> {
  const out: Record<string, CliUpdate> = {};
  await Promise.all(installed.map(async (a) => {
    const def = HUB_AGENTS.find((x) => x.id === a.id);
    const pkg = npmPackageOf(def?.install.command);
    const cur = (a.version ?? '').match(/\d+\.\d+\.\d+(?:-[\w.]+)?/)?.[0];
    if (!pkg || !cur) return;
    const latest = await latestVersion(pkg, f);
    if (latest && isNewer(latest, cur)) out[a.id] = { current: cur, latest, pkg, command: `npm i -g ${pkg}@latest` };
  }));
  return out;
}
