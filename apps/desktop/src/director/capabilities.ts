
import type { DirectorVendor } from './vendors.js';

export type Verified = 'source' | 'recorded' | 'docs' | 'unknown';

export type CapabilityRow = {
  vendor: DirectorVendor;
  /** runner 用的解析器 (streamParsers.createStreamParser) */
  streamFormat: string;
  resume: { supported: boolean; how?: string; verified: Verified };
  /** 暂停 = 停进程 + 之后 resume; 不支持 resume 的只能「停 + 带交接书换人」 */
  pause: 'resume' | 'handoff';
  /** 每次运行的 token 账 */
  usage: { fields: ReadonlyArray<'input' | 'cachedInput' | 'cacheCreation' | 'output' | 'reasoning' | 'ttft' | 'duration'>; verified: Verified };
  /** 订阅额度 (已用 % / 重置时间) 从哪来 */
  quota: { source: string | null; verified: Verified };
  /** Neox 能代改的设置 */
  settings: { via: 'config-file' | 'launch-flags' | 'none'; keys: readonly string[] };
  /** 套餐档位从哪认 */
  planTier: { source: string | null; verified: Verified };
  /** 低于这个版本直接拦 (只在确实知道的时候设) */
  minVersion?: string;
  minVersionWhy?: string;
  upgradeHint: string;
};

export const CAPABILITIES: Readonly<Record<DirectorVendor, CapabilityRow>> = {
  codex: {
    vendor: 'codex',
    streamFormat: 'codex-json',
    resume: { supported: true, how: 'codex exec resume <thread_id>', verified: 'source' },
    pause: 'resume',
    usage: { fields: ['input', 'cachedInput', 'output', 'reasoning', 'ttft', 'duration'], verified: 'source' },
    /* exec --json 不带额度; 每次请求后 Codex 把 token_count{rate_limits} 写进 $CODEX_HOME/sessions 的会话日志 */
    quota: { source: '$CODEX_HOME/sessions/**/rollout-*-<thread_id>.jsonl token_count.rate_limits', verified: 'source' },
    settings: { via: 'config-file', keys: ['model', 'model_reasoning_effort', 'approval_policy'] },
    planTier: { source: '$CODEX_HOME/auth.json id_token → https://api.openai.com/auth.chatgpt_plan_type', verified: 'source' },
    /* 0.110 的 exec --json 已支持 thread.* / item.* / turn.completed{usage}。
     * 更老的没看过, 不保证。reasoning_output_tokens 是 0.110 之后才加的, 老版本这一项记「—」 */
    minVersion: '0.110.0',
    minVersionWhy: 'exec --json 的 thread/item/turn 事件格式 (核对过 0.110 / 0.143 源码)',
    upgradeHint: 'npm i -g @openai/codex@latest',
  },
  claude: {
    vendor: 'claude',
    streamFormat: 'claude-stream-json',
    resume: { supported: true, how: 'claude -p --resume <session_id>', verified: 'recorded' },
    pause: 'resume',
    usage: { fields: ['input', 'cachedInput', 'cacheCreation', 'output', 'reasoning', 'ttft', 'duration'], verified: 'recorded' },
    quota: { source: 'stream-json rate_limit_event + $CLAUDE_CONFIG_DIR/projects/**/*.jsonl (本机估算)', verified: 'source' },
    /* H-03: settings.json 的 model / effortLevel; effort max 只能当启动参数 --effort */
    settings: { via: 'config-file', keys: ['model', 'effortLevel'] },
    /* A-14: Linux / Windows 在 .credentials.json; macOS 凭据在钥匙串 (只问有没有), 档位读 .claude.json oauthAccount.organizationType */
    planTier: { source: '.credentials.json claudeAiOauth.subscriptionType / .claude.json oauthAccount.organizationType + organizationRateLimitTier', verified: 'source' },
    upgradeHint: 'npm i -g @anthropic-ai/claude-code@latest',
  },
  antigravity: {
    vendor: 'antigravity',
    streamFormat: 'agy-stream-json',
    resume: { supported: true, how: 'agy --conversation <conversation_id>', verified: 'docs' },
    pause: 'resume',
    usage: { fields: ['input', 'cachedInput', 'output', 'reasoning', 'duration'], verified: 'docs' },
    quota: { source: null, verified: 'unknown' },
    /* agy 的模型 / 推理强度走启动参数 (--model / --effort), 存在 Neox 的 Hub 设置里, 不碰它自己的配置文件 */
    settings: { via: 'launch-flags', keys: ['model', 'effort'] },
    planTier: { source: null, verified: 'unknown' },
    upgradeHint: 'agy update',
  },
  opencode: {
    vendor: 'opencode', streamFormat: 'opencode-json',
    resume: { supported: true, how: 'opencode run --session <id>', verified: 'docs' }, pause: 'resume',
    usage: { fields: ['input', 'cachedInput', 'output'], verified: 'recorded' },
    quota: { source: null, verified: 'unknown' }, settings: { via: 'none', keys: [] }, planTier: { source: null, verified: 'unknown' },
    upgradeHint: 'npm i -g opencode-ai@latest',
  },
  pi: {
    vendor: 'pi', streamFormat: 'pi-json',
    resume: { supported: false, verified: 'unknown' }, pause: 'handoff',
    usage: { fields: ['input', 'cachedInput', 'output'], verified: 'recorded' },
    quota: { source: null, verified: 'unknown' }, settings: { via: 'none', keys: [] }, planTier: { source: null, verified: 'unknown' },
    upgradeHint: 'npm i -g @earendil-works/pi-coding-agent@latest',
  },
  kimi: {
    vendor: 'kimi', streamFormat: 'kimi-stream-json',
    /* 录到过 session.resume_hint 事件 (带 session_id), 续上的命令行参数还没核对 */
    resume: { supported: true, verified: 'recorded' }, pause: 'resume',
    usage: { fields: [], verified: 'recorded' },
    quota: { source: null, verified: 'unknown' }, settings: { via: 'none', keys: [] }, planTier: { source: null, verified: 'unknown' },
    upgradeHint: 'npm i -g @moonshot-ai/kimi-code@latest',
  },
  cline: {
    vendor: 'cline', streamFormat: 'cline-json',
    resume: { supported: false, verified: 'unknown' }, pause: 'handoff',
    usage: { fields: [], verified: 'recorded' },
    quota: { source: null, verified: 'unknown' }, settings: { via: 'none', keys: [] }, planTier: { source: null, verified: 'unknown' },
    upgradeHint: 'npm i -g cline@latest',
  },
  droid: {
    vendor: 'droid', streamFormat: 'droid-stream-json',
    resume: { supported: false, verified: 'unknown' }, pause: 'handoff',
    usage: { fields: [], verified: 'recorded' },
    quota: { source: null, verified: 'unknown' }, settings: { via: 'none', keys: [] }, planTier: { source: null, verified: 'unknown' },
    upgradeHint: 'droid update',
  },
};

