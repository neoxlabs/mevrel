
import { execFileSync } from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { claudeStateFile, type AgentAccount, type DirectorVendor } from './vendors.js';

export type PlanSource = 'id_token' | 'credentials-file' | 'state-file' | 'rate-limit-event' | 'user' | 'none';

/** A-15: 组织 / 团队账号 (只取类型、名字、角色; 不含邮箱 / uuid)。个人订阅 (Pro / Max) 也挂在一个「组织」下, kind = personal */
export type AccountOrg = {
  kind: 'personal' | 'team' | 'enterprise';
  /** 团队 / 企业的组织名 (个人订阅的组织名是「某某的 Organization」, 带邮箱, 不取) */
  name?: string;
  /** organizationRole / workspaceRole (admin / member / …) */
  role?: string;
  workspaceRole?: string;
  /** 团队席位档 (seatTier, 2.1.3xx 起有; 值的写法没录到, 原样带) */
  seatTier?: string;
  /** stripe_subscription / apple_subscription / … (付费渠道, 决定能不能买额外用量) */
  billing?: string;
  /** 组织开了额外用量 (超出订阅窗口后按量扣钱) */
  extraUsage?: boolean;
};

export type LoginState = {
  vendor: DirectorVendor;
  accountId?: string;
  loggedIn: 'yes' | 'no' | 'unknown';
  /** subscription = 官方订阅登录; apiKey = 按量 Key / 第三方接口 */
  authKind: 'subscription' | 'apiKey' | 'none' | 'unknown';
  /** 各家自己的原始档位串 (plus / pro / prolite / max …), 由商业版的套餐表去解释 */
  plan?: string;
  /** Claude: rateLimitTier (default_claude_max_20x 这类), 区分 Max 5x / 20x */
  planTier?: string;
  planSource: PlanSource;
  /** 接的是谁家的接口 (第三方 provider 名 / 域名), 不含密钥 */
  provider?: string;
  /** 给人看的一句 (不含密钥) */
  note?: string;
  /** 订阅挂在哪个组织下 (目前只有 Claude 报) */
  org?: AccountOrg;
};

function readJson(file: string): any {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return undefined; }
}
function readText(file: string): string | undefined {
  try { return fs.readFileSync(file, 'utf8'); } catch { return undefined; }
}
const hostOf = (u: unknown): string => { try { return new URL(String(u)).hostname; } catch { return ''; } };

/**
 * 只解 JWT 的负载段。返回 null = 不是三段式 / 不是 JSON。
 *   调用方只该从里面取自己要的那一两个字段, 拿完就丢, 不往外传整个对象。
 */
export function decodeJwtPayload(jwt: unknown): Record<string, unknown> | null {
  if (typeof jwt !== 'string') return null;
  const parts = jwt.split('.');
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) return null;
  try {
    const obj = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    return obj && typeof obj === 'object' && !Array.isArray(obj) ? obj : null;
  } catch {
    return null;
  }
}

/** 顶层 key = "字符串" 和 [model_providers.x] 表 (够认 provider 用) */
function tomlTables(text: string): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = { '': {} };
  let table = '';
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const t = /^\[([^\]]+)\]$/.exec(line);
    if (t) { table = t[1].trim(); out[table] ??= {}; continue; }
    const kv = /^([A-Za-z0-9_.-]+)\s*=\s*"((?:[^"\\]|\\.)*)"/.exec(line);
    if (kv) out[table][kv[1]] = kv[2];
  }
  return out;
}

/**
 * Codex: 第三方 provider > auth.json。
 *   auth_mode = chatgpt → 订阅登录, 档位从 id_token 负载的 https://api.openai.com/auth.chatgpt_plan_type 取
 *   (Codex 源码 login/src/token_data.rs 就是这么解的)。id_token 过期不等于登出 (它自己会续), 不据此判没登录。
 */
