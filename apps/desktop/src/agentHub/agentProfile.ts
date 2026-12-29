
import { execFile, execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as zlib from 'node:zlib';
import { zstdAllFrames } from '../director/agentLocalUsage.js';
import { claudeStateFile, defaultConfigDir, listAccounts, preferredAccount, type DirectorVendor } from '../director/vendors.js';
import { decodeJwtPayload, detectLogin } from '../director/login.js';
import { readAgentSettings, SETTINGS_WHITELIST, SETTING_LABEL, type SettingName } from '../director/settingsProxy.js';
import { zcodeInfo, type Meter, type Region } from './accountInfo.js';

export type ProfileSetting = { key: SettingName; label: string; value: string | null; options?: readonly string[]; free?: boolean; kind?: 'int' | 'bool'; advanced?: boolean; unsettable?: boolean };
export type ProfileSession = { id: string; title: string; cwd: string | null; startedAt: number | null; lastAt: number; running: boolean; source?: string };
export type AgentProfile = {
  agent: 'codex' | 'claude_code' | 'antigravity' | 'workbuddy' | 'zcode' | 'deepseek_harness' | 'kimi_code' | (string & {});
  configDir: string;
  files: Array<{ label: string; path: string; exists: boolean }>;
  identity: { email?: string; plan?: string; org?: string; role?: string; authKind: string; loggedIn: string; note?: string; region?: Region; planEndsAt?: number };
  /** 11-27 客户端自己报的额度 (ZCode 每日 token 桶 …) */
  meters?: Meter[];
  metersAt?: number;
  settings: ProfileSetting[];
  lists: Array<{ id: string; title: string; items: Array<{ name: string; detail?: string; off?: boolean; fields?: Record<string, string> }> }>;
  sessions: ProfileSession[];
  running: number;
  /** E-09 这家能选的模型 (Codex: models_cache.json + 渠道的 model_catalog_json), 带各自支持的推理档和上下文 */
  models?: Array<{ id: string; efforts: string[]; context?: number }>;
};

/** Codex 的模型清单: 它自己缓存的官方清单 + 配置里指的渠道清单 (只取名字 / 推理档 / 上下文) */
function codexModels(configDir: string, catalogPath?: string): NonNullable<AgentProfile['models']> {
  const out = new Map<string, { id: string; efforts: string[]; context?: number }>();
  for (const f of [catalogPath, path.join(configDir, 'models_cache.json')]) {
    if (!f) continue;
    const j = readJson(f.replace(/^~(?=\/)/, os.homedir()));
    const arr = Array.isArray(j) ? j : Array.isArray(j?.models) ? j.models : [];
    for (const m of arr) {
      const id = typeof m?.slug === 'string' ? m.slug : typeof m?.id === 'string' ? m.id : null;
      if (!id || out.has(id)) continue;
      const lv = Array.isArray(m.supported_reasoning_levels) ? m.supported_reasoning_levels : [];
      out.set(id, { id, efforts: lv.map((x: any) => (typeof x === 'string' ? x : x?.effort)).filter((x: unknown): x is string => typeof x === 'string'), ...(typeof m.context_window === 'number' ? { context: m.context_window } : {}) });
    }
  }
  return [...out.values()];
}

const HEAD = 64 * 1024;
const RUNNING_MS = 90_000;

/*
 * I-01 会话页一次要几百个: 每个文件解析一次头部 (标题 / 目录) 后按「路径 + 修改时间」缓存,
 * 之后只有改过的文件才重读。在跑 / 最后时间每次现算。
 */
const sessCache = new Map<string, { m: number; s: ProfileSession }>();
function cachedSession(f: string, m: number, now: number, parse: () => ProfileSession): ProfileSession {
  const c = sessCache.get(f);
  if (c && c.m === m) return { ...c.s, lastAt: m, running: now - m < RUNNING_MS };
  const s = parse();
  sessCache.set(f, { m, s });
  if (sessCache.size > 3000) sessCache.delete(sessCache.keys().next().value as string);
  return s;
}

function readJson(file: string): any { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return undefined; } }
function readText(file: string): string | null { try { return fs.readFileSync(file, 'utf8'); } catch { return null; } }
function head(file: string, bytes = HEAD): string {
  try {
    const fd = fs.openSync(file, 'r');
    try { const b = Buffer.alloc(bytes); const n = fs.readSync(fd, b, 0, bytes, 0); return b.toString('utf8', 0, n); } finally { fs.closeSync(fd); }
  } catch { return ''; }
}
const hostOf = (u: unknown) => { try { return new URL(String(u)).host; } catch { return ''; } };
/* 改名 Mevrel: 老会话里还是 Mentonte / Neox, 都认 */
const TEAM_PREAMBLE = /^You are one member of a team coordinated by (?:Mevrel|Mentonte|Neox)\..*?\(no claims you did not verify\)\.\s*/s;
export const stripTeamPreamble = (s: string): string => s.replace(TEAM_PREAMBLE, '').trim() || s;
const clip = (raw: string, n = 80) => { const s = stripTeamPreamble(raw); return s.length > n ? `${s.slice(0, n - 1)}…` : s; };

/** 用户输入里像「系统注入」的那些不当标题 (<system-reminder>、环境说明、AGENTS.md 全文…) */
function looksInjected(t: string): boolean {
  const s = t.trimStart();
  /* 11-28 晚: Claude Code 上下文满了接着开的会话, 第一条「用户消息」是它自己写的摘要 —— 不当标题 */
  return !s || s.startsWith('<') || s.startsWith('# AGENTS.md') || s.startsWith('Caveat:') || /^<environment_context>/.test(s)
    || s.startsWith('This session is being continued from a previous conversation');
}
/** 内容数组里第一段文字原样 (不滤注入, 用来认斜杠命令 / 续接摘要) */
function firstRaw(content: unknown): string | null {
  if (!Array.isArray(content)) return null;
  for (const c of content) if (typeof c?.text === 'string') return c.text;
  return null;
}
function firstText(content: unknown): string | null {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    for (const c of content) {
      const t = typeof c?.text === 'string' ? c.text : typeof c?.input_text === 'string' ? c.input_text : null;
      if (t && !looksInjected(t)) return t;
    }
  }
  return null;
}

/** 极简 TOML: 表名 + 「键 = "值"」(够认配置项和清单) */
export function tomlTables(text: string): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = { '': {} };
  let table = '';
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const t = /^\[([^\]]+)\]$/.exec(line);
    if (t) { table = t[1].trim(); out[table] ??= {}; continue; }
    const kv = /^([A-Za-z0-9_."-]+)\s*=\s*(.+)$/.exec(line);
    if (!kv) continue;
    let v = kv[2].trim();
    const q = /^"((?:[^"\\]|\\.)*)"/.exec(v) ?? /^'([^']*)'/.exec(v);
    v = q ? q[1] : v.replace(/\s+#.*$/, '');
    out[table][kv[1].replace(/^"|"$/g, '')] = v;
  }
  return out;
}
/** [a.b.c] 里第二段 (mcp_servers.<名>.env 也算 <名>) */
const subNames = (t: Record<string, unknown>, prefix: string) =>
  [...new Set(Object.keys(t).filter((k) => k.startsWith(`${prefix}.`)).map((k) => k.slice(prefix.length + 1).split('.')[0].replace(/^"|"$/g, '')))];

