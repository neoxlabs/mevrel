/**
 * 「你手上有什么」一页 (计划 §2.1 / §6): 每家每个账号 —— 装没装 / 版本 / 能力 / 登录 / 档位 / 最近额度。
 *   只读本机, 不出网。商业版插了大脑就顺带给出套餐和角色建议; 开源版这两项是 null。
 */

import { CAPABILITIES, type CapabilityRow } from './capabilities.js';
import { readClaudeLocalUsage, WEEK_MS, type ClaudeLocalUsage } from './claudeLocalUsage.js';
import { getDirectorBrain, type BrainAccountAdvice, type BrainPlan } from './brainSlot.js';
import { detectInstall, type InstallInfo } from './detect.js';
import { latestRateLimits, readLedger } from './ledger.js';
import { detectLogin, type LoginState } from './login.js';
import type { RateLimitInfo } from './usageMeter.js';
import { DIRECTOR_VENDORS, listAccounts, type AgentAccount, type DirectorVendor } from './vendors.js';

export type AccountOverview = {
  account: AgentAccount;
  login: LoginState;
  rateLimits: RateLimitInfo | null;
  /** Claude: 本机会话记录里的 5 小时块 / 周窗口 token (A-17); 别家 null */
  localUsage?: ClaudeLocalUsage | null;
  plan: BrainPlan | null;
  advice: BrainAccountAdvice | null;
};

/** 周窗口从哪天算: 最近一次额度事件报过周窗口的重置时间, 就用 (重置时间 − 7 天); 否则滚动 7 天 */
export function weekStartOf(rl: RateLimitInfo | null, now: number): number | undefined {
  const r = rl?.secondary?.resetsAt;
  return r && r > now && r - WEEK_MS < now ? r - WEEK_MS : undefined;
}

export type VendorOverview = {
  vendor: DirectorVendor;
  install: InstallInfo;
  capabilities: CapabilityRow;
  accounts: AccountOverview[];
};

export async function directorOverview(opts: { vendors?: readonly DirectorVendor[]; env?: NodeJS.ProcessEnv; now?: number } = {}): Promise<VendorOverview[]> {
  const now = opts.now ?? Date.now();
  const ledger = readLedger({ since: now - 14 * 86_400_000, until: now });
  const vendors = opts.vendors ?? DIRECTOR_VENDORS;
  const out = await Promise.all(vendors.map(async (vendor) => {
    const install = await detectInstall(vendor, { env: opts.env });
    const accounts = await Promise.all(listAccounts(vendor, { env: opts.env }).map(async (account) => {
      const rateLimits = latestRateLimits(ledger, account.id);
      const localUsage = vendor === 'claude' && install.installed
        ? await readClaudeLocalUsage(account.configDir, { now, weekStart: weekStartOf(rateLimits, now) }).catch(() => null)
        : null;
      return { account, login: detectLogin(account, { env: opts.env }), rateLimits, localUsage };
    }));
    return { vendor, install, capabilities: CAPABILITIES[vendor], accounts };
  }));

  const brain = getDirectorBrain();
  const flat = out.flatMap((v) => v.accounts.map((a) => ({ v, a })));
  const advice = brain
    ? brain.advise(flat.map(({ v, a }) => ({
      accountId: a.account.id, vendor: v.vendor, installed: v.install.installed, login: a.login, rateLimits: a.rateLimits,
      ...(a.localUsage ? { localUsage: a.localUsage } : {}),
      recentRuns: ledger.filter((r) => r.accountId === a.account.id).map((r) => ({ at: r.at, usage: r.usage, ok: r.ok })),
    })), now)
    : [];
  return out.map((v) => ({
    ...v,
    accounts: v.accounts.map((a) => ({
      ...a,
      plan: brain ? brain.resolvePlan(a.login) : null,
      advice: advice.find((x) => x.accountId === a.account.id) ?? null,
    })),
  }));
}
