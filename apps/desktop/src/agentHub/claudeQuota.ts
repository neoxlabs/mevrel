/**
 * H-04 Claude 额度 (纯本机只读): 账本里最近的 rate_limit 事件 + 本机会话记录估算 —— 不调 API、不碰钥匙串/登录。
 */
import * as os from 'node:os';
import * as path from 'node:path';

export async function claudeQuotaFor(configDir: string, _force = false): Promise<Record<string, unknown> | null> {
  const v = await import('../director/vendors.js');
  const account = v.listAccounts('claude').find((a) => path.resolve(a.configDir) === path.resolve(configDir.replace(/^~(?=$|\/)/, os.homedir())));
  if (!account) return null;
  const now = Date.now();
  const { readLedger, latestRateLimits } = await import('../director/ledger.js');
  const { readClaudeLocalUsage } = await import('../director/claudeLocalUsage.js');
  const { weekStartOf } = await import('../director/overview.js');
  const { detectLogin } = await import('../director/login.js');
  const { getDirectorBrain } = await import('../director/brainSlot.js');
  const rl = latestRateLimits(readLedger({ since: now - 14 * 86_400_000 }), account.id);
  const local = await readClaudeLocalUsage(account.configDir, { now, weekStart: weekStartOf(rl, now) }).catch(() => null);
  const brain = getDirectorBrain();
  const est = brain?.estimateQuota ? brain.estimateQuota(detectLogin(account), rl, local, now) : rl;
  /* 5 小时窗口的老事件过了重置时间就不作数 */
  const fresh = est && (est.source === 'claude-local-estimate' || now - est.at < 5 * 3_600_000) ? est : null;
  return {
    vendor: 'claude', ok: true, at: now,
    ...(fresh ? { rateLimits: fresh } : {}),
    local: local ? { block: local.block, weekTokens: local.weekTokens, weekStart: local.weekStart, truncated: local.truncated } : null,
  };
}