function settingsOf(vendor: DirectorVendor, configDir: string): ProfileSetting[] {
  const spec = SETTINGS_WHITELIST[vendor] ?? {};
  const { values } = readAgentSettings({ vendor, configDir });
  return (Object.keys(spec) as SettingName[]).map((k) => ({
    key: k, label: SETTING_LABEL[k], value: values[k] ?? null,
    ...(spec[k]?.values ? { options: spec[k]!.values } : spec[k]?.kind === 'bool' ? { options: ['true', 'false'] } : { free: true }),
    ...(spec[k]?.kind ? { kind: spec[k]!.kind } : {}), ...(spec[k]?.advanced ? { advanced: true } : {}), ...(spec[k]?.unsettable ? { unsettable: true } : {}),
  }));
}

/** 各家在本机跑着的进程数 (Agent Hub 列表的「在跑」标签); 一次 ps */
const PROC_RE: Record<string, RegExp> = {
  codex: /(^|\/)codex(\s|$)(?!app-server)/,
  /* 新版装的是 claude.exe (原生包), 老版是 claude */
  claude_code: /(^|\/)claude(\.exe)?(\s|$)/,
  antigravity: /(^|\/)agy(\s|$)(?!.*--bg-updater)/,
  kimi_code: /(^|\/)kimi(\s|$)/,
  opencode: /(^|\/)opencode(\s|$)/,
  pi: /(^|\/)pi(\s|$)/,
  deepseek_harness: /(^|\/)dsh(\s|$)/,
};
/* 11-28 晚: 只有 1 个会话, 列表写 4 —— Claude Code 的后台常驻 (daemon)、终端宿主 (bg-pty-host, 还有一个备用的)、
 * MCP 子进程都是同一个名字。这些不是「一个在跑的会话」, 不数 */
const HELPER_RE: Record<string, RegExp> = {
  claude_code: /\s(daemon|mcp|update|doctor|--version|-v|(--)?bg-[\w-]+)(\s|$)/,
};
/** 一份 `ps -Axo args=` 输出 → 每家几个在跑的会话进程 (纯函数, 有单测) */
export function countAgentProcessLines(lines: string[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [id, re] of Object.entries(PROC_RE)) {
    const helper = HELPER_RE[id];
    out[id] = lines.filter((l) => re.test(l) && !(helper && helper.test(l))).length;
  }
  return out;
}
let psSnap: { at: number; lines: string[] } | null = null;
let psInflight: Promise<string[]> | null = null;
function refreshPs(): Promise<string[]> {
  if (psInflight) return psInflight;
  psInflight = new Promise<string[]>((resolve) => {
    execFile('ps', ['-Axo', 'args='], { encoding: 'utf8', timeout: 2000, maxBuffer: 16 << 20 }, (err, stdout) => {
      const lines = err && !stdout ? (psSnap?.lines ?? []) : String(stdout ?? '').split('\n').filter((l) => !/\bps -Axo\b/.test(l));
      psSnap = { at: Date.now(), lines };
      resolve(lines);
    });
  }).finally(() => { psInflight = null; });
  return psInflight;
}
function psLinesCached(): string[] {
  if (!psSnap || Date.now() - psSnap.at > 3000) void refreshPs();
  return psSnap?.lines ?? [];
}
async function psLines(): Promise<string[]> {
  if (psSnap && Date.now() - psSnap.at <= 3000) return psSnap.lines;
  return refreshPs();
}

export function countAgentProcesses(): Record<string, number> {
  return countAgentProcessLines(psLinesCached());
}
export async function countAgentProcessesAsync(): Promise<Record<string, number>> {
  return countAgentProcessLines(await psLines());
}

function runningCount(re: RegExp): number {
  return psLinesCached().filter((l) => re.test(l)).length;
}

// ── Codex ──────────────────────────────────────────────────────────────────

function codexSessions(home: string, limit: number, now: number): ProfileSession[] {
  const files: Array<{ f: string; m: number }> = [];
  for (let d = 0; d < 30 && files.length < limit * 3; d++) {
    const t = new Date(now - d * 86_400_000);
    const dir = path.join(home, 'sessions', String(t.getFullYear()), String(t.getMonth() + 1).padStart(2, '0'), String(t.getDate()).padStart(2, '0'));
    let names: string[] = [];
    try { names = fs.readdirSync(dir); } catch { continue; }
    for (const n of names) if (n.startsWith('rollout-') && n.endsWith('.jsonl')) { try { files.push({ f: path.join(dir, n), m: fs.statSync(path.join(dir, n)).mtimeMs }); } catch { /* 刚被删 */ } }
  }
  return files.sort((a, b) => b.m - a.m).slice(0, limit).map(({ f, m }) => cachedSession(f, m, now, () => {
    let id = path.basename(f).replace(/^rollout-.*?-([0-9a-f-]{36})\.jsonl$/, '$1');
    let cwd: string | null = null; let startedAt: number | null = null; let title: string | null = null; let source: string | undefined;
    for (const line of head(f).split('\n')) {
      if (!line) continue;
      let j: any; try { j = JSON.parse(line); } catch { continue; }
      const p = j?.payload;
      if (j?.type === 'session_meta' && p) {
        if (typeof p.id === 'string') id = p.id;
        if (typeof p.cwd === 'string') cwd = p.cwd;
        const t = Date.parse(String(p.timestamp ?? j.timestamp ?? '')); if (Number.isFinite(t)) startedAt = t;
        if (typeof p.source === 'string') source = p.source; else if (p.source && typeof p.source === 'object') source = Object.keys(p.source)[0];
      } else if (!title && j?.type === 'response_item' && p?.type === 'message' && p.role === 'user') {
        const t = firstText(p.content); if (t) title = t;
      }
      if (title && cwd) break;
    }
    return { id, title: clip((title ?? '').replace(/\s+/g, ' ').trim() || '（没有标题）'), cwd, startedAt, lastAt: m, running: now - m < RUNNING_MS, ...(source ? { source } : {}) };
  }));
}

export function codexProfile(configDir = defaultConfigDir('codex'), now = Date.now()): AgentProfile {
  const cfgFile = path.join(configDir, 'config.toml');
  const t = tomlTables(readText(cfgFile) ?? '');
  const account = listAccounts('codex').find((a) => path.resolve(a.configDir) === path.resolve(configDir)) ?? { vendor: 'codex' as const, configDir, id: `codex:${configDir}` };
  const login = detectLogin(account as never);
  /* id_token 负载里的 email / 档位 (只解负载, 不碰 access / refresh token) */
  const claims = decodeJwtPayload(readJson(path.join(configDir, 'auth.json'))?.tokens?.id_token);
  const email = typeof claims?.email === 'string' ? claims.email : undefined;
  /* fields 给编辑表单预填: 只有名字 / 地址 / 密钥变量名 / 协议, 没有密钥值 */
  const providers = subNames(t, 'model_providers').map((n) => {
    const p = t[`model_providers.${n}`] ?? {};
    return { name: n, detail: [p.name, hostOf(p.base_url)].filter(Boolean).join(' · ') || undefined, fields: { display: p.name ?? '', base_url: p.base_url ?? '', env_key: p.env_key ?? '', wire_api: p.wire_api ?? '' } };
  });
  const mcp = subNames(t, 'mcp_servers').map((n) => ({ name: n, detail: t[`mcp_servers.${n}`]?.command ?? hostOf(t[`mcp_servers.${n}`]?.url) ?? undefined, ...(t[`mcp_servers.${n}`]?.enabled === 'false' ? { off: true } : {}) }));
  const profiles = subNames(t, 'profiles').map((n) => ({ name: n, detail: t[`profiles.${n}`]?.model }));
  const trusted = Object.keys(t).filter((k) => k.startsWith('projects.') && t[k].trust_level === 'trusted').length;
  return {
    agent: 'codex', configDir,
    files: [{ label: 'config.toml', path: cfgFile, exists: fs.existsSync(cfgFile) }, { label: 'AGENTS.md', path: path.join(configDir, 'AGENTS.md'), exists: fs.existsSync(path.join(configDir, 'AGENTS.md')) }],
    identity: { ...(email ? { email } : {}), ...(login.plan ? { plan: login.plan } : {}), authKind: login.authKind, loggedIn: login.loggedIn, ...(login.note ? { note: login.note } : {}) },
    settings: settingsOf('codex', configDir),
    lists: [
      { id: 'providers', title: '渠道', items: providers },
      { id: 'profiles', title: '配置档', items: profiles },
      { id: 'mcp', title: 'MCP 服务', items: mcp },
      { id: 'trust', title: '受信任的项目', items: trusted ? [{ name: `${trusted} 个`, detail: 'projects.*.trust_level = trusted' }] : [] },
    ],
    sessions: codexSessions(configDir, 60, now),
    running: runningCount(/(^|\/)codex(\s|$)/),
    models: codexModels(configDir, t['']?.model_catalog_json),
  };
}

