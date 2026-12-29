
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { detectExternalAgent } from '../plugins/externalAgent/runner.js';
import { HUB_AGENTS, resolveHubDefinition, type HubAgent, type HubAgentSettings } from './catalog.js';
import { hubAgentSettings, publicSettings } from './settings.js';
import { claudeStateFile, preferredAccount } from '../director/vendors.js';
import { accountEmail } from './agentProfile.js';
import { findAgentDesktop } from './agentApps.js';
import { dshInfo, workbuddyInfo, zcodeInfo, type Region } from './accountInfo.js';
import { agentUsageSummary, type AgentUsageSummary, type RunMeta } from './usageLog.js';
import { workbuddyModels } from './workbuddyModels.js';

export type HubAccount = {
  /** subscription = 官方账号登录; apiKey = 自己配的 Key / 第三方渠道; none = 还没配 */
  kind: 'subscription' | 'apiKey' | 'none' | 'unknown';
  /** 给人看的一句: 「Claude 订阅 · a@b.com」「A6 · a6api.vip」 */
  label: string;
  /** 11-27 国内 / 海外 (分区域的几家: ZCode 智谱 bigmodel / Z.ai, WorkBuddy 国内) */
  region?: Region;
};

export type HubAgentStatus = {
  id: string;
  name: string;
  logo: string;
  homepage: string;
  installed: boolean;
  version?: string;
  /** 装了但跑不起来的具体原因 (node 太旧 …) / 没装时的安装提示 */
  reason?: string;
  install: HubAgent['install'];
  login?: string;
  supportsProfile: boolean;
  account: HubAccount;
  /** 派活时实际会用的模型 (Hub 里选的 > CLI 自己的默认) */
  model?: string;
  /** CLI 自己配置里的默认模型 (「默认」那一项显示它) */
  ownModel?: string;
  /** 可选的模型: 本机配置里读到的在前, 常用的在后 */
  models: string[];
  /** Codex: 本机有的配置档 */
  profiles: string[];
  efforts: string[];
  /** 能在 Hub 里接第三方接口 (地址 + 密钥) */
  api: boolean;
  /** 密钥存了没有 (密钥本身从不回给界面) */
  apiKeySet: boolean;
  /** 这个 Agent 在本机的 token 消耗 (今天 / 7 天 / 每日), 没跑过就没有 */
  tokens?: AgentUsageSummary;
  /** 订阅额度 (只有官方订阅才有; API key / 第三方渠道没有官方额度, 不查) */
  usage?: HubUsage | null;
  /** 设置 (apiKey 已去掉) */
  settings: Omit<HubAgentSettings, 'apiKey'>;
  /** M-02 本机装了的桌面客户端 (.app 路径); installed 说的是命令行 */
  app?: string;
};

const HOME = os.homedir();
const at = (...p: string[]) => path.join(HOME, ...p);

function readText(file: string): string | undefined {
  try { return fs.readFileSync(file, 'utf8'); } catch { return undefined; }
}
function readJson(file: string): any {
  const t = readText(file);
  if (t === undefined) return undefined;
  try { return JSON.parse(t); } catch { /* jsonc */ }
  try { return JSON.parse(t.replace(/^\s*\/\/.*$/gm, '').replace(/,\s*([}\]])/g, '$1')); } catch { return undefined; }
}
const hostOf = (url: unknown): string => { try { return new URL(String(url)).hostname; } catch { return ''; } };

/** 够用的 TOML: 顶层 key 和 [a.b] 表里的 key = "字符串" / 数字 / 布尔。不认数组、内联表 (这里用不到) */
export function miniToml(text: string): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = { '': {} };
  let table = '';
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const t = /^\[([^\]]+)\]$/.exec(line);
    if (t) { table = t[1].trim(); out[table] ??= {}; continue; }
    const kv = /^([A-Za-z0-9_.-]+)\s*=\s*(.+)$/.exec(line);
    if (!kv) continue;
    let v = kv[2].trim();
    const q = /^"((?:[^"\\]|\\.)*)"/.exec(v) ?? /^'([^']*)'/.exec(v);
    if (q) v = q[1]; else v = v.replace(/\s+#.*$/, '');
    out[table][kv[1]] = v;
  }
  return out;
}