export function codexLogin(account: Pick<AgentAccount, 'configDir' | 'id'>, profile?: string): LoginState {
  const base: Pick<LoginState, 'vendor' | 'accountId'> = { vendor: 'codex', accountId: account.id };
  const main = tomlTables(readText(path.join(account.configDir, 'config.toml')) ?? '');
  const prof = profile ? tomlTables(readText(path.join(account.configDir, `${profile}.config.toml`)) ?? '') : null;
  const providerId = prof?.['']?.model_provider ?? main['']?.model_provider;
  if (providerId && providerId !== 'openai') {
    const p = prof?.[`model_providers.${providerId}`] ?? main[`model_providers.${providerId}`] ?? {};
    const provider = [p.name || providerId, hostOf(p.base_url)].filter(Boolean).join(' · ');
    return { ...base, loggedIn: 'unknown', authKind: 'apiKey', planSource: 'none', provider, note: `接的第三方接口 ${provider}` };
  }
  const auth = readJson(path.join(account.configDir, 'auth.json'));
  if (!auth || typeof auth !== 'object') return { ...base, loggedIn: 'no', authKind: 'none', planSource: 'none', note: '还没登录（运行一次 codex login）' };
  const mode = String(auth.auth_mode ?? '').toLowerCase();
  if (mode === 'apikey' || mode === 'api_key' || (!auth.tokens && auth.OPENAI_API_KEY)) {
    return { ...base, loggedIn: 'yes', authKind: 'apiKey', planSource: 'none', note: 'OpenAI API Key（按量）' };
  }
  const claims = decodeJwtPayload(auth.tokens?.id_token);
  const authClaims = claims?.['https://api.openai.com/auth'];
  const rawPlan = authClaims && typeof authClaims === 'object' ? (authClaims as Record<string, unknown>).chatgpt_plan_type : undefined;
  const plan = typeof rawPlan === 'string' && rawPlan ? rawPlan.toLowerCase() : undefined;
  if (mode === 'chatgpt' || auth.tokens) {
    return { ...base, loggedIn: 'yes', authKind: 'subscription', planSource: plan ? 'id_token' : 'none', ...(plan ? { plan } : {}), note: plan ? `ChatGPT ${plan}` : 'ChatGPT 登录（没读到档位）' };
  }
  return { ...base, loggedIn: 'no', authKind: 'none', planSource: 'none', note: '还没登录（运行一次 codex login）' };
}

/**
 * Map known organization types to subscription plans. Leave unknown types unset.
 */
export function claudePlanFromOrgType(t: unknown): string | undefined {
  return ({ claude_max: 'max', claude_pro: 'pro', claude_team: 'team', claude_enterprise: 'enterprise' } as Record<string, string>)[String(t ?? '')];
}

/**
 * macOS service name for the selected Claude Code profile.
 *   默认目录 "Claude Code-credentials"; 设了 CLAUDE_CONFIG_DIR 就加 "-<sha256(目录, NFC) 前 8 位>"。
 */
export function claudeKeychainService(configDir: string, home = os.homedir()): string {
  if (path.resolve(configDir) === path.join(home, '.claude')) return 'Claude Code-credentials';
  return `Claude Code-credentials-${crypto.createHash('sha256').update(configDir.normalize('NFC')).digest('hex').slice(0, 8)}`;
}

/**
 * 钥匙串里有没有这一项: `security find-generic-password -s <名>` 不带 -w / -g, 只查属性、不取密码 (也不弹授权框),
 *   输出丢掉只看退出码。44 = 没有; 别的失败 (超时 / 钥匙串锁着) = 不知道。
 */
export function macKeychainHas(service: string): boolean | null {
  if (process.platform !== 'darwin') return null;
  try {
    execFileSync('/usr/bin/security', ['find-generic-password', '-s', service], { stdio: 'ignore', timeout: 2000 });
    return true;
  } catch (err: any) {
    return err?.status === 44 ? false : null;
  }
}

const truthy = (v: unknown) => typeof v === 'string' ? /^(1|true|yes|on)$/i.test(v.trim()) : v === true;
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

/** A-15: oauthAccount → 组织信息 (个人订阅不取组织名 —— 那是「邮箱's Organization」) */
function claudeOrg(o: Record<string, unknown>, plan: string | undefined): AccountOrg | undefined {
  const kind: AccountOrg['kind'] = plan === 'team' ? 'team' : plan === 'enterprise' ? 'enterprise' : 'personal';
  const org: AccountOrg = { kind };
  if (kind !== 'personal') {
    const name = str(o.organizationName); if (name) org.name = name;
    const role = str(o.organizationRole); if (role) org.role = role;
    const ws = str(o.workspaceRole); if (ws) org.workspaceRole = ws;
    const seat = str(o.seatTier); if (seat) org.seatTier = seat;
  }
  const billing = str(o.billingType); if (billing) org.billing = billing;
  if (typeof o.hasExtraUsageEnabled === 'boolean') org.extraUsage = o.hasExtraUsageEnabled;
  return plan || billing || org.extraUsage !== undefined ? org : undefined;
}

const PLAN_NAME: Record<string, string> = { pro: 'Pro', max: 'Max', team: 'Team', enterprise: 'Enterprise', free: 'Free' };