// ── Claude Code ────────────────────────────────────────────────────────────

function claudeSessions(configDir: string, limit: number, now: number): ProfileSession[] {
  const root = path.join(configDir, 'projects');
  const files: Array<{ f: string; m: number }> = [];
  let projects: string[] = [];
  try { projects = fs.readdirSync(root); } catch { return []; }
  for (const p of projects) {
    let names: string[] = [];
    try { names = fs.readdirSync(path.join(root, p)); } catch { continue; }
    for (const n of names) if (n.endsWith('.jsonl')) { try { files.push({ f: path.join(root, p, n), m: fs.statSync(path.join(root, p, n)).mtimeMs }); } catch { /* 刚被删 */ } }
  }
  return files.sort((a, b) => b.m - a.m).slice(0, limit).map(({ f, m }) => cachedSession(f, m, now, () => {
    let cwd: string | null = null; let startedAt: number | null = null; let title: string | null = null; let summary: string | null = null;
    /* 11-28 晚: 只敲过斜杠命令 (/clear、/model) 的会话原来写「（没有标题）」—— 退一步用那条命令当标题 */
    let command: string | null = null;
    let continued = false;
    /* 11-28 晚: 有的会话开头 64KB 全是文件快照 (file-history-snapshot), 一条用户消息都没有 → 读不到标题就再多读到 1MB */
    const scan = (text: string) => { for (const line of text.split('\n')) {
      if (!line) continue;
      let j: any; try { j = JSON.parse(line); } catch { continue; }
      if (j?.type === 'summary' && typeof j.summary === 'string') summary = j.summary;
      if (!command && j?.type === 'user') { const raw = typeof j.message?.content === 'string' ? j.message.content : firstRaw(j.message?.content); const m = raw ? /<command-name>\s*(\/[^<\s]+)\s*<\/command-name>/.exec(raw) : null; if (m) command = m[1]; }
      if (!continued && j?.type === 'user') { const raw = typeof j.message?.content === 'string' ? j.message.content : firstRaw(j.message?.content); if (raw?.trimStart().startsWith('This session is being continued')) continued = true; }
      if (typeof j?.cwd === 'string' && !cwd) cwd = j.cwd;
      if (j?.type === 'user' && !startedAt) { const t = Date.parse(String(j.timestamp ?? '')); if (Number.isFinite(t)) startedAt = t; }
      if (!title && j?.type === 'user' && j.message?.role === 'user' && !j.isMeta) { const t = firstText(j.message.content); if (t && !looksInjected(t)) title = t; }
      /* C-23 WorkBuddy 桌面 App: 标题是 {type:'ai-title', aiTitle}, 用户消息是 {type:'message', role:'user', content:[{type:'input_text', text}]} */
      if (j?.type === 'ai-title' && typeof j.aiTitle === 'string' && j.aiTitle.trim()) summary = j.aiTitle;
      if (!title && j?.type === 'message' && j.role === 'user') { const t = firstText(j.content); if (t && !looksInjected(t)) title = t; }
      if (j?.type === 'message' && j.role === 'user' && !startedAt) { const t = Number(j.timestamp); if (Number.isFinite(t) && t > 0) startedAt = t < 1e12 ? t * 1000 : t; }
      if (title && cwd) break;
    } };
    scan(head(f));
    if (!title && !summary) scan(head(f, 1024 * 1024));
    /* Neox 派过来的活, 第一句是派活前言「You are one member of a team…」—— 跟 DSH 一样取「任务：」那行 */
    if (title && /^You are one member of a team coordinated by (?:Mevrel|Mentonte|Neox)/.test(title)) title = dshTitleOf(title) ?? title;
    const fallback = continued ? '（接着上一段对话）' : command ?? '（没有标题）';
    return { id: path.basename(f, '.jsonl'), title: clip((summary ?? title ?? '').replace(/\s+/g, ' ').trim() || fallback), cwd, startedAt, lastAt: m, running: now - m < RUNNING_MS };
  }));
}

/** I-01 会话页: 比概览多得多 (默认 400), 同一套读法 + 缓存 */
export function listAgentSessions(agent: 'codex' | 'claude_code' | 'antigravity' | 'workbuddy' | 'zcode' | 'deepseek_harness' | 'kimi_code' | 'opencode' | 'pi', configDir: string, limit = 400, now = Date.now()): ProfileSession[] {
  const n = Math.max(1, Math.min(1000, limit));
  if (agent === 'kimi_code') return kimiSessions(kimiHome(), n, now);
  if (agent === 'opencode') return opencodeSessions(path.join(opencodeDirs().data, 'opencode.db'), n, now);
  if (agent === 'pi') return piSessions(piHome(), n, now);
  /* C-23 WorkBuddy: 命令行 (~/.codebuddy) + 桌面 App (~/.workbuddy), 两边都是 projects/<目录>/<id>.jsonl, 合起来按最近排 */
  if (agent === 'workbuddy') {
    const all = [...claudeSessions(path.join(os.homedir(), '.codebuddy'), n, now), ...claudeSessions(path.join(os.homedir(), '.workbuddy'), n, now)];
    const seen = new Set<string>();
    return all.filter((s) => (seen.has(s.id) ? false : (seen.add(s.id), true))).sort((a, b) => b.lastAt - a.lastAt).slice(0, n);
  }
  if (agent === 'zcode') return zcodeSessions(path.join(os.homedir(), '.zcode', 'cli', 'db', 'db.sqlite'), n, now);
  if (agent === 'deepseek_harness') return dshProfile(undefined, now, n).sessions;
  if (agent === 'codex') return codexSessions(configDir, n, now);
  if (agent === 'claude_code') return claudeSessions(configDir, n, now);
  return agySessions(configDir, n, now);
}

