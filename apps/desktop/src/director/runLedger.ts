
import * as crypto from 'node:crypto';
import { cliLogger } from '@mevrel/kernel/platform/cliLogger.js';
import { readCodexRolloutUsage } from './codexRollout.js';
import { appendLedger, type LedgerRecord } from './ledger.js';
import { createUsageMeter } from './usageMeter.js';
import { startRecorder } from './recorder.js';
import { accountId, CONFIG_DIR_ENV, defaultConfigDir, vendorOfAgentId } from './vendors.js';

export type RunLedgerHandle = {
  onRawLine(line: string, at?: number): void;
  finish(result: { ok: boolean; error?: string; formatChanged?: boolean; cliVersion?: string }): LedgerRecord | null;
};

export function startRunLedger(opts: {
  agentId: string;
  streamFormat: string;
  /** 派活定义里点名的环境变量 (hostEnv) —— 账号目录可能在这 */
  hostEnv?: Record<string, string>;
  meta?: LedgerRecord['meta'];
  /** G-06 哪个会话派的 / 派了什么 */
  sessionId?: string;
  task?: string;
  startedAt?: number;
  /** 测试用: 不写盘 */
  write?: (rec: LedgerRecord) => void;
  env?: NodeJS.ProcessEnv;
}): RunLedgerHandle {
  const startedAt = opts.startedAt ?? Date.now();
  const meter = createUsageMeter(opts.streamFormat, startedAt);
  const vendor = vendorOfAgentId(opts.agentId) ?? null;
  const envKey = vendor ? CONFIG_DIR_ENV[vendor] : undefined;
  const env = { ...(opts.env ?? process.env), ...(opts.hostEnv ?? {}) };
  const configDir = vendor ? (envKey && env[envKey] ? defaultConfigDir(vendor, { [envKey]: env[envKey] }) : defaultConfigDir(vendor, {})) : null;
  let done = false;
  /* M-03: 打开录像时顺手把原始行 (抹过密钥) 录下来, 测试里不录 */
  const recorder = opts.write ? null : startRecorder(opts.agentId, opts.streamFormat);
  return {
    onRawLine(line, at = Date.now()) {
      try { meter.feed(line, at); } catch { /* 记账出错不能影响读输出 */ }
      try { recorder?.onRawLine(line); } catch { /* 录像失败不影响 */ }
    },
    finish(result) {
      if (done) return null;
      done = true;
      try { recorder?.close({ ok: result.ok, cliVersion: result.cliVersion }); } catch { /* ignore */ }
      try {
        const endedAt = Date.now();
        if (vendor === 'codex' && configDir && meter.resumeId) {
          const r = readCodexRolloutUsage(configDir, meter.resumeId, startedAt);
          if (r) {
            meter.setRateLimits(r.rateLimits);
            /* 会话日志的累计跟 exec 的 turn.completed 是同一个数; exec 没给 (中途被停) 时用日志的 */
            const fromExec = meter.finish(endedAt);
            if (fromExec.input === null && r.totals) meter.setTotals(r.totals);
            if (r.model) meter.setTotals({ model: r.model });
          }
        }
        const usage = meter.finish(endedAt);
        const rec: LedgerRecord = {
          v: 1,
          id: `${startedAt.toString(36)}-${crypto.randomBytes(4).toString('hex')}`,
          at: startedAt, endedAt,
          agentId: opts.agentId, vendor,
          accountId: vendor && configDir ? accountId(vendor, configDir) : null,
          cliVersion: result.cliVersion ?? null,
          ok: result.ok,
          error: result.ok ? null : (result.error ?? null),
          ...(result.formatChanged ? { formatChanged: true } : {}),
          ...(opts.meta && Object.keys(opts.meta).length ? { meta: opts.meta } : {}),
          ...(opts.sessionId ? { sessionId: opts.sessionId } : {}),
          ...(opts.task ? { task: opts.task.replace(/\s+/g, ' ').trim().slice(0, 80) } : {}),
          usage: { ...usage, model: usage.model ?? opts.meta?.model ?? null },
        };
        (opts.write ?? ((r) => { appendLedger(r); }))(rec);
        return rec;
      } catch (err: any) {
        cliLogger.warn('DIRECTOR', `run ledger failed: ${err?.message ?? err}`);
        return null;
      }
    },
  };
}
