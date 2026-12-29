import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { dshInfo, workbuddyInfo, zcodeInfo, type Meter, type Region } from './accountInfo.js';
import { hubAgentSettings } from './settings.js';
import { kimiLoggedIn } from './kimiQuota.js';
import { kimiProfile, opencodeDirs, opencodeProfile, parseJsonc, piProfile, tomlTables } from './agentProfile.js';

export type AuthMode = {
  id: string;
  kind: 'account' | 'apiKey';
  /** 「DeepSeek 官方账号」「a6api.vip」 */
  label: string;
  detail?: string;
  loggedIn: boolean;
  /** 派活 (Neox 调它) 时用的是这一种 */
  dispatch: boolean;
  /** 在哪用: client = 桌面客户端 / cli = 命令行 / both */
  where: 'client' | 'cli' | 'both';
  region?: Region;
  plan?: string;
  planEndsAt?: number;
  /** 额度条: 用了多少 / 总共 (有上限的) */
  meters: Meter[];
  /** 只知道用了多少 (没公开上限): 5 小时 / 7 天 */
  spent?: Array<{ label: string; value: number; unit: 'credit' | 'token' }>;
  /** 官方报的百分比额度 (WorkBuddy quota.percent) */
  percent?: { label: string; used: number; resetAt?: number };
  /** C-13 WorkBuddy 每日签到: 客户端日志里最近一次 fetchCheckinStatus (今天签没签 / 能领多少 / 连签几天) */
  checkin?: { checkedIn: boolean; credit: number; streak: number; at: number };
  /** 官网用量 / 充值页 */
  site?: string;
  at?: number;
};

const hostOf = (u: unknown) => { try { return new URL(String(u)).host; } catch { return ''; } };
/** C-14 Key 卡的「后台 ↗」: 名字本来就是域名 (a6api.vip / api.deepseek.com) 才给; 官方 API 指到各家控制台 */
const CONSOLE: Record<string, string> = {
  'api.deepseek.com': 'https://platform.deepseek.com/usage', 'api.moonshot.cn': 'https://platform.moonshot.cn/console', 'api.moonshot.ai': 'https://platform.moonshot.ai/console',
  'openrouter.ai': 'https://openrouter.ai/activity', 'api.openai.com': 'https://platform.openai.com/usage', 'api.anthropic.com': 'https://console.anthropic.com/settings/usage',
};
function siteOf(label: string | undefined): string | undefined {
  if (!label || !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(label)) return undefined;
  return CONSOLE[label.toLowerCase()] ?? `https://${label.replace(/^api\./, '')}`;
}

export type WbCall = { at: number; credit: number; percent?: number; resetAt?: number; model?: string };
export function parseWorkbuddyQuotaLine(line: string): WbCall | null {
  if (!line.includes('"rawUsage"')) return null;
  let j: any;
  try { j = JSON.parse(line); } catch { return null; }
  const r = j?.providerData?.rawUsage;
  const at = typeof j?.timestamp === 'number' ? j.timestamp : Date.parse(String(j?.timestamp ?? ''));
  if (!r || !Number.isFinite(at)) return null;
  const q = r.quota ?? {};
  const reset = Number(q.reset_at);
  return {
    at, credit: typeof r.credit === 'number' ? r.credit : 0,
    ...(typeof q.percent === 'number' ? { percent: q.percent } : {}),
    ...(Number.isFinite(reset) && reset > 0 ? { resetAt: reset < 1e12 ? reset * 1000 : reset } : {}),
    ...(typeof q.model === 'string' ? { model: q.model } : {}),
  };
}
export function workbuddyQuota(dirs: string[], now = Date.now()): { spent5h: number; spent7d: number; last: WbCall | null } {
  const files: Array<{ f: string; m: number }> = [];
  const walk = (d: string, depth: number) => {
    let ents: fs.Dirent[] = [];
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (depth > 0) walk(p, depth - 1); continue; }
      if (!e.name.endsWith('.jsonl')) continue;
      try { const m = fs.statSync(p).mtimeMs; if (now - m < 8 * 86_400_000) files.push({ f: p, m }); } catch { /* */ }
    }
  };
  for (const d of dirs) walk(d, 3);
  let spent5h = 0, spent7d = 0;
  let last: WbCall | null = null;
  for (const { f } of files) {
    let text = '';
    try { text = fs.readFileSync(f, 'utf8'); } catch { continue; }
    for (const l of text.split('\n')) {
      const c = l ? parseWorkbuddyQuotaLine(l) : null;
      if (!c) continue;
      if (now - c.at < 5 * 3_600_000) spent5h += c.credit;
      if (now - c.at < 7 * 86_400_000) spent7d += c.credit;
      if (!last || c.at > last.at) last = c;
    }
  }
  return { spent5h: Math.round(spent5h * 100) / 100, spent7d: Math.round(spent7d * 100) / 100, last };
}