export function claudeProfile(configDir = defaultConfigDir('claude'), now = Date.now()): AgentProfile {
  const settingsFile = path.join(configDir, 'settings.json');
  const s = readJson(settingsFile) ?? {};
  const stateFile = claudeStateFile(configDir);
  const st = readJson(stateFile) ?? {};
  const o = st.oauthAccount && typeof st.oauthAccount === 'object' ? st.oauthAccount : {};
  const account = listAccounts('claude').find((a) => path.resolve(a.configDir) === path.resolve(configDir)) ?? { vendor: 'claude' as const, configDir, id: `claude:${configDir}` };
  const login = detectLogin(account as never);
  const perms = s.permissions && typeof s.permissions === 'object' ? s.permissions : {};
  const env = s.env && typeof s.env === 'object' ? Object.keys(s.env) : [];
  const hooks = s.hooks && typeof s.hooks === 'object' ? Object.entries(s.hooks as Record<string, unknown[]>).map(([ev, arr]) => ({ name: ev, detail: Array.isArray(arr) ? `${arr.length} 组` : undefined })) : [];
  const mcp = st.mcpServers && typeof st.mcpServers === 'object'
    ? Object.entries(st.mcpServers as Record<string, any>).map(([n, v]) => ({ name: n, detail: v?.command ?? hostOf(v?.url) ?? v?.type }))
    : [];
  const projects = st.projects && typeof st.projects === 'object' ? Object.keys(st.projects).length : 0;
  return {
    agent: 'claude_code', configDir,
    files: [
      { label: 'settings.json', path: settingsFile, exists: fs.existsSync(settingsFile) },
      { label: 'CLAUDE.md', path: path.join(configDir, 'CLAUDE.md'), exists: fs.existsSync(path.join(configDir, 'CLAUDE.md')) },
      { label: '.claude.json', path: stateFile, exists: fs.existsSync(stateFile) },
    ],
    identity: {
      ...(typeof o.emailAddress === 'string' ? { email: o.emailAddress } : {}),
      ...(login.plan ? { plan: login.planTier ? `${login.plan} · ${login.planTier.replace(/^default_claude_/, '')}` : login.plan } : {}),
      ...(login.org?.name ? { org: login.org.name } : {}), ...(login.org?.role ? { role: login.org.role } : {}),
      authKind: login.authKind, loggedIn: login.loggedIn, ...(login.note ? { note: login.note } : {}),
    },
    settings: settingsOf('claude', configDir),
    lists: [
      { id: 'mcp', title: 'MCP 服务', items: mcp },
      { id: 'perms', title: '权限规则', items: [
        ...(Array.isArray(perms.allow) ? [{ name: `允许 ${perms.allow.length} 条`, detail: perms.allow.slice(0, 3).join(' · ') }] : []),
        ...(Array.isArray(perms.deny) ? [{ name: `拒绝 ${perms.deny.length} 条`, detail: perms.deny.slice(0, 3).join(' · ') }] : []),
      ] },
      { id: 'env', title: '环境变量', items: env.map((k) => ({ name: k })) },
      { id: 'hooks', title: 'Hooks', items: hooks },
      { id: 'projects', title: '用过的项目', items: projects ? [{ name: `${projects} 个`, detail: '.claude.json projects' }] : [] },
    ],
    sessions: claudeSessions(configDir, 60, now),
    running: countAgentProcesses().claude_code ?? 0,
  };
}

// ── Antigravity ────────────────────────────────────────────────────────────

/**
 * agy 登的是哪个 Google 账号: 它自己的日志里有一行 `applyAuthResult: email=…` (只取邮箱, 日志里别的不碰)。
 *   取最新一份日志的尾部。
 */
function agyEmail(configDir: string): string | undefined {
  for (const sub of ['antigravity-cli', 'antigravity']) {
    const dir = path.join(configDir, sub, 'log');
    let names: string[] = [];
    try { names = fs.readdirSync(dir).filter((n) => n.startsWith('cli-') && n.endsWith('.log')).sort().reverse(); } catch { continue; }
    for (const n of names.slice(0, 4)) {
      const m = /applyAuthResult: email=([^\s,]+@[^\s,]+)/.exec(head(path.join(dir, n), 256 * 1024));
      if (m) return m[1];
    }
  }
  return undefined;
}

/** agy 的会话: conversation_summaries.db (标题 / 工作区 / 最后改动); 用 sqlite3 命令行只读打开 (不依赖原生模块) */
function agySessions(configDir: string, limit: number, now: number): ProfileSession[] {
  const out: ProfileSession[] = [];
  for (const sub of ['antigravity-cli', 'antigravity']) {
    const db = path.join(configDir, sub, 'conversation_summaries.db');
    if (!fs.existsSync(db)) continue;
    try {
      const rows = execFileSync('sqlite3', ['-readonly', '-json', db, `select conversation_id as id, title, workspace_uris as w, last_modified_time as t, status from conversation_summaries order by last_modified_time desc limit ${limit}`], { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] });
      for (const r of JSON.parse(rows || '[]') as Array<{ id: string; title: string; w: string; t: string; status: string }>) {
        const uri = /file:\/\/[^\s",\]]+/.exec(String(r.w ?? ''))?.[0];
        let cwd: string | null = null;
        try { if (uri) cwd = decodeURIComponent(new URL(uri).pathname); } catch { /* 坏 uri */ }
        const lastAt = Date.parse(String(r.t).replace(' ', 'T').replace(/(\.\d{3})\d*/, '$1')) || 0;
        out.push({ id: r.id, title: clip(String(r.title || '').trim() || '（没有标题）'), cwd, startedAt: null, lastAt, running: now - lastAt < RUNNING_MS, source: sub === 'antigravity-cli' ? 'cli' : 'app' });
      }
    } catch { /* 没装 sqlite3 / 库被锁 */ }
  }
  return out.sort((a, b) => b.lastAt - a.lastAt).slice(0, limit);
}

export function antigravityProfile(configDir = defaultConfigDir('antigravity'), now = Date.now()): AgentProfile {
  const account = listAccounts('antigravity').find((a) => path.resolve(a.configDir) === path.resolve(configDir)) ?? { vendor: 'antigravity' as const, configDir, id: `antigravity:${configDir}` };
  const login = detectLogin(account as never);
  /* agy 1.5.x 的用户设置在 <~/.gemini>/config/config.json (userSettings); MCP 在同目录 mcp_config.json */
  const settingsFile = path.join(configDir, 'config', 'config.json');
  const mcpFile = path.join(configDir, 'config', 'mcp_config.json');
  const email = agyEmail(configDir);
  return {
    agent: 'antigravity', configDir,
    files: [
      { label: 'config.json', path: settingsFile, exists: fs.existsSync(settingsFile) },
      { label: 'mcp_config.json', path: mcpFile, exists: fs.existsSync(mcpFile) },
      { label: 'GEMINI.md', path: path.join(configDir, 'GEMINI.md'), exists: fs.existsSync(path.join(configDir, 'GEMINI.md')) },
    ],
    identity: { ...(email ? { email } : {}), authKind: email ? 'subscription' : login.authKind, loggedIn: email ? 'yes' : login.loggedIn, ...(login.note && !email ? { note: login.note } : {}) },
    settings: settingsOf('antigravity', configDir),
    lists: [],
    sessions: agySessions(configDir, 60, now),
    running: runningCount(/(^|\/)agy(\s|$)(?!.*--bg-updater)/),
  };
}

/**
 * D-10 登录是不是坏了: 看这个账号最近一个会话的尾巴里有没有鉴权失败 (CLI 自己写进会话记录的报错原文)。
 *   只读最新那一个文件的最后 64 KB; 出了错之后又有正常回复的不算 (已经好了)。
 */