// ── 版本 ────────────────────────────────────────────────────────────────

/** 从 `codex-cli 0.144.5` / `1.5.10` / `2.1.3 (Claude Code)` 里取出 x.y.z */
export function parseSemver(text: string | undefined): [number, number, number] | null {
  const m = /(\d+)\.(\d+)(?:\.(\d+))?/.exec(text ?? '');
  return m ? [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)] : null;
}

export function compareVersions(a: string, b: string): number {
  const x = parseSemver(a);
  const y = parseSemver(b);
  if (!x || !y) return 0;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}

export type VersionGate =
  | { ok: true; version?: string }
  | { ok: false; code: 'too-old'; version: string; minVersion: string; message: string };

/**
 * CLI 版本太旧 → 一句话说清升级命令, 不去乱解析。
 *   版本串认不出 (CLI 改了 --version 的输出) 不拦: 那不能说明它旧, 交给 formatGuard 看实际输出。
 */
export function versionGate(vendor: DirectorVendor, versionText: string | undefined): VersionGate {
  const row = CAPABILITIES[vendor];
  const v = parseSemver(versionText);
  const version = v ? v.join('.') : undefined;
  if (!row.minVersion || !version) return { ok: true, version };
  if (compareVersions(version, row.minVersion) >= 0) return { ok: true, version };
  return {
    ok: false, code: 'too-old', version, minVersion: row.minVersion,
    message: `${vendorLabel(vendor)} ${version} 太旧，Mevrel 需要 ${row.minVersion} 以上才认得它的输出。升级：${row.upgradeHint}`,
  };
}

export function vendorLabel(v: DirectorVendor): string {
  return ({ codex: 'Codex', claude: 'Claude Code', antigravity: 'Antigravity', opencode: 'OpenCode', pi: 'Pi', kimi: 'Kimi Code', cline: 'Cline', droid: 'Droid' } as const)[v];
}

// ── 输出格式变了 ────────────────────────────────────────────────────────

/** 至少这么多行 JSON 一条都没认出来, 才判「格式变了」(少于这个可能只是它启动就失败了) */
const FORMAT_GUARD_MIN_JSON_LINES = 4;

export type FormatGuard = {
  /** 每一行输出: 是不是 JSON、解析器有没有从里面认出东西 */
  note(isJson: boolean, recognized: boolean): void;
  /** 收尾时: null = 正常; 否则是给人看的一句话 */
  verdict(label: string, version?: string): string | null;
};

export function createFormatGuard(): FormatGuard {
  let jsonLines = 0;
  let recognized = 0;
  return {
    note(isJson, rec) {
      if (isJson) jsonLines += 1;
      if (rec) recognized += 1;
    },
    verdict(label, version) {
      if (recognized > 0 || jsonLines < FORMAT_GUARD_MIN_JSON_LINES) return null;
      return `${label}${version ? ` ${version}` : ''} 的输出格式变了，Mevrel 一条都认不出（${jsonLines} 行 JSON），这次不算完成。先升级 Mevrel；还不行就把 ${label} 换回上一个版本。`;
    },
  };
}