/**
 * C-13 WorkBuddy 每日签到状态: 客户端自己在 logs/main.log 记「[Checkin] fetchCheckinStatus success {today_checked_in, today_credit, streak_days}」。
 *   只读日志尾巴 (最多 2MB), 取最后一条; 不是今天的不算 (按本地日期)。
 */
export function parseWorkbuddyCheckin(text: string, now = Date.now()): { checkedIn: boolean; credit: number; streak: number; at: number } | null {
  let last: { checkedIn: boolean; credit: number; streak: number; at: number } | null = null;
  for (const line of text.split('\n')) {
    if (!line.includes('fetchCheckinStatus success')) continue;
    try {
      const j = JSON.parse(line);
      const d = (j?.message ?? []).find((x: unknown) => x && typeof x === 'object');
      const at = Date.parse(String(j?.timestamp ?? ''));
      if (!d || !Number.isFinite(at)) continue;
      last = { checkedIn: d.today_checked_in === true, credit: Number(d.today_credit) || 0, streak: Number(d.streak_days) || 0, at };
    } catch { /* 坏行跳过 */ }
  }
  if (!last) return null;
  const day = (t: number) => new Date(t).toDateString();
  return day(last.at) === day(now) ? last : null;
}
function workbuddyCheckin(home: string) {
  const f = path.join(home, '.workbuddy', 'logs', 'main.log');
  try {
    const st = fs.statSync(f);
    const fd = fs.openSync(f, 'r');
    const len = Math.min(st.size, 2 * 1024 * 1024);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, st.size - len);
    fs.closeSync(fd);
    return parseWorkbuddyCheckin(buf.toString('utf8'));
  } catch { return null; }
}

/**
 * 每张 Key 卡对应的「地址 + 密钥」—— 只给主进程查余额用 (agentHub:balances), 绝不回给界面。
 *   OpenCode 的 apiKey 可以写成 {env:NAME}, 按环境变量取。
 */