function claudeAccount(): { account: HubAccount; model?: string } {
  /* 看用户设的默认账号 (11-26: 「启动时可能要 bnb3 不是 bnb1」), 不写死 ~/.claude */
  const dir = preferredAccount('claude').configDir;
  const settings = readJson(path.join(dir, 'settings.json')) ?? {};
  const env = settings.env ?? {};
  const base = env.ANTHROPIC_BASE_URL ?? process.env.ANTHROPIC_BASE_URL;
  const model = typeof settings.model === 'string' ? settings.model : (env.ANTHROPIC_MODEL ?? undefined);
  if (base && !/(^|\.)anthropic\.com$/.test(hostOf(base))) return { account: { kind: 'apiKey', label: hostOf(base) || '自定义接口' }, model };
  if (env.ANTHROPIC_API_KEY || settings.apiKeyHelper || process.env.ANTHROPIC_API_KEY) return { account: { kind: 'apiKey', label: 'Anthropic API Key' }, model };
  const oauth = readJson(claudeStateFile(dir))?.oauthAccount;
  if (oauth?.emailAddress) return { account: { kind: 'subscription', label: `Claude 订阅 · ${oauth.emailAddress}` }, model };
  return { account: { kind: 'none', label: '还没登录' }, model };
}

/* Codex: 第三方 provider > auth.json 的 auth_mode (chatgpt = 订阅 / apikey = Key); 老版本没 auth_mode 时看有没有 tokens */
function codexAccount(profile?: string): { account: HubAccount; model?: string } {
  const dir = preferredAccount('codex').configDir;
  const main = miniToml(readText(path.join(dir, 'config.toml')) ?? '');
  const prof = profile ? miniToml(readText(path.join(dir, `${profile}.config.toml`)) ?? '') : null;
  const top = { ...main[''], ...(prof?.[''] ?? {}) };
  const providerId = top.model_provider;
  const model = top.model;
  if (providerId && providerId !== 'openai') {
    const p = prof?.[`model_providers.${providerId}`] ?? main[`model_providers.${providerId}`] ?? {};
    const host = hostOf(p.base_url);
    return { account: { kind: 'apiKey', label: [p.name || providerId, host].filter(Boolean).join(' · ') }, model };
  }
  const auth = readJson(path.join(dir, 'auth.json')) ?? {};
  const mode = String(auth.auth_mode ?? '').toLowerCase();
  if (mode === 'apikey' || mode === 'api_key') return { account: { kind: 'apiKey', label: 'OpenAI API Key' }, model };
  if (mode === 'chatgpt' || auth.tokens?.id_token || auth.tokens?.access_token) return { account: { kind: 'subscription', label: 'ChatGPT 订阅' }, model };
  if (auth.OPENAI_API_KEY || process.env.OPENAI_API_KEY) return { account: { kind: 'apiKey', label: 'OpenAI API Key' }, model };
  return { account: { kind: 'none', label: '还没登录' }, model };
}

/** 认证文件里某个 provider 的登录方式 (OpenCode / Pi 同一种结构: { [provider]: { type } }) —— 只读 type, 不读密钥 */
function authType(file: string, provider: string): 'oauth' | 'api' | undefined {
  const t = String(readJson(file)?.[provider]?.type ?? '').toLowerCase();
  if (t === 'oauth') return 'oauth';
  if (t) return 'api';
  return undefined;
}

function kimiAccount(): { account: HubAccount; model?: string } {
  const t = miniToml(readText(at('.kimi-code', 'config.toml')) ?? '');
  const alias = t['']?.default_model;
  const m = alias ? t[`models.${alias}`] : undefined;
  if (!m) return { account: { kind: 'unknown', label: '没看到模型配置' } };
  const p = t[`providers.${m.provider}`] ?? {};
  const host = hostOf(p.base_url);
  /* Kimi Code 会员走 api.kimi.com (type = kimi); Moonshot 开放平台 (api.moonshot.cn / .ai) 是按量 Key, 原来也算成了「订阅」 */
  if (p.type === 'kimi' || /(^|\.)kimi\.com$/.test(host)) return { account: { kind: 'subscription', label: 'Kimi 会员' }, model: m.model ?? alias };
  if (/moonshot\./.test(host)) return { account: { kind: 'apiKey', label: 'Moonshot API Key' }, model: m.model ?? alias };
  return { account: { kind: 'apiKey', label: [m.provider, host].filter(Boolean).join(' · ') }, model: m.model ?? alias };
}

