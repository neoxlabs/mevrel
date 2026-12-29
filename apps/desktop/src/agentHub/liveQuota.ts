/**
 * 实时额度 —— 已全面关闭 Codex / Antigravity 的 CLI 实时轮询与进程拉起，
 * 避免后台高频冷启动 CLI、抢写钥匙串导致自动退出或触发官方风控。
 */

import * as os from 'node:os';
import * as path from 'node:path';
import type { RateLimitInfo, RateLimitWindow } from '../director/usageMeter.js';

export type LiveQuota =
  | { vendor: 'codex'; ok: true; rateLimits: RateLimitInfo; at: number }
  | { vendor: 'antigravity'; ok: true; tier: { id: string; name: string; upgradeUri: string | null }; buckets?: AgyBucket[]; at: number }
  | { vendor: 'codex' | 'antigravity'; ok: false; error: string; at: number };

/** H-03 列表用: 已关闭实时额度轮询，始终返回 null */
export function peekLiveQuota(_vendor: 'codex' | 'antigravity', _configDir: string): LiveQuota | null {
  return null;
}

/** app-server 的 RateLimitSnapshot (camelCase) → 我们的; resetsAt 是 unix 秒 (纯函数) */
export function parseAppServerLimits(rl: unknown, at: number): RateLimitInfo | null {
  if (!rl || typeof rl !== 'object') return null;
  const o = rl as Record<string, any>;
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const win = (w: any): RateLimitWindow | null => {
    const used = num(w?.usedPercent);
    if (used === null) return null;
    const r = num(w.resetsAt);
    const mins = num(w.windowDurationMins);
    const notStarted = used === 0 && r !== null && mins !== null && Math.abs(r * 1000 - (at + mins * 60_000)) < 5 * 60_000;
    return { usedPercent: Math.max(0, Math.min(100, used)), windowMinutes: mins, resetsAt: r === null || notStarted ? null : r * 1000 };
  };
  const primary = win(o.primary), secondary = win(o.secondary);
  const c = o.credits && typeof o.credits === 'object' ? o.credits : null;
  if (!primary && !secondary && !c) return null;
  return {
    source: 'codex-token-count', primary, secondary,
    planType: typeof o.planType === 'string' ? o.planType : null,
    limitId: typeof o.limitId === 'string' ? o.limitId : null,
    reached: typeof o.rateLimitReachedType === 'string' ? o.rateLimitReachedType : null,
    credits: c ? { hasCredits: c.hasCredits === true, unlimited: c.unlimited === true, balance: typeof c.balance === 'string' ? c.balance : null } : null,
    at,
  };
}

/** GUI 起的 Electron PATH 不全: npm 装的 codex 是 `#!/usr/bin/env node` 脚本, 要找得到 node */
export function cliEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
  const home = os.homedir();
  const dirs = [path.join(home, '.npm-global/bin'), path.join(home, '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin', path.join(home, '.volta/bin')];
  const PATH = [...(process.env.PATH ?? '').split(path.delimiter).filter(Boolean), ...dirs].filter((d, i, a) => a.indexOf(d) === i).join(path.delimiter);
  return { ...process.env, PATH, ...extra, NO_COLOR: '1' };
}

/** 禁止起进程轮询 Codex / Antigravity 额度 */

export type AgyBucket = { id: string; group: string; name: string; usedPercent: number; windowMinutes: number | null; resetsAt: number | null; /** 这组共用额度的模型 */ models?: string[] };
export function parseAgyUsage(stdout: string): { buckets: AgyBucket[]; ranTurn: boolean } | null {
  for (const line of stdout.split('\n')) {
    const t = line.trim();
    if (!t.startsWith('{')) continue;
    let j: any;
    try { j = JSON.parse(t); } catch { continue; }
    const ranTurn = (typeof j?.num_turns === 'number' && j.num_turns > 0) || (typeof j?.conversation_id === 'string' && j.conversation_id !== '');
    if (j?.status !== 'SUCCESS' || j?.command?.name !== 'usage' || !Array.isArray(j?.command?.data?.groups)) {
      if (ranTurn) return { buckets: [], ranTurn };
      continue;
    }
    const out: AgyBucket[] = [];
    for (const g of j.command.data.groups) {
      const group = typeof g?.name === 'string' ? g.name : '';
      /* 组里有哪些模型 (同组共用一个额度): description = "Models within this group: A, B" */
      const models = typeof g?.description === 'string' ? g.description.replace(/^[^:]*:\s*/, '').split(/,\s*/).map((s: string) => s.trim()).filter(Boolean) : [];
      const bs = (Array.isArray(g?.buckets) ? g.buckets : []).filter((b: any) => b && b.disabled !== true);
      for (const b of bs) {
        if (typeof b.id !== 'string' || typeof b.remaining_fraction !== 'number') continue;
        const r = Date.parse(String(b.reset_time ?? ''));
        out.push({
          id: b.id, group, name: bs.length > 1 && typeof b.name === 'string' ? `${group} · ${b.window === '5h' ? '5h' : b.window === 'weekly' ? '周' : b.name}` : group,
          usedPercent: Math.max(0, Math.min(100, Math.round((1 - b.remaining_fraction) * 100))),
          windowMinutes: b.window === 'weekly' ? 10_080 : b.window === '5h' ? 300 : null,
          /* 1970 = 还没开始计这一窗 (没用过) */
          resetsAt: Number.isFinite(r) && r > 86_400_000 ? r : null,
          ...(models.length ? { models } : {}),
        });
      }
    }
    return { buckets: out, ranTurn };
  }
  return null;
}

/** 已全面禁用 Codex / Antigravity 的实时额度拉取 */
export function liveQuota(vendor: 'codex' | 'antigravity', _configDir: string, _force = false): Promise<LiveQuota> {
  return Promise.resolve({ vendor, ok: false, error: 'disabled', at: Date.now() });
}