const AUTH_ERR: Record<string, RegExp> = {
  claude_code: /OAuth token has expired|authentication_error|Invalid API key|Please run \/login|invalid x-api-key/i,
  codex: /401 Unauthorized|access token could not be refreshed|refresh_token_reused|token_expired|Please (re-)?authenticate|not logged in/i,
};
export function accountAuthTrouble(agent: string, configDir: string, now = Date.now()): string | null {
  const re = AUTH_ERR[agent];
  if (!re) return null;
  const s = agent === 'codex' ? codexSessions(configDir, 1, now)[0] : claudeSessions(configDir, 1, now)[0];
  if (!s || now - s.lastAt > 3 * 86_400_000) return null;
  const file = agent === 'codex' ? findCodexRollout(configDir, s.id) : path.join(configDir, 'projects', ...findClaudeProject(configDir, s.id));
  if (!file) return null;
  let tail = '';
  try {
    const st = fs.statSync(file);
    const n = Math.min(st.size, 64 * 1024);
    const fd = fs.openSync(file, 'r');
    try { const b = Buffer.alloc(n); fs.readSync(fd, b, 0, n, st.size - n); tail = b.toString('utf8'); } finally { fs.closeSync(fd); }
  } catch { return null; }
  const m = re.exec(tail);
  if (!m) return null;
  /* 报错之后还有正常的回复 = 已经恢复 */
  const after = tail.slice(m.index + m[0].length);
  if (agent === 'claude_code' ? /"type":"assistant"[^\n]*"usage"/.test(after) : /"type":"token_count"|"token_count"/.test(after)) return null;
  return m[0];
}
function findCodexRollout(home: string, id: string): string | null {
  for (let d = 0; d < 4; d++) {
    const t = new Date(Date.now() - d * 86_400_000);
    const dir = path.join(home, 'sessions', String(t.getFullYear()), String(t.getMonth() + 1).padStart(2, '0'), String(t.getDate()).padStart(2, '0'));
    try { const f = fs.readdirSync(dir).find((n) => n.includes(id)); if (f) return path.join(dir, f); } catch { /* 那天没有 */ }
  }
  return null;
}
function findClaudeProject(configDir: string, id: string): string[] {
  try {
    for (const p of fs.readdirSync(path.join(configDir, 'projects'))) if (fs.existsSync(path.join(configDir, 'projects', p, `${id}.jsonl`))) return [p, `${id}.jsonl`];
  } catch { /* 没有 */ }
  return ['__none__'];
}

/**
 * E-07 原始配置文件给界面只读看: 密钥一律打码 (键名像 key / token / secret / password / auth 的值, 以及长得像密钥的串)。
 *   只给文件开头 64 KB; 打码在主进程做, 明文不出主进程。
 */