function opencodeAccount(): { account: HubAccount; model?: string } {
  const cfg = readJson(at('.config', 'opencode', 'opencode.jsonc')) ?? readJson(at('.config', 'opencode', 'opencode.json')) ?? {};
  const model: string | undefined = typeof cfg.model === 'string' ? cfg.model : undefined;
  const pid = model?.split('/')[0];
  const p = pid ? cfg.provider?.[pid] : undefined;
  if (p) return { account: { kind: 'apiKey', label: [p.name || pid, hostOf(p.options?.baseURL)].filter(Boolean).join(' · ') }, model };
  if (!pid) return { account: { kind: 'unknown', label: '没看到模型配置' } };
  if (pid === 'opencode-go') return { account: { kind: 'subscription', label: 'OpenCode Go 订阅' }, model };
  if (pid === 'opencode') return { account: { kind: 'apiKey', label: 'OpenCode Zen · 按量' }, model };
  const t = authType(at('.local', 'share', 'opencode', 'auth.json'), pid);
  if (t === 'oauth') return { account: { kind: 'subscription', label: `${pid} 订阅` }, model };
  if (t === 'api') return { account: { kind: 'apiKey', label: `${pid} · API Key` }, model };
  return { account: { kind: 'unknown', label: `${pid} · 没看到登录` }, model };
}

/* Pi: models.json 里自定义的 provider = 第三方 Key; 内置的看 auth.json 的 type (oauth = 订阅登录 / api_key = Key) */
function piAccount(): { account: HubAccount; model?: string } {
  const s = readJson(at('.pi', 'agent', 'settings.json')) ?? {};
  const models = readJson(at('.pi', 'agent', 'models.json')) ?? {};
  const pid = s.defaultProvider;
  const model = s.defaultModel ? `${pid ? `${pid}/` : ''}${s.defaultModel}` : undefined;
  const p = pid ? models.providers?.[pid] : undefined;
  if (p) return { account: { kind: 'apiKey', label: [p.name || pid, hostOf(p.baseUrl)].filter(Boolean).join(' · ') }, model };
  if (!pid) return { account: { kind: 'none', label: '还没选模型' } };
  const t = authType(at('.pi', 'agent', 'auth.json'), pid);
  if (t === 'oauth') return { account: { kind: 'subscription', label: `${pid} 订阅` }, model };
  if (t === 'api') return { account: { kind: 'apiKey', label: `${pid} · API Key` }, model };
  return { account: { kind: 'unknown', label: `${pid} · 没看到登录` }, model };
}

function zcodeAccount(): { account: HubAccount; model?: string } {
  const cfg = readJson(at('.zcode', 'v2', 'provider_config.json'));
  const sel = cfg?.config?.defaultModelSelection;
  /* 11-27 客户端 / 命令行登过: 区域 (国内 bigmodel / 海外 Z.ai) + 套餐名, 见 accountInfo.zcodeInfo */
  const z = zcodeInfo(HOME);
  const region = z.region ?? undefined;
  const site = z.region === 'cn' ? '智谱' : z.region === 'global' ? 'Z.ai' : 'ZCode';
  if (sel?.providerId) return { account: { kind: sel.providerId.startsWith('account:') ? 'subscription' : 'apiKey', label: z.plan ? `${site} · ${z.plan}` : String(sel.providerId).replace(/^account:/, ''), region }, model: sel.modelId };
  if (z.loggedIn) return { account: { kind: z.kind === 'apiKey' ? 'apiKey' : 'subscription', label: z.plan ? `${site} · ${z.plan}` : `${site} 账号`, region } };
  return { account: { kind: 'none', label: '还没登录 (国内智谱 / 海外 Z.ai)' } };
}

/**
 * L-08 WorkBuddy 的 CodeBuddy CLI: Key 走环境变量 (CODEBUDDY_API_KEY); 登录状态存在 ~/.codebuddy/local_storage 的哈希文件里,
 * 读不出账号名 —— 只看有没有存过东西 (有 = 登过, 没有 = 还没登录, 列表上给「登录」)。不读内容。
 */