/**
 * Claude Code: 第三方云 / 自定义接口 / API Key 优先 (它自己的优先级), 再看订阅。
 *   .credentials.json 只取 subscriptionType / rateLimitTier, .claude.json 只取 oauthAccount 里的类型 / 档位 / 角色,
 *   读完整个对象立刻丢; 钥匙串只问有没有 (见 macKeychainHas)。
 *   keychain: 测试注入; 不给时只在 home 是真家目录时才去问系统钥匙串 (测试用临时 home 不会碰到用户真的那一项)。
 */
export function claudeLogin(
  account: Pick<AgentAccount, 'configDir' | 'id'>,
  env: NodeJS.ProcessEnv = process.env,
  home = os.homedir(),
  opts: { keychain?: (service: string) => boolean | null } = {},
): LoginState {
  const base: Pick<LoginState, 'vendor' | 'accountId'> = { vendor: 'claude', accountId: account.id };
  const settings = readJson(path.join(account.configDir, 'settings.json')) ?? {};
  const senv = settings.env && typeof settings.env === 'object' ? settings.env : {};
  const ev = (k: string) => senv[k] ?? env[k];
  /* Bedrock / Vertex / Foundry: 用各自云账号的凭据, 不是 Claude 订阅 */
  const cloud = truthy(ev('CLAUDE_CODE_USE_BEDROCK')) ? 'Amazon Bedrock' : truthy(ev('CLAUDE_CODE_USE_VERTEX')) ? 'Google Vertex AI' : truthy(ev('CLAUDE_CODE_USE_FOUNDRY')) ? 'Microsoft Foundry' : null;
  if (cloud) return { ...base, loggedIn: 'unknown', authKind: 'apiKey', planSource: 'none', provider: cloud, note: `走 ${cloud}（按量）` };
  const baseUrl = ev('ANTHROPIC_BASE_URL');
  if (baseUrl && !/(^|\.)anthropic\.com$/.test(hostOf(baseUrl))) {
    return { ...base, loggedIn: 'unknown', authKind: 'apiKey', planSource: 'none', provider: hostOf(baseUrl) || '自定义接口', note: `接的自定义接口 ${hostOf(baseUrl)}` };
  }
  if (ev('ANTHROPIC_API_KEY') || ev('ANTHROPIC_AUTH_TOKEN') || settings.apiKeyHelper) {
    return { ...base, loggedIn: 'yes', authKind: 'apiKey', planSource: 'none', note: 'Anthropic API Key（按量）' };
  }
  /* claude setup-token 发的长期令牌: 是订阅, 但令牌里看不出档位 */
  if (ev('CLAUDE_CODE_OAUTH_TOKEN')) {
    return { ...base, loggedIn: 'yes', authKind: 'subscription', planSource: 'none', note: 'Claude 订阅长期令牌（看不出档位）' };
  }
  let plan: string | undefined;
  let planTier: string | undefined;
  let planSource: PlanSource = 'none';
  {
    const cred = readJson(path.join(account.configDir, '.credentials.json'));
    const o = cred?.claudeAiOauth;
    if (o && typeof o === 'object') {
      if (typeof o.subscriptionType === 'string' && o.subscriptionType) { plan = o.subscriptionType.toLowerCase(); planSource = 'credentials-file'; }
      if (typeof o.rateLimitTier === 'string' && o.rateLimitTier) planTier = o.rateLimitTier;
    }
  }
  const raw = readJson(claudeStateFile(account.configDir, home))?.oauthAccount;
  const oauth: Record<string, unknown> | null = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null;
  if (oauth) {
    const fromState = claudePlanFromOrgType(oauth.organizationType);
    if (!plan && fromState) { plan = fromState; planSource = 'state-file'; }
    planTier ??= str(oauth.organizationRateLimitTier) ?? str(oauth.userRateLimitTier);
  }
  const org = oauth ? claudeOrg(oauth, plan) : undefined;
  if (plan || oauth?.accountUuid || oauth?.emailAddress) {
    const shown = str(oauth?.planDisplayName) ?? (plan ? `Claude ${PLAN_NAME[plan] ?? plan}` : undefined);
    return {
      ...base, loggedIn: 'yes', authKind: 'subscription', planSource,
      ...(plan ? { plan } : {}), ...(planTier ? { planTier } : {}), ...(org ? { org } : {}),
      note: shown ? [shown, org?.name].filter(Boolean).join(' · ') : '已登录 Claude 订阅（档位存在系统钥匙串里，Mevrel 不读）',
    };
  }
  /* .claude.json 里没有账号: 凭据可能只在钥匙串里 (登录过但资料没拉到) —— 只问有没有 */
  const probe = opts.keychain ?? (process.platform === 'darwin' && home === os.homedir() ? macKeychainHas : null);
  const inKeychain = probe ? probe(claudeKeychainService(account.configDir, home)) : false;
  if (inKeychain) return { ...base, loggedIn: 'yes', authKind: 'subscription', planSource: 'none', note: '已登录 Claude 订阅（凭据在系统钥匙串里，档位不知道）' };
  if (inKeychain === null) {
    return { ...base, loggedIn: 'unknown', authKind: 'unknown', planSource: 'none', note: '钥匙串没回话，跑一次才知道登没登录' };
  }
  return { ...base, loggedIn: 'no', authKind: 'none', planSource: 'none', note: '还没登录（运行一次 claude）' };
}