export function modeSecrets(agentId: string, home = os.homedir(), env: NodeJS.ProcessEnv = process.env): Array<{ modeId: string; baseUrl: string; key: string }> {
  const out: Array<{ modeId: string; baseUrl: string; key: string }> = [];
  const resolve = (v: unknown) => { const s = typeof v === 'string' ? v : ''; const m = /^\{env:([A-Z0-9_]+)\}$/i.exec(s); return m ? env[m[1]] ?? '' : s; };
  if (agentId === 'deepseek_harness') {
    const s = hubAgentSettings(agentId);
    if (s.apiKey) out.push({ modeId: 'key', baseUrl: s.apiBaseUrl || 'https://api.deepseek.com', key: s.apiKey });
    else if (env.DEEPSEEK_API_KEY) out.push({ modeId: 'key', baseUrl: env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com', key: env.DEEPSEEK_API_KEY });
  } else if (agentId === 'kimi_code') {
    const t = tomlTables(readTextSafe(path.join(env.KIMI_CODE_HOME || path.join(home, '.kimi-code'), 'config.toml')));
    for (const [name, v] of Object.entries(t)) {
      const m = /^providers\.(.+)$/.exec(name);
      if (m && v.api_key && v.base_url) out.push({ modeId: `key:${m[1].replace(/^"|"$/g, '')}`, baseUrl: v.base_url, key: v.api_key });
    }
  } else if (agentId === 'opencode') {
    const dirs = opencodeDirs();
    const f = ['opencode.jsonc', 'opencode.json'].map((n) => path.join(dirs.config, n)).find((x) => fs.existsSync(x));
    const c = f ? parseJsonc(readTextSafe(f)) ?? {} : {};
    for (const [name, v] of Object.entries((c.provider ?? {}) as Record<string, any>)) {
      const key = resolve(v?.options?.apiKey);
      if (key && v?.options?.baseURL) out.push({ modeId: `key:${name}`, baseUrl: v.options.baseURL, key });
    }
  } else if (agentId === 'pi') {
    const dir = env.PI_CODING_AGENT_DIR || path.join(home, '.pi', 'agent');
    let mj: any = {};
    try { mj = JSON.parse(readTextSafe(path.join(dir, 'models.json'))); } catch { /* 没有 */ }
    for (const [name, v] of Object.entries((mj.providers ?? {}) as Record<string, any>)) {
      const key = typeof v?.apiKey === 'string' && /^[A-Z0-9_]+$/.test(v.apiKey) ? env[v.apiKey] ?? '' : resolve(v?.apiKey);
      if (key && v?.baseUrl) out.push({ modeId: `key:${name}`, baseUrl: v.baseUrl, key });
    }
  }
  return out;
}
const readTextSafe = (f: string) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };

export function authModes(agentId: string, home = os.homedir(), env: NodeJS.ProcessEnv = process.env): AuthMode[] {
  const s = hubAgentSettings(agentId);
  const hubKey = s.apiKey ? { label: hostOf(s.apiBaseUrl) || 'API Key', detail: s.apiBaseUrl || undefined } : null;

  if (agentId === 'deepseek_harness') {
    const d = dshInfo(home, env);
    const keyed = hubKey ?? (env.DEEPSEEK_API_KEY ? { label: hostOf(env.DEEPSEEK_BASE_URL) || 'api.deepseek.com', detail: 'DEEPSEEK_API_KEY' } : null);
    return [
      { id: 'account', kind: 'account', label: 'DeepSeek 官方账号', loggedIn: d.loggedIn, dispatch: !keyed && d.loggedIn, where: 'client', meters: [], site: 'https://platform.deepseek.com/usage' },
      ...(keyed ? [{ id: 'key', kind: 'apiKey' as const, label: keyed.label, detail: keyed.detail, loggedIn: true, dispatch: true, where: 'cli' as const, meters: [], ...(siteOf(keyed.label) ? { site: siteOf(keyed.label) } : {}) }] : []),
    ];
  }
  if (agentId === 'zcode') {
    const z = zcodeInfo(home);
    const site = z.region === 'cn' ? '智谱账号' : z.region === 'global' ? 'Z.ai 账号' : 'ZCode 账号';
    return [{ id: 'account', kind: z.kind === 'apiKey' ? 'apiKey' : 'account', label: site, detail: z.region === 'cn' ? 'bigmodel.cn' : z.region === 'global' ? 'z.ai' : undefined, loggedIn: z.loggedIn, dispatch: z.loggedIn, where: 'both', region: z.region ?? undefined, plan: z.plan ?? undefined, planEndsAt: z.planEndsAt, meters: z.meters, at: z.at, site: z.region === 'global' ? 'https://z.ai/manage-apikey/subscription' : 'https://bigmodel.cn/usercenter/glm-coding/usage' }];
  }
  if (agentId === 'workbuddy') {
    const w = workbuddyInfo(home, env);
    const q = workbuddyQuota([path.join(home, '.workbuddy', 'projects'), path.join(home, '.codebuddy', 'projects')]);
    return [
      {
        id: 'account', kind: 'account', label: 'WorkBuddy 账号', loggedIn: w.loggedIn, dispatch: w.loggedIn && !env.CODEBUDDY_API_KEY, where: 'both', region: 'cn', meters: [],
        spent: [{ label: '5 小时', value: q.spent5h, unit: 'credit' }, { label: '7 天', value: q.spent7d, unit: 'credit' }],
        ...(q.last && typeof q.last.percent === 'number' ? { percent: { label: q.last.model ?? '额度', used: q.last.percent, resetAt: q.last.resetAt } } : {}),
        ...(() => { const c = workbuddyCheckin(home); return c ? { checkin: c } : {}; })(),
        site: 'https://www.workbuddy.cn',
        at: q.last?.at,
      },
      ...(env.CODEBUDDY_API_KEY ? [{ id: 'key', kind: 'apiKey' as const, label: 'CodeBuddy API Key', detail: 'CODEBUDDY_API_KEY', loggedIn: true, dispatch: true, where: 'cli' as const, meters: [] }] : []),
    ];
  }
  /* Kimi / OpenCode / Pi: 配置里的每个服务商 = 一种 Key 登录; 派活走默认模型所在的那个 */
  if (agentId === 'kimi_code' || agentId === 'opencode' || agentId === 'pi') {
    const p = agentId === 'kimi_code' ? kimiProfile() : agentId === 'opencode' ? opencodeProfile() : piProfile();
    const providers = p.lists.find((l) => l.id === 'providers')?.items ?? [];
    const models = p.lists.find((l) => l.id === 'models')?.items ?? [];
    const def = models.find((m) => /默认/.test(m.detail ?? ''));
    /* 默认模型属于哪个服务商: OpenCode / Pi 是「服务商/模型」, Kimi 的明细里是「模型 @服务商」 */
    const defProvider = def ? (/@(\S+)/.exec(def.detail ?? '')?.[1] ?? def.name.split('/')[0]) : null;
    const keys: AuthMode[] = providers.map((x) => ({
      id: `key:${x.name}`, kind: 'apiKey' as const, label: x.detail || x.name, detail: x.name, loggedIn: true,
      dispatch: providers.length === 1 || x.name === defProvider, where: 'cli' as const, meters: [],
      ...(siteOf(x.detail) ? { site: siteOf(x.detail) } : {}),
    }));
    /* O-08 Kimi 官方账号 (kimi login 的 Kimi For Coding): 有登录文件才出这张卡, 额度在 balances 里现查 */
    if (agentId === 'kimi_code' && kimiLoggedIn(env)) {
      keys.unshift({ id: 'account', kind: 'account', label: 'Kimi 账号', detail: 'kimi.com', loggedIn: true, dispatch: /managed:kimi-code|kimi-code/.test(defProvider ?? ''), where: 'cli', meters: [], site: 'https://www.kimi.com/code/console' });
    }
    return keys;
  }
  return [];
}