function workbuddyAccount(home = HOME, env: NodeJS.ProcessEnv = process.env): { account: HubAccount; model?: string } {
  if (env.CODEBUDDY_API_KEY) return { account: { kind: 'apiKey', label: 'CodeBuddy API Key', region: 'cn' } };
  /* 11-27 桌面 App (~/.workbuddy) 登过也算 */
  const w = workbuddyInfo(home, env);
  return w.loggedIn
    ? { account: { kind: 'subscription', label: 'WorkBuddy 账号', region: 'cn' } }
    : { account: { kind: 'none', label: '打开 WorkBuddy 客户端登录' } };
}

/**
 * Antigravity 命令行 (agy): 自己的目录在 ~/.gemini/antigravity-cli (官方文档的 settings.json / brain/ 都在这)。
 *   Key 优先 (GEMINI_API_KEY / GOOGLE_API_KEY); 目录里有登录凭证文件就是 Google 账号登录; 都没有 = 还没登录。
 *   只看文件在不在, 不读内容。App 自己的 ~/.gemini/antigravity 是桌面 App 的, 命令行不一定共用, 不算。
 */
export function antigravityAccount(home = HOME, env: NodeJS.ProcessEnv = process.env): { account: HubAccount; model?: string } {
  if (env.GEMINI_API_KEY || env.GOOGLE_API_KEY) return { account: { kind: 'apiKey', label: 'Gemini API Key' } };
  const dir = path.join(home, '.gemini', 'antigravity-cli');
  let names: string[] = [];
  try { names = fs.readdirSync(dir); } catch { /* 没跑过 */ }
  if (names.some((n) => /oauth|cred|account|token|auth/i.test(n))) return { account: { kind: 'subscription', label: 'Google 账号' } };
  /* agy 自己的日志里记着登的是哪个邮箱 (applyAuthResult: email=…) —— 有就是登着的 */
  const email = home === HOME ? accountEmail('antigravity', path.join(home, '.gemini')) : null;
  if (email) return { account: { kind: 'subscription', label: `Google · ${email}` } };
  if (fs.existsSync(path.join(home, '.gemini', 'antigravity', 'installation_id'))) return { account: { kind: 'unknown', label: 'Google 账号（登录状态跑一次才知道）' } };
  return { account: { kind: 'none', label: '运行一次 agy 登录' } };
}

function dshAccount(s: HubAgentSettings): { account: HubAccount; model?: string } {
  const model = s.model || 'deepseek-flash';
  /* 多种方式都在: 客户端登了官方账号 + Hub 里填了 Key → 两样都说, 派活走 Key */
  const account = dshInfo(HOME).loggedIn;
  if (s.apiKey) return { account: { kind: 'apiKey', label: account ? `DeepSeek 官方账号 · 派活走 ${hostOf(s.apiBaseUrl) || 'api.deepseek.com'}` : (hostOf(s.apiBaseUrl) || 'api.deepseek.com') }, model };
  if (process.env.DEEPSEEK_API_KEY) return { account: { kind: 'apiKey', label: hostOf(process.env.DEEPSEEK_BASE_URL) || 'api.deepseek.com' }, model };
  /* M-07 官方桌面客户端里登了 DeepSeek 账号 (~/.dsh/.credentials.yaml 有 deepseek-account-platform/* 记录; 只看名字) */
  if (dshInfo(HOME).loggedIn) return { account: { kind: 'subscription', label: 'DeepSeek 官方账号' }, model };
  return { account: { kind: 'none', label: '打开 DeepSeek Harness 客户端登录, 或填 API Key' }, model };
}

/* ── 订阅用量 (B33): Codex 每次请求后把额度写进本机会话日志 (rate_limits), 读最近一条 —— 不联网、不读密钥 ── */
export type HubUsageWindow = { label: string; usedPercent: number; resetsAt?: number; windowMinutes?: number };
export type HubUsage = { plan?: string; windows: HubUsageWindow[]; at: number };

function windowLabel(min?: number): string {
  if (!min) return '';
  if (min <= 300) return `${Math.round(min / 60)} 小时`;
  if (min <= 60 * 24 * 7) return '每周';
  return '每月';
}

