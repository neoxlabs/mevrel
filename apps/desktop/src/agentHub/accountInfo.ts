import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

export type Region = 'cn' | 'global';
export type Meter = { name: string; used: number; total: number; unit: 'token' | 'credit'; resetAt?: number };
export type AccountInfo = {
  loggedIn: boolean;
  region: Region | null;
  /** 订阅 / API Key */
  kind: 'subscription' | 'apiKey' | 'none';
  plan: string | null;
  planEndsAt?: number;
  meters: Meter[];
  /** 套餐 / 额度是什么时候读到的 (日志那一行的时间) */
  at?: number;
};

const readJson = (f: string): any => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return undefined; } };
const sec = (v: unknown) => (typeof v === 'number' && v > 0 ? (v < 1e12 ? v * 1000 : v) : undefined);

/** 日志里最新一条余额 (纯函数: 给日志全文) */
export function parseZcodeBalance(log: string): Pick<AccountInfo, 'plan' | 'planEndsAt' | 'meters' | 'at'> | null {
  const KEY = 'billing/balance 请求完成';
  const end = log.lastIndexOf(KEY);
  if (end < 0) return null;
  const lineStart = log.lastIndexOf('\n', end) + 1;
  const lineEnd = log.indexOf('\n', end);
  const line = log.slice(lineStart, lineEnd < 0 ? undefined : lineEnd);
  const brace = line.indexOf('{', line.indexOf(KEY));
  let j: any;
  try { j = JSON.parse(line.slice(brace)); } catch { return null; }
  const data = j?.payload?.data ?? {};
  const plans: any[] = Array.isArray(data.plans) ? data.plans : [];
  const active = plans.filter((p) => p?.status === 'active').sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0))[0] ?? plans[0];
  const balances: any[] = Array.isArray(j.balances) ? j.balances : Array.isArray(data.balances) ? data.balances : [];
  const full: any[] = Array.isArray(data.balances) ? data.balances : [];
  const ts = /^\[(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})/.exec(line)?.[1];
  return {
    plan: typeof active?.name === 'string' ? active.name : null,
    planEndsAt: sec(active?.ends_at),
    meters: balances.filter((b) => typeof b?.total_units === 'number').map((b) => {
      const f = full.find((x) => x?.entitlement_id === b.entitlement_id) ?? b;
      return { name: String(b.show_name ?? b.entitlement_id ?? ''), used: Number(b.used_units ?? 0), total: Number(b.total_units), unit: b.unit_type === 'credit' ? 'credit' as const : 'token' as const, resetAt: sec(f.period_end) };
    }),
    at: ts ? Date.parse(ts.replace(' ', 'T')) : undefined,
  };
}

export function zcodeInfo(home = os.homedir()): AccountInfo {
  const dir = path.join(home, '.zcode', 'v2');
  const s = readJson(path.join(dir, 'setting.json')) ?? {};
  const domain = typeof s.providerFamilyDomain === 'string' ? s.providerFamilyDomain : null;
  const region: Region | null = domain === 'bigmodel' ? 'cn' : domain === 'zai' ? 'global' : null;
  const conn = domain ? s.providerFamilyConnectionSelections?.[domain]?.kind : undefined;
  /* 凭据文件只看在不在 (值是加密的, 不读) */
  const loggedIn = fs.existsSync(path.join(dir, 'credentials.json'));
  let bal: ReturnType<typeof parseZcodeBalance> = null;
  try {
    const logs = fs.readdirSync(path.join(dir, 'logs')).filter((n) => n.endsWith('.log')).sort().reverse().slice(0, 3);
    for (const n of logs) { bal = parseZcodeBalance(fs.readFileSync(path.join(dir, 'logs', n), 'utf8')); if (bal) break; }
  } catch { /* 没日志 */ }
  return {
    loggedIn,
    region,
    kind: !loggedIn ? 'none' : typeof conn === 'string' && /key/i.test(conn) ? 'apiKey' : 'subscription',
    plan: bal?.plan ?? (typeof conn === 'string' && /coding-plan/.test(conn) ? 'Coding Plan' : null),
    planEndsAt: bal?.planEndsAt,
    meters: bal?.meters ?? [],
    at: bal?.at,
  };
}

export function workbuddyInfo(home = os.homedir(), env: NodeJS.ProcessEnv = process.env): AccountInfo {
  if (env.CODEBUDDY_API_KEY) return { loggedIn: true, region: 'cn', kind: 'apiKey', plan: null, meters: [] };
  const stored = (d: string) => { try { return fs.readdirSync(d).filter((n) => n.endsWith('.info')).length; } catch { return 0; } };
  const n = stored(path.join(home, '.workbuddy', 'local_storage')) + stored(path.join(home, '.codebuddy', 'local_storage'));
  return { loggedIn: n > 0, region: 'cn', kind: n > 0 ? 'subscription' : 'none', plan: n > 0 ? 'WorkBuddy' : null, meters: [] };
}

/**
 * M-07 DSH: 官方桌面客户端 (download.deepseek.com, Hangzhou DeepSeek 签名) 用 DeepSeek 账号登录;
 *   登录态在 $DSH_HOME/.credentials.yaml 的 records 下, 名字 deepseek-account-platform/default (或 /device)。
 *   只取记录名 (两个空格缩进那层的键), 值一律不读。
 */
export function credentialRecordNames(yaml: string): string[] {
  const out: string[] = [];
  let inRecords = false;
  for (const line of yaml.split('\n')) {
    if (/^records:\s*$/.test(line)) { inRecords = true; continue; }
    if (/^\S/.test(line)) { inRecords = false; continue; }
    const m = inRecords ? /^ {2}([^\s:#][^:]*):\s*$/.exec(line) : null;
    if (m) out.push(m[1].trim().replace(/^["']|["']$/g, ''));
  }
  return out;
}
export function dshInfo(home = os.homedir(), env: NodeJS.ProcessEnv = process.env): AccountInfo {
  const dir = env.DSH_HOME || path.join(home, '.dsh');
  let names: string[] = [];
  try { names = credentialRecordNames(fs.readFileSync(path.join(dir, '.credentials.yaml'), 'utf8')); } catch { /* 没有 */ }
  const loggedIn = names.some((n) => n.startsWith('deepseek-account-platform/'));
  return { loggedIn, region: null, kind: loggedIn ? 'subscription' : 'none', plan: loggedIn ? 'DeepSeek 账号' : null, meters: [] };
}

export const regionLabel =(r: Region | null, zh = true) => (r === 'cn' ? (zh ? '国内' : 'China') : r === 'global' ? (zh ? '海外' : 'Global') : null);