export function redactConfigText(text: string): string {
  /* 不认裸的 auth (preferred_auth_method = "chatgpt" 这种不是密钥); AUTH_TOKEN 靠 token 命中 */
  const SECRET_KEY = /(api[_-]?key|token|secret|password|passwd|authorization|bearer|credential|cookie)/i;
  const LOOKS_SECRET = /\b(sk-[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9]{10,}|xox[abp]-[A-Za-z0-9-]{10,}|eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+|AIza[0-9A-Za-z_-]{20,})\b/g;
  return text.split('\n').map((line) => {
    /* TOML / env: key = "value"; JSON: "key": "value" */
    const m = /^(\s*"?([\w.-]+)"?\s*[:=]\s*)(".*?"|'.*?'|[^,\s#]+)(.*)$/.exec(line);
    if (m && SECRET_KEY.test(m[2]) && !/^(true|false|\d+|\[|\{)$/.test(m[3])) return `${m[1]}"•••"${m[4]}`;
    return line.replace(LOOKS_SECRET, '•••');
  }).join('\n');
}
export function rawConfig(agent: string, configDir: string): { file: string; text: string; truncated: boolean } | null {
  const home = os.homedir();
  const file = agent === 'codex' ? path.join(configDir, 'config.toml') : agent === 'claude_code' ? path.join(configDir, 'settings.json') : agent === 'antigravity' ? path.join(configDir, 'config', 'config.json')
    /* 11-27 只有本机一份的几家: 位置固定, 不看传进来的目录 */
    : agent === 'kimi_code' ? path.join(kimiHome(), 'config.toml')
    : agent === 'opencode' ? (['opencode.jsonc', 'opencode.json'].map((n) => path.join(opencodeDirs().config, n)).find((f) => fs.existsSync(f)) ?? null)
    : agent === 'pi' ? path.join(piHome(), 'models.json')
    : agent === 'workbuddy' ? path.join(home, '.codebuddy', 'settings.json')
      : agent === 'zcode' ? path.join(home, '.zcode', 'v2', 'provider_config.json')
        : agent === 'deepseek_harness' ? path.join(process.env.DSH_HOME || path.join(home, '.dsh'), 'profiles', 'headless', 'cordis.patch.yml')
          : null;
  if (!file) return null;
  let text = '';
  let truncated = false;
  try { const st = fs.statSync(file); truncated = st.size > HEAD; text = head(file); } catch { return { file, text: '', truncated: false }; }
  return { file, text: redactConfigText(text), truncated };
}

/** 只要邮箱 (账号列表用, 不读会话 / 不数进程) */
export function accountEmail(agent: string, configDir: string): string | null {
  try {
    if (agent === 'codex') { const c = decodeJwtPayload(readJson(path.join(configDir, 'auth.json'))?.tokens?.id_token); return typeof c?.email === 'string' ? c.email : null; }
    if (agent === 'claude_code') { const o = readJson(claudeStateFile(configDir))?.oauthAccount; return typeof o?.emailAddress === 'string' ? o.emailAddress : null; }
    if (agent === 'antigravity') return agyEmail(configDir) ?? null;
  } catch { /* 读不到 */ }
  return null;
}


/** WorkBuddy 的 CodeBuddy CLI: 跟 Claude Code 同一套目录 (~/.codebuddy/projects/<项目>/<会话>.jsonl) */
export function workbuddyProfile(dir = path.join(os.homedir(), '.codebuddy'), now = Date.now()): AgentProfile {
  /* CLI 的 local_storage + 桌面 App 的 (~/.workbuddy, 跟 CLI 目录同级) 有存东西 = 登过 */
  const count = (d: string) => { try { return fs.readdirSync(d).filter((n) => n.endsWith('.info')).length; } catch { return 0; } };
  const stored = count(path.join(dir, 'local_storage')) + count(path.join(path.dirname(dir), '.workbuddy', 'local_storage'));
  return {
    agent: 'workbuddy',
    configDir: dir,
    files: [
      { label: 'settings.json', path: path.join(dir, 'settings.json'), exists: fs.existsSync(path.join(dir, 'settings.json')) },
      { label: 'CODEBUDDY.md', path: path.join(dir, 'CODEBUDDY.md'), exists: fs.existsSync(path.join(dir, 'CODEBUDDY.md')) },
      { label: '.mcp.json', path: path.join(dir, '.mcp.json'), exists: fs.existsSync(path.join(dir, '.mcp.json')) },
    ],
    identity: process.env.CODEBUDDY_API_KEY
      ? { authKind: 'apiKey', loggedIn: 'yes', note: 'CODEBUDDY_API_KEY', region: 'cn' }
      : { authKind: stored ? 'subscription' : 'none', loggedIn: stored ? 'yes' : 'no', plan: 'WorkBuddy', region: 'cn', org: '腾讯', note: stored ? undefined : '打开 WorkBuddy 客户端登录' },
    settings: [],
    lists: [],
    sessions: claudeSessions(dir, 60, now),
    running: 0,
  };
}

function sqliteJson(dbFile: string, sql: string): unknown[] {
  for (const uri of [`file:${dbFile}?mode=ro`, `file:${dbFile}?immutable=1`]) {
    try {
      const out = execFileSync('sqlite3', ['-json', uri, sql], { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] });
      return JSON.parse(out || '[]') as unknown[];
    } catch { /* 换下一种打开方式 */ }
  }
  return [];
}

/** ZCode: CLI 的会话在 ~/.zcode/cli/db/db.sqlite 的 session 表; 桌面 App 的任务在 ~/.zcode/v2/tasks-index.sqlite 的 tasks 表 —— 两边合起来按最近排 */
function zcodeSessions(dbFile: string, limit: number, now: number, appIndex = path.join(path.dirname(path.dirname(path.dirname(dbFile))), 'v2', 'tasks-index.sqlite')): ProfileSession[] {
  const n = Math.max(1, Math.min(1000, limit));
  const ms = (t: number) => (t < 1e12 ? t * 1000 : t);
  const out: ProfileSession[] = [];
  if (fs.existsSync(dbFile)) {
    for (const r of sqliteJson(dbFile, `select id, title, directory as cwd, time_created as c, time_updated as u from session where parent_id is null order by time_updated desc limit ${n}`) as Array<{ id: string; title: string; cwd: string; c: number; u: number }>) {
      out.push({ id: r.id, title: clip(String(r.title || '').trim() || '（没有标题）'), cwd: r.cwd || null, startedAt: ms(r.c), lastAt: ms(r.u), running: now - ms(r.u) < RUNNING_MS });
    }
  }
  if (fs.existsSync(appIndex)) {
    /* created_at = 0 的是没发过消息的草稿, 不算 */
    for (const r of sqliteJson(appIndex, `select task_id as id, coalesce(nullif(title, ''), cli_title, '') as title, workspace_path as cwd, created_at as c, updated_at as u from tasks where deleted = 0 and archived = 0 and created_at > 0 order by updated_at desc limit ${n}`) as Array<{ id: string; title: string; cwd: string; c: number; u: number }>) {
      if (out.some((s) => s.id === r.id)) continue;
      out.push({ id: r.id, title: clip(String(r.title || '').trim() || '（没有标题）'), cwd: r.cwd || null, startedAt: ms(r.c), lastAt: ms(r.u), running: now - ms(r.u) < RUNNING_MS });
    }
  }
  return out.sort((a, b) => b.lastAt - a.lastAt).slice(0, n);
}
export function zcodeProfile(dir = path.join(os.homedir(), '.zcode'), now = Date.now()): AgentProfile {
  const z = zcodeInfo(path.dirname(dir));
  const loggedIn = z.loggedIn;
  const site = z.region === 'cn' ? '智谱 bigmodel.cn' : z.region === 'global' ? 'Z.ai' : null;
  return {
    meters: z.meters,
    metersAt: z.at,
    agent: 'zcode',
    configDir: dir,
    files: [
      { label: 'provider_config.json', path: path.join(dir, 'v2', 'provider_config.json'), exists: fs.existsSync(path.join(dir, 'v2', 'provider_config.json')) },
      { label: 'db.sqlite', path: path.join(dir, 'cli', 'db', 'db.sqlite'), exists: fs.existsSync(path.join(dir, 'cli', 'db', 'db.sqlite')) },
    ],
    identity: loggedIn
      ? { authKind: z.kind, loggedIn: 'yes', plan: z.plan ?? undefined, planEndsAt: z.planEndsAt, region: z.region ?? undefined, org: site ?? undefined }
      : { authKind: 'none', loggedIn: 'no', note: '还没登录 (国内智谱 / 海外 Z.ai)' },
    settings: [],
    lists: [],
    sessions: zcodeSessions(path.join(dir, 'cli', 'db', 'db.sqlite'), 60, now),
    running: 0,
  };
}

/**
 * DSH: 会话在 ~/.dsh/sessions/<工作目录编码>/session-<id>/session.v3.jsonl.zstd。
 * 目录名是工作目录把 / 换成 - (前后各两个 -), 有连字符的目录名还原不唯一 —— 只当显示用。标题不解压 (zstd), 用目录名。
 */
export function decodeDshDir(name: string): string {
  return name.replace(/^--/, '/').replace(/--$/, '').replace(/-/g, '/');
}
/** DSH 会话第一句: 解开 zstd 找第一条 user/message; Neox 派活的开头那段「You are one member of a team…」跳过, 有「任务：」行取那一行 (纯函数部分 dshTitleOf 有单测) */
export function dshTitleOf(text: string): string | null {
  let t = text.replace(/^You are one member of a team coordinated by (?:Mevrel|Mentonte|Neox)[^\n]*\n+/, '').trim();
  if (!t || looksInjected(t) || /^Current runtime context/.test(t)) return null;
  const task = /^(?:任务|Task)\s*[:：]\s*(.+)$/m.exec(t);
  if (task) t = task[1];
  return t.split('\n').map((l) => l.trim()).find(Boolean)?.replace(/\s+/g, ' ') ?? null;
}
function dshFirstPrompt(file: string): string | null {
  try {
    if (fs.statSync(file).size > 16 * 1024 * 1024) return null;
    /* zstd 在 Node 22.15+ / 23.8+ 才有 (Electron 40 带的是 24), 没有就退回目录名 */
    const unzstd = (zlib as unknown as { zstdDecompressSync?: (b: Buffer) => Buffer }).zstdDecompressSync;
    if (!unzstd) return null;
    /* 一帧帧追加写的; Electron 的 Node 24.15 只解第一帧, 用用量那边的逐帧解 */
    const text = zstdAllFrames(fs.readFileSync(file), unzstd).toString('utf8');
    /* 先取第一条用户消息; 没有才用 DSH 自己写的 session/title —— 它起标题的请求失败时会把报错当标题
     * (「当前网络的请求存在异常…」), 取第一句时又会把派活前言截成「You are one member of」 */
    let named: string | null = null;
    for (const line of text.split('\n')) {
      if (line.includes('"user/message"')) {
        let j: any; try { j = JSON.parse(line); } catch { continue; }
        const t = Array.isArray(j?.data?.content) ? j.data.content.find((c: any) => typeof c?.text === 'string')?.text : null;
        const title = t ? dshTitleOf(t) : null;
        if (title) return title;
      } else if (!named && line.includes('"session/title"')) {
        try { const t = JSON.parse(line)?.data?.title; if (typeof t === 'string' && !/^You are one member/.test(t)) named = dshTitleOf(t); } catch { /* 坏行 */ }
      }
    }
    if (named) return named;
  } catch { /* 读不了就退回目录名 */ }
  return null;
}

export function dshProfile(dir = process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), now = Date.now(), limit = 60): AgentProfile {
  const sessions: ProfileSession[] = [];
  let groups: string[] = [];
  try { groups = fs.readdirSync(path.join(dir, 'sessions')); } catch { /* 没跑过 */ }
  for (const g of groups) {
    let subs: string[] = [];
    try { subs = fs.readdirSync(path.join(dir, 'sessions', g)).filter((n) => n.startsWith('session-')); } catch { continue; }
    for (const s of subs) {
      let m = 0;
      try { m = fs.statSync(path.join(dir, 'sessions', g, s)).mtimeMs; } catch { continue; }
      const cwd = decodeDshDir(g);
      let logName = 'session.v4.jsonl.zstd';
      try { logName = fs.readdirSync(path.join(dir, 'sessions', g, s)).filter((n) => /^session\.v\d+\.jsonl\.zstd$/.test(n)).sort().pop() ?? logName; } catch { /* 读不了目录就按 v4 试 */ }
      const log = path.join(dir, 'sessions', g, s, logName);
      sessions.push(cachedSession(log, m, now, () => ({ id: s.replace(/^session-/, ''), title: clip(dshFirstPrompt(log) ?? (path.basename(cwd) || cwd)), cwd, startedAt: null, lastAt: m, running: now - m < RUNNING_MS })));
    }
  }
  return {
    agent: 'deepseek_harness',
    configDir: dir,
    files: [
      { label: 'headless/cordis.patch.yml', path: path.join(dir, 'profiles', 'headless', 'cordis.patch.yml'), exists: fs.existsSync(path.join(dir, 'profiles', 'headless', 'cordis.patch.yml')) },
      { label: 'web/cordis.patch.yml', path: path.join(dir, 'profiles', 'web', 'cordis.patch.yml'), exists: fs.existsSync(path.join(dir, 'profiles', 'web', 'cordis.patch.yml')) },
    ],
    identity: { authKind: process.env.DEEPSEEK_API_KEY ? 'apiKey' : 'unknown', loggedIn: 'unknown', note: '密钥在 Hub 的「网络与接口」里填, 派活时注入' },
    settings: [],
    lists: [],
    sessions: sessions.sort((a, b) => b.lastAt - a.lastAt).slice(0, limit),
    running: 0,
  };
}

/* ═══ L-06 Kimi Code (@moonshot-ai/kimi-code): ~/.kimi-code (KIMI_CODE_HOME) ═══
 *   config.toml: default_model + [providers.<名>] (type / base_url / api_key) + [models.<别名>] (provider / model / max_context_size)
 *   sessions/<wd_工作区>/session_<id>/state.json (id / cwd / createdAt / updatedAt / archived / title?)
 *   标题: state 里有 title 用它, 没有取 agents/main/wire.jsonl 头部第一条 turn.prompt 的文字 (只读头 64KB) */
export const kimiHome = () => process.env.KIMI_CODE_HOME || path.join(os.homedir(), '.kimi-code');

function kimiFirstPrompt(wire: string): string | null {
  let head = '';
  try {
    const fd = fs.openSync(wire, 'r');
    try { const b = Buffer.alloc(64 * 1024); head = b.subarray(0, fs.readSync(fd, b, 0, b.length, 0)).toString('utf8'); } finally { fs.closeSync(fd); }
  } catch { return null; }
  for (const line of head.split('\n')) {
    if (!line.includes('"turn.prompt"')) continue;
    try {
      const j = JSON.parse(line);
      const parts = Array.isArray(j.input) ? j.input : [];
      const text = parts.filter((p: any) => p?.type === 'text' && typeof p.text === 'string').map((p: any) => p.text).join(' ');
      if (text.trim()) return text.replace(/^You are one member of a team[^\n]*\n\n/, '').replace(/\s+/g, ' ').trim();
    } catch { /* 半行 */ }
  }
  return null;
}

export function kimiSessions(dir: string, limit: number, now: number): ProfileSession[] {
  const out: ProfileSession[] = [];
  let groups: string[] = [];
  try { groups = fs.readdirSync(path.join(dir, 'sessions')).filter((n) => n.startsWith('wd_')); } catch { return []; }
  for (const g of groups) {
    let subs: string[] = [];
    try { subs = fs.readdirSync(path.join(dir, 'sessions', g)).filter((n) => n.startsWith('session_')); } catch { continue; }
    for (const s of subs) {
      const sd = path.join(dir, 'sessions', g, s);
      const st = readJson(path.join(sd, 'state.json'));
      if (!st || st.archived === true) continue;
      const last = typeof st.updatedAt === 'number' ? st.updatedAt : 0;
      out.push({
        id: typeof st.id === 'string' ? st.id : s, cwd: typeof st.cwd === 'string' ? st.cwd : null,
        title: clip((typeof st.title === 'string' && st.title.trim()) || kimiFirstPrompt(path.join(sd, 'agents', 'main', 'wire.jsonl')) || '（没有标题）'),
        startedAt: typeof st.createdAt === 'number' ? st.createdAt : null, lastAt: last, running: now - last < RUNNING_MS,
      });
    }
  }
  return out.sort((a, b) => b.lastAt - a.lastAt).slice(0, Math.max(1, limit));
}

/** JSONC: 去掉字符串外的 // 和 /* *\/ 注释、尾逗号 (地址里的 // 在字符串里, 不能误删) */
export function parseJsonc(text: string): any {
  let out = '';
  let i = 0;
  let str = false;
  while (i < text.length) {
    const c = text[i];
    if (str) {
      out += c;
      if (c === '\\') { out += text[i + 1] ?? ''; i += 2; continue; }
      if (c === '"') str = false;
      i++; continue;
    }
    if (c === '"') { str = true; out += c; i++; continue; }
    if (c === '/' && text[i + 1] === '/') { while (i < text.length && text[i] !== '\n') i++; continue; }
    if (c === '/' && text[i + 1] === '*') { const e = text.indexOf('*/', i + 2); i = e < 0 ? text.length : e + 2; continue; }
    out += c; i++;
  }
  try { return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1')); } catch { return undefined; }
}

/* ═══ OpenCode: 配置 ~/.config/opencode/opencode.json(c), 数据 ~/.local/share/opencode (opencode.db 的 session 表, 毫秒) ═══ */
export const opencodeDirs = () => ({
  config: process.env.OPENCODE_CONFIG_DIR || path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'opencode'),
  data: path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'opencode'),
});
export function opencodeSessions(dbFile: string, limit: number, now: number): ProfileSession[] {
  if (!fs.existsSync(dbFile)) return [];
  /* C-23 WAL 里的新会话也要 (sqliteJson: 先 mode=ro, 不行再 immutable) */
  const rows = sqliteJson(dbFile, `select id, title, directory as cwd, time_created as c, time_updated as u from session where parent_id is null and time_archived is null order by time_updated desc limit ${Math.max(1, Math.min(1000, limit))}`) as Array<{ id: string; title: string; cwd: string; c: number; u: number }>;
  const ms = (t: number) => (t < 1e12 ? t * 1000 : t);
  return rows.map((r) => ({ id: r.id, title: clip(String(r.title || '').trim() || '（没有标题）'), cwd: r.cwd || null, startedAt: ms(r.c), lastAt: ms(r.u), running: now - ms(r.u) < RUNNING_MS }));
}
export function opencodeProfile(dirs = opencodeDirs(), now = Date.now()): AgentProfile {
  const cfgFile = ['opencode.jsonc', 'opencode.json'].map((n) => path.join(dirs.config, n)).find((f) => fs.existsSync(f)) ?? path.join(dirs.config, 'opencode.jsonc');
  const c = parseJsonc(readText(cfgFile) ?? '') ?? {};
  const prov = c.provider && typeof c.provider === 'object' ? c.provider as Record<string, any> : {};
  const providers = Object.entries(prov).map(([n, v]) => ({ name: n, detail: hostOf(v?.options?.baseURL) || v?.name || v?.npm }));
  const models = Object.entries(prov).flatMap(([n, v]) => Object.keys(v?.models ?? {}).map((m) => ({ name: `${n}/${m}`, detail: `${n}/${m}` === c.model ? '默认' : undefined })));
  const mcp = c.mcp && typeof c.mcp === 'object' ? Object.entries(c.mcp as Record<string, any>).map(([n, v]) => ({ name: n, detail: Array.isArray(v?.command) ? v.command.join(' ') : hostOf(v?.url) || v?.type, off: v?.enabled === false })) : [];
  /* 登录态: 只看 auth.json 在不在 (不读内容); 配置里自带服务商也算能用 */
  const authed = fs.existsSync(path.join(dirs.data, 'auth.json'));
  const db = path.join(dirs.data, 'opencode.db');
  return {
    agent: 'opencode',
    configDir: dirs.config,
    files: [
      { label: path.basename(cfgFile), path: cfgFile, exists: fs.existsSync(cfgFile) },
      { label: 'AGENTS.md', path: path.join(dirs.config, 'AGENTS.md'), exists: fs.existsSync(path.join(dirs.config, 'AGENTS.md')) },
      { label: 'opencode.db', path: db, exists: fs.existsSync(db) },
    ],
    identity: authed || providers.length
      ? { authKind: 'apiKey', loggedIn: 'yes', plan: typeof c.model === 'string' ? `默认 ${c.model}` : undefined }
      : { authKind: 'none', loggedIn: 'no', note: '在控制台里运行 opencode auth login' },
    settings: [],
    lists: [
      { id: 'providers', title: '服务商', items: providers },
      { id: 'models', title: '模型', items: models },
      { id: 'mcp', title: 'MCP', items: mcp },
    ],
    sessions: opencodeSessions(db, 60, now),
    running: 0,
  };
}

/* ═══ Pi (@mariozechner/pi-coding-agent): ~/.pi/agent (PI_CODING_AGENT_DIR) ═══
 *   settings.json (defaultProvider / defaultModel) · models.json (providers.<名>: baseUrl / apiKey / models[]) · auth.json (只看在不在)
 *   sessions/<工作目录编码>/<时间>_<id>.jsonl: 第一行 {type:session, id, cwd}, 标题取第一条 user 消息 (只读头 64KB) */
export const piHome = () => process.env.PI_CODING_AGENT_DIR || path.join(os.homedir(), '.pi', 'agent');
function readHead(file: string, bytes = 64 * 1024): string {
  try {
    const fd = fs.openSync(file, 'r');
    try { const b = Buffer.alloc(bytes); return b.subarray(0, fs.readSync(fd, b, 0, bytes, 0)).toString('utf8'); } finally { fs.closeSync(fd); }
  } catch { return ''; }
}
const textOf = (content: unknown): string => typeof content === 'string' ? content
  : Array.isArray(content) ? content.map((p: any) => (p?.type === 'text' && typeof p.text === 'string' ? p.text : '')).join(' ') : '';
export function piSessions(dir: string, limit: number, now: number): ProfileSession[] {
  const out: ProfileSession[] = [];
  let groups: string[] = [];
  try { groups = fs.readdirSync(path.join(dir, 'sessions')); } catch { return []; }
  for (const g of groups) {
    let files: string[] = [];
    try { files = fs.readdirSync(path.join(dir, 'sessions', g)).filter((n) => n.endsWith('.jsonl')); } catch { continue; }
    for (const f of files) {
      const full = path.join(dir, 'sessions', g, f);
      let m = 0;
      try { m = fs.statSync(full).mtimeMs; } catch { continue; }
      let id = f.replace(/\.jsonl$/, '').replace(/^.*_/, '');
      let cwd: string | null = null;
      let started: number | null = null;
      let title = '';
      for (const line of readHead(full).split('\n')) {
        if (!line.trim()) continue;
        try {
          const j = JSON.parse(line);
          if (j.type === 'session') { if (typeof j.id === 'string') id = j.id; if (typeof j.cwd === 'string') cwd = j.cwd; const t = Date.parse(j.timestamp); if (Number.isFinite(t)) started = t; }
          else if (j.type === 'message' && j.message?.role === 'user') { title = textOf(j.message.content).replace(/^You are one member of a team[^\n]*\n\n/, '').replace(/\s+/g, ' ').trim(); if (title) break; }
        } catch { /* 半行 */ }
      }
      out.push({ id, title: clip(title || '（没有标题）'), cwd, startedAt: started, lastAt: m, running: now - m < RUNNING_MS });
    }
  }
  return out.sort((a, b) => b.lastAt - a.lastAt).slice(0, Math.max(1, limit));
}
export function piProfile(dir = piHome(), now = Date.now()): AgentProfile {
  const st = readJson(path.join(dir, 'settings.json')) ?? {};
  const mj = readJson(path.join(dir, 'models.json')) ?? {};
  const prov = mj.providers && typeof mj.providers === 'object' ? mj.providers as Record<string, any> : {};
  const def = st.defaultProvider && st.defaultModel ? `${st.defaultProvider}/${st.defaultModel}` : null;
  const providers = Object.entries(prov).map(([n, v]) => ({ name: n, detail: hostOf(v?.baseUrl) || v?.api }));
  const models = Object.entries(prov).flatMap(([n, v]) => (Array.isArray(v?.models) ? v.models : []).map((m: any) => {
    const id = typeof m === 'string' ? m : m?.id;
    return id ? { name: `${n}/${id}`, detail: `${n}/${id}` === def ? '默认' : undefined } : null;
  }).filter(Boolean) as Array<{ name: string; detail?: string }>);
  const keyed = Object.values(prov).some((v: any) => !!v?.apiKey) || fs.existsSync(path.join(dir, 'auth.json'));
  return {
    agent: 'pi',
    configDir: dir,
    files: [
      { label: 'settings.json', path: path.join(dir, 'settings.json'), exists: fs.existsSync(path.join(dir, 'settings.json')) },
      { label: 'models.json', path: path.join(dir, 'models.json'), exists: fs.existsSync(path.join(dir, 'models.json')) },
      { label: 'AGENTS.md', path: path.join(dir, 'AGENTS.md'), exists: fs.existsSync(path.join(dir, 'AGENTS.md')) },
    ],
    identity: keyed
      ? { authKind: 'apiKey', loggedIn: 'yes', plan: def ? `默认 ${def}` : undefined }
      : { authKind: 'none', loggedIn: 'no', note: '在控制台里运行 pi 然后 /login, 或在 models.json 配服务商' },
    settings: [],
    lists: [
      { id: 'providers', title: '服务商', items: providers },
      { id: 'models', title: '模型', items: models },
    ],
    sessions: piSessions(dir, 60, now),
    running: 0,
  };
}

export function kimiProfile(dir = kimiHome(), now = Date.now()): AgentProfile {
  const cfg = path.join(dir, 'config.toml');
  const t = tomlTables(readText(cfg) ?? '');
  const model = t['']?.default_model ?? null;
  const providers = subNames(t, 'providers').map((n) => ({ name: n, detail: hostOf(t[`providers.${n}`]?.base_url) || t[`providers.${n}`]?.type }));
  const models = subNames(t, 'models').map((n) => {
    const m = t[`models.${n}`] ?? {};
    return { name: n, detail: [m.model, m.provider && `@${m.provider}`, n === model && '· 默认'].filter(Boolean).join(' ') || undefined };
  });
  const keyed = providers.some((p) => !!t[`providers.${p.name}`]?.api_key) || !!process.env.KIMI_API_KEY;
  return {
    agent: 'kimi_code',
    configDir: dir,
    files: [
      { label: 'config.toml', path: cfg, exists: fs.existsSync(cfg) },
      { label: 'AGENTS.md', path: path.join(dir, 'AGENTS.md'), exists: fs.existsSync(path.join(dir, 'AGENTS.md')) },
      { label: 'workspaces.json', path: path.join(dir, 'workspaces.json'), exists: fs.existsSync(path.join(dir, 'workspaces.json')) },
    ],
    identity: keyed
      ? { authKind: 'apiKey', loggedIn: 'yes', plan: model ? `默认 ${model}` : undefined }
      : { authKind: 'none', loggedIn: 'no', note: '在控制台里运行 kimi 登录, 或在 config.toml 配服务商' },
    settings: [],
    lists: [
      { id: 'providers', title: '服务商', items: providers },
      { id: 'models', title: '模型别名', items: models },
    ],
    sessions: kimiSessions(dir, 60, now),
    running: 0,
  };
}

export function agentProfile(agent: string, configDir?: string): AgentProfile | null {
  const home = os.homedir();
  if (agent === 'kimi_code') return kimiProfile();
  if (agent === 'workbuddy') return workbuddyProfile();
  if (agent === 'zcode') return zcodeProfile();
  if (agent === 'deepseek_harness') return dshProfile();
  /* 不指定账号 = 用户设的默认账号 (没设就是 CLI 自己的默认目录) */
  const vendor = agent === 'codex' ? 'codex' : agent === 'claude_code' ? 'claude' : agent === 'antigravity' ? 'antigravity' : null;
  if (agent === 'opencode') return opencodeProfile();
  if (agent === 'pi') return piProfile();
  if (!vendor) return null;
  const dir = configDir ? path.resolve(configDir.replace(/^~(?=$|\/)/, home)) : preferredAccount(vendor).configDir;
  if (vendor === 'codex') return codexProfile(dir);
  if (vendor === 'claude') return claudeProfile(dir);
  return antigravityProfile(dir);
}