/** 从一段 jsonl 文本里找最后一条带 primary / secondary 的 rate_limits */
export function parseCodexRateLimits(text: string): Omit<HubUsage, 'at'> | null {
  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i];
    if (!l.includes('"rate_limits"')) continue;
    let rl: any;
    try { const j = JSON.parse(l); rl = j?.payload?.rate_limits ?? j?.rate_limits ?? j?.msg?.rate_limits ?? findKey(j, 'rate_limits'); } catch { continue; }
    if (!rl || (!rl.primary && !rl.secondary)) continue;
    const windows: HubUsageWindow[] = [];
    for (const w of [rl.primary, rl.secondary]) {
      if (!w || typeof w.used_percent !== 'number') continue;
      windows.push({ label: windowLabel(w.window_minutes), usedPercent: Math.max(0, Math.min(100, w.used_percent)), resetsAt: typeof w.resets_at === 'number' ? w.resets_at * 1000 : undefined, windowMinutes: w.window_minutes });
    }
    if (windows.length) return { plan: typeof rl.plan_type === 'string' ? rl.plan_type : undefined, windows };
  }
  return null;
}
function findKey(o: any, k: string, depth = 0): any {
  if (!o || typeof o !== 'object' || depth > 5) return undefined;
  if (k in o) return o[k];
  for (const v of Object.values(o)) { const r = findKey(v, k, depth + 1); if (r !== undefined) return r; }
  return undefined;
}

let codexUsageCache: { at: number; value: HubUsage | null } | null = null;
/** 最近 14 天的会话里从新到旧找, 每个文件只读尾巴 256KB; 5 分钟缓存 (B47) */
export function codexUsage(now = Date.now()): HubUsage | null {
  if (codexUsageCache && now - codexUsageCache.at < 5 * 60_000) return codexUsageCache.value;
  let value: HubUsage | null = null;
  try {
    const files: Array<{ f: string; m: number }> = [];
    for (let d = 0; d < 14 && files.length < 400; d++) {
      const t = new Date(now - d * 86_400_000);
      const dir = at('.codex', 'sessions', String(t.getFullYear()), String(t.getMonth() + 1).padStart(2, '0'), String(t.getDate()).padStart(2, '0'));
      let names: string[] = [];
      try { names = fs.readdirSync(dir); } catch { continue; }
      for (const n of names) if (n.endsWith('.jsonl')) { try { files.push({ f: path.join(dir, n), m: fs.statSync(path.join(dir, n)).mtimeMs }); } catch { /* gone */ } }
    }
    files.sort((a, b) => b.m - a.m);
    for (const { f, m } of files.slice(0, 60)) {
      const size = fs.statSync(f).size;
      const fd = fs.openSync(f, 'r');
      const len = Math.min(size, 256 * 1024);
      const buf = Buffer.alloc(len);
      try { fs.readSync(fd, buf, 0, len, size - len); } finally { fs.closeSync(fd); }
      const r = parseCodexRateLimits(buf.toString('utf8'));
      if (r) { value = { ...r, at: m }; break; }
    }
  } catch { value = null; }
  codexUsageCache = { at: now, value };
  return value;
}

/* ── 可选模型: 各家配置里登记过的 ── */
function codexModels(): { models: string[]; profiles: string[] } {
  const models = new Set<string>();
  const profiles: string[] = [];
  const main = miniToml(readText(at('.codex', 'config.toml')) ?? '');
  for (const [table, kv] of Object.entries(main)) {
    if (kv.model) models.add(kv.model);
    const p = /^profiles\.(.+)$/.exec(table);
    if (p) profiles.push(p[1]);
  }
  try {
    for (const f of fs.readdirSync(at('.codex'))) {
      const m = /^([\w.-]+)\.config\.toml$/.exec(f);
      if (!m) continue;
      profiles.push(m[1]);
      const t = miniToml(readText(at('.codex', f)) ?? '');
      if (t['']?.model) models.add(t[''].model);
    }
  } catch { /* 没有 ~/.codex */ }
  return { models: [...models], profiles: [...new Set(profiles)] };
}
function kimiModels(): string[] {
  return Object.keys(miniToml(readText(at('.kimi-code', 'config.toml')) ?? '')).filter((t) => t.startsWith('models.')).map((t) => t.slice(7));
}
function opencodeModels(): string[] {
  const cfg = readJson(at('.config', 'opencode', 'opencode.jsonc')) ?? readJson(at('.config', 'opencode', 'opencode.json')) ?? {};
  const out: string[] = [];
  for (const [pid, p] of Object.entries<any>(cfg.provider ?? {})) for (const m of Object.keys(p?.models ?? {})) out.push(`${pid}/${m}`);
  return out;
}
function piModels(): string[] {
  const models = readJson(at('.pi', 'agent', 'models.json')) ?? {};
  const out: string[] = [];
  for (const [pid, p] of Object.entries<any>(models.providers ?? {})) for (const m of p?.models ?? []) if (m?.id) out.push(`${pid}/${m.id}`);
  return out;
}