/**
 * Antigravity (agy): Key 优先; Google 登录存在系统钥匙串 (本机 ~/.gemini 下没有凭证文件), 判不了 ——
 *   如实说「不知道」, 第一次派活鉴权失败时才知道没登录。跑过 (有 installation_id) 只作为提示。
 */
export function antigravityLogin(account: Pick<AgentAccount, 'configDir' | 'id'>, env: NodeJS.ProcessEnv = process.env): LoginState {
  const base: Pick<LoginState, 'vendor' | 'accountId'> = { vendor: 'antigravity', accountId: account.id };
  if (env.GEMINI_API_KEY || env.GOOGLE_API_KEY) return { ...base, loggedIn: 'yes', authKind: 'apiKey', planSource: 'none', note: 'Gemini API Key（按量）' };
  const ranBefore = fs.existsSync(path.join(account.configDir, 'antigravity', 'installation_id'));
  return {
    ...base, loggedIn: 'unknown', authKind: 'unknown', planSource: 'none',
    note: ranBefore ? '用过 Antigravity；Google 登录在系统钥匙串里，跑一次才知道' : '还没用过 agy，运行一次 agy 登录 Google',
  };
}

/**
 * Kimi Code (A-21): <配置目录>/config.toml 里 default_model → models.<别名>.provider → providers.<名>。
 *   type = kimi 或接口在 kimi.com = 会员订阅; moonshot / 其他接口 = 按量 Key。只读这几个字段, 不碰密钥。
 */
export function kimiLogin(account: Pick<AgentAccount, 'configDir' | 'id'>): LoginState {
  const base: Pick<LoginState, 'vendor' | 'accountId'> = { vendor: 'kimi', accountId: account.id };
  const t = tomlTables(readText(path.join(account.configDir, 'config.toml')) ?? '');
  const alias = t['']?.default_model;
  const m = alias ? t[`models.${alias}`] : undefined;
  if (!m) return { ...base, loggedIn: 'no', authKind: 'none', planSource: 'none', note: '还没配模型（运行一次 kimi login）' };
  const p = t[`providers.${m.provider}`] ?? {};
  const host = hostOf(p.base_url);
  if (p.type === 'kimi' || /(^|\.)kimi\.com$/.test(host)) {
    return { ...base, loggedIn: 'yes', authKind: 'subscription', planSource: 'none', provider: host || 'kimi', note: 'Kimi 会员' };
  }
  const provider = [m.provider, host].filter(Boolean).join(' · ');
  return { ...base, loggedIn: 'unknown', authKind: 'apiKey', planSource: 'none', provider, note: `接的接口 ${provider}` };
}

export function detectLogin(account: AgentAccount, opts: { env?: NodeJS.ProcessEnv; home?: string; codexProfile?: string; keychain?: (service: string) => boolean | null } = {}): LoginState {
  const withUser = (s: LoginState): LoginState =>
    /* 识别不出档位、用户手选过 → 用手选的 (B-09); 识别出来的永远优先 */
    !s.plan && account.planOverride ? { ...s, plan: account.planOverride, planSource: 'user' } : s;
  try {
    switch (account.vendor) {
      case 'codex': return withUser(codexLogin(account, opts.codexProfile));
      case 'claude': return withUser(claudeLogin(account, opts.env, opts.home, { keychain: opts.keychain }));
      case 'antigravity': return withUser(antigravityLogin(account, opts.env));
      case 'kimi': return withUser(kimiLogin(account));
      default:
        return withUser({ vendor: account.vendor, accountId: account.id, loggedIn: 'unknown', authKind: 'unknown', planSource: 'none' });
    }
  } catch {
    return { vendor: account.vendor, accountId: account.id, loggedIn: 'unknown', authKind: 'unknown', planSource: 'none' };
  }
}