const MODELS: Record<string, () => string[]> = {
  codex: () => codexModels().models,
  kimi_code: kimiModels,
  opencode: opencodeModels,
  pi: piModels,
  workbuddy: () => workbuddyModels(),
};

const ACCOUNT: Record<string, (s: HubAgentSettings) => { account: HubAccount; model?: string }> = {
  claude_code: () => claudeAccount(),
  codex: (s) => codexAccount(s.profile),
  kimi_code: () => kimiAccount(),
  opencode: () => opencodeAccount(),
  pi: () => piAccount(),
  zcode: () => zcodeAccount(),
  workbuddy: () => workbuddyAccount(),
  antigravity: () => antigravityAccount(),
  deepseek_harness: (s) => dshAccount(s),
};

export function hubRunMeta(agentId: string): RunMeta {
  try {
    const settings = hubAgentSettings(agentId);
    const acc = ACCOUNT[agentId]?.(settings);
    if (!acc) return {};
    return { model: settings.model || acc.model, kind: acc.account.kind, channel: acc.account.label };
  } catch { return {}; }
}

export async function hubStatus(): Promise<HubAgentStatus[]> {
  let usage: AgentUsageSummary[] = [];
  try { usage = agentUsageSummary(); } catch { /* 统计读不了不影响列表 */ }
  return Promise.all(HUB_AGENTS.map(async (a) => {
    const settings = hubAgentSettings(a.id);
    const def = resolveHubDefinition(a, settings);
    const [d, desktop] = await Promise.all([
      detectExternalAgent(def).catch(() => ({ ok: false as const, version: undefined, reason: undefined })),
      findAgentDesktop(a.id).catch(() => null),
    ]);
    let acc: { account: HubAccount; model?: string };
    try { acc = ACCOUNT[a.id]?.(settings) ?? { account: { kind: 'unknown', label: '' } }; } catch { acc = { account: { kind: 'unknown', label: '' } }; }
    let found: string[] = [];
    try { found = MODELS[a.id]?.() ?? []; } catch { /* 配置读不了就只给常用的 */ }
    const models = [...new Set([...found, ...(a.knownModels ?? [])])];
    const { apiKeySet, quotaKeySet, ...visible } = publicSettings(settings);
    return {
      id: a.id,
      name: a.def.displayName.zh ?? a.def.displayName.en,
      logo: a.logo,
      homepage: a.homepage,
      installed: d.ok,
      version: d.version?.match(/\d+\.\d+(\.\d+)?([-.\w]*)?/)?.[0] ?? d.version,
      reason: d.ok ? undefined : (d.reason ?? a.def.detect.installHint.zh ?? a.def.detect.installHint.en),
      install: a.install,
      login: a.login,
      supportsProfile: !!a.supportsProfile,
      account: acc.account,
      model: settings.model || acc.model,
      ownModel: acc.model,
      models,
      profiles: a.supportsProfile ? (() => { try { return codexModels().profiles; } catch { return []; } })() : [],
      efforts: [...(a.efforts ?? [])],
      api: !!a.apiEnv,
      apiKeySet,
      quotaKeySet,
      ...(() => { const t = usage.find((u) => u.agent === a.id); return t && t.runs > 0 ? { tokens: t } : {}; })(),
      ...(a.id === 'codex' && acc.account.kind === 'subscription' ? { usage: codexUsage() } : {}),
      settings: visible,
      ...(desktop ? { app: desktop } : {}),
    };
  }));
}
