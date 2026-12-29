
import * as fsp from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type { LedgerRecord } from './ledger.js';
import type { RunUsage } from './usageMeter.js';
import { sqliteOpener } from './localUsage.js';

const DAY = 86_400_000;
const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);
const dayKey = (t: number) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const ms = (v: unknown): number | null => {
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) return v < 1e12 ? v * 1000 : v;
  const t = Date.parse(String(v ?? ''));
  return Number.isFinite(t) ? t : null;
};

/** 一次模型调用的用量 (input 不含缓存; 缓存读 / 写分开给) */
export type Call = { at: number; input: number; cacheRead: number; cacheWrite: number; output: number; reasoning: number; model: string | null; key?: string | null };
type Agg = { at: number; end: number; input: number; cr: number; cw: number; output: number; reasoning: number; models: Record<string, number> };

/** 一个会话的调用 → 按本地日期聚合的记录 (纯函数); 同 key 的调用只算一次 (取大) */
export function sessionRecords(agentId: string, sessionKey: string, calls: Call[], cwd: string | null, since = 0, until = Infinity): LedgerRecord[] {
  const byKey = new Map<string, Call>();
  const list: Call[] = [];
  for (const c of calls) {
    if (!c.key) { list.push(c); continue; }
    const p = byKey.get(c.key);
    if (!p) { byKey.set(c.key, c); continue; }
    byKey.set(c.key, { ...p, input: Math.max(p.input, c.input), cacheRead: Math.max(p.cacheRead, c.cacheRead), cacheWrite: Math.max(p.cacheWrite, c.cacheWrite), output: Math.max(p.output, c.output), reasoning: Math.max(p.reasoning, c.reasoning), model: p.model ?? c.model });
  }
  list.push(...byKey.values());
  const days: Record<string, Agg> = {};
  for (const c of list) {
    if (c.input + c.cacheRead + c.cacheWrite + c.output === 0) continue;
    const d = days[dayKey(c.at)] ??= { at: c.at, end: c.at, input: 0, cr: 0, cw: 0, output: 0, reasoning: 0, models: {} };
    d.at = Math.min(d.at, c.at); d.end = Math.max(d.end, c.at);
    d.input += c.input; d.cr += c.cacheRead; d.cw += c.cacheWrite; d.output += c.output; d.reasoning += c.reasoning;
    if (c.model) d.models[c.model] = (d.models[c.model] ?? 0) + c.input + c.cacheRead + c.cacheWrite + c.output;
  }
  return Object.entries(days).filter(([, d]) => d.end >= since && d.at <= until).map(([k, d]) => {
    const model = Object.entries(d.models).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
    const input = d.input + d.cr + d.cw;
    const u = {
      input, cachedInput: d.cr, cacheCreation: d.cw || null, output: d.output, reasoning: d.reasoning || null, reasoningInOutput: d.reasoning ? true : null,
      cacheHitRate: input > 0 ? d.cr / input : null, ttftMs: null, ttftSource: null, durationMs: d.end > d.at ? d.end - d.at : null, modelMs: null, decodeTokPerSec: null,
      model, turns: null, reportedCostUsd: null, rateLimits: null, resumeId: null,
    } as RunUsage;
    return {
      v: 1, id: `local:${agentId}:${sessionKey}:${k}`, at: d.at, endedAt: d.end, agentId, vendor: null, accountId: `agent:${agentId}`, cliVersion: null, ok: true, error: null,
      meta: { kind: 'local', ...(model ? { model } : {}), ...(cwd ? { channel: cwd } : {}) }, usage: u,
    } satisfies LedgerRecord;
  });
}

/* ── 一行 → 一次调用 (纯函数, 便于测) ─────────────────────────────────── */

/** Pi 一行: 会话头给 cwd, assistant 消息给一次调用 */
export function parsePiLine(line: string): { call?: Call; cwd?: string } | null {
  if (line.includes('"type":"session"')) { try { const j = JSON.parse(line); if (j?.type === 'session' && typeof j.cwd === 'string') return { cwd: j.cwd }; } catch { /* */ } return null; }
  if (!line.includes('"usage"')) return null;
  let j: any;
  try { j = JSON.parse(line); } catch { return null; }
  const m = j?.message;
  if (j?.type !== 'message' || m?.role !== 'assistant' || !m.usage) return null;
  const at = ms(m.timestamp) ?? ms(j.timestamp);
  if (!at) return null;
  const u = m.usage;
  return { call: { at, input: n(u.input), cacheRead: n(u.cacheRead), cacheWrite: n(u.cacheWrite), output: n(u.output), reasoning: n(u.reasoning), model: typeof m.model === 'string' ? m.model : null, key: typeof j.id === 'string' ? j.id : null } };
}

export function parseKimiLine(line: string, alias: Record<string, string> = {}): Call | null {
  if (!line.includes('"usage.record"')) return null;
  let j: any;
  try { j = JSON.parse(line); } catch { return null; }
  if (j?.type !== 'usage.record' || !j.usage || j.usageScope === 'session') return null;
  const at = ms(j.time);
  if (!at) return null;
  const u = j.usage;
  const m = typeof j.model === 'string' ? alias[j.model] ?? j.model : null;
  return { at, input: n(u.inputOther), cacheRead: n(u.inputCacheRead), cacheWrite: n(u.inputCacheCreation), output: n(u.output), reasoning: 0, model: m };
}

/** CodeBuddy 系 (WorkBuddy 桌面 App / CodeBuddy CLI): input_tokens 已含缓存读 */
export function parseCodebuddyLine(line: string): { call: Call; cwd: string | null } | null {
  if (!line.includes('"usage"') || !line.includes('"assistant"')) return null;
  let j: any;
  try { j = JSON.parse(line); } catch { return null; }
  const u = j?.message?.usage;
  if (j?.role !== 'assistant' && j?.type !== 'assistant') return null;
  if (!u || typeof u !== 'object') return null;
  const at = ms(j.timestamp);
  if (!at) return null;
  const cr = n(u.cache_read_input_tokens);
  const cw = n(u.cache_creation_input_tokens);
  /* Claude 原版 input_tokens 不含缓存; CodeBuddy 的含 (providerData.usage.inputTokens 同数, 缓存在 details 里) —— 有 providerData 就按含算 */
  const inclusive = !!j.providerData;
  const input = inclusive ? Math.max(0, n(u.input_tokens) - cr - cw) : n(u.input_tokens);
  const reasoning = n(j.providerData?.usage?.outputTokensDetails?.[0]?.reasoning_tokens);
  const model = (typeof j.providerData?.model === 'string' && j.providerData.model) || (typeof j.message?.model === 'string' && j.message.model) || null;
  return { call: { at, input, cacheRead: cr, cacheWrite: cw, output: n(u.output_tokens), reasoning, model, key: typeof j.message?.id === 'string' ? j.message.id : typeof j.id === 'string' ? j.id : null }, cwd: typeof j.cwd === 'string' ? j.cwd : null };
}

export function parseDshLine(line: string): Call | null {
  if (!line.includes('"assistant/message"') || !line.includes('"usage"')) return null;
  let j: any;
  try { j = JSON.parse(line); } catch { return null; }
  const u = j?.data?.usage;
  if (j?.type !== 'assistant/message' || !u) return null;
  const at = ms(j.time);
  if (!at) return null;
  const m = j.data?.message?.source?.model;
  return { at, input: n(u.inputTokens), cacheRead: n(u.cacheReadTokens), cacheWrite: n(u.cacheWriteTokens), output: n(u.outputTokens), reasoning: n(u.reasoningTokens), model: typeof m === 'string' ? m : null, key: typeof j.data?.message?.id === 'string' ? j.data.message.id : null };
}

/**
 * DSH 的会话文件是很多个 zstd 帧接在一起 (每次追加写一帧)。Electron 40 自带的 Node 24.15 解 zstd 只解第一帧
 * (系统 Node 24.22 会解全部), 所以按帧头 (28 B5 2F FD) 切开一帧一帧解; 切点落在压缩数据里 (假帧头) 解不开就并到下一段。
 */
const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
export function zstdAllFrames(buf: Buffer, decompress: (b: Buffer) => Buffer): Buffer {
  const starts: number[] = [];
  for (let i = buf.indexOf(ZSTD_MAGIC); i >= 0; i = buf.indexOf(ZSTD_MAGIC, i + 1)) starts.push(i);
  if (starts.length <= 1) return decompress(buf);
  const parts: Buffer[] = [];
  let from = starts[0];
  for (let k = 1; k <= starts.length; k++) {
    const to = k < starts.length ? starts[k] : buf.length;
    try { parts.push(decompress(buf.subarray(from, to))); from = to; } catch { if (k === starts.length) throw new Error('zstd: 最后一段解不开'); }
  }
  return Buffer.concat(parts);
}

/* ── 文件 → 调用 (按大小 + 修改时间缓存) ──────────────────────────────── */

type FileCache = { stamp: string; calls: Call[]; cwd: string | null };
const cache = new Map<string, FileCache>();
const MAX_FILE = 256 * 1024 * 1024;

async function cachedFile(file: string, since: number, parse: (text: string) => { calls: Call[]; cwd: string | null }, read: (f: string) => Promise<string> = (f) => fsp.readFile(f, 'utf8')): Promise<FileCache | null> {
  let st: import('node:fs').Stats;
  try { st = await fsp.stat(file); } catch { return null; }
  if (st.mtimeMs < since || st.size > MAX_FILE) return null;
  const stamp = `${st.size}:${st.mtimeMs}`;
  const c = cache.get(file);
  if (c && c.stamp === stamp) return c;
  try {
    const r = parse(await read(file));
    const fresh = { stamp, ...r };
    cache.set(file, fresh);
    return fresh;
  } catch { return null; }
}

async function walk(dir: string, match: (name: string) => boolean, depth = 4, out: string[] = []): Promise<string[]> {
  let ents: import('node:fs').Dirent[] = [];
  try { ents = await fsp.readdir(dir, { withFileTypes: true }); } catch { return out; }
  for (const d of ents) {
    const p = path.join(dir, d.name);
    if (d.isDirectory()) { if (depth > 0) await walk(p, match, depth - 1, out); }
    else if (d.isFile() && match(d.name)) out.push(p);
  }
  return out;
}

const yieldNow = () => new Promise<void>((r) => setImmediate(r));

export type AgentHomes = { pi: string; kimi: string; workbuddy: string[]; dsh: string; opencodeDb: string; zcodeDb: string };
export function defaultAgentHomes(home = os.homedir(), env: NodeJS.ProcessEnv = process.env): AgentHomes {
  return {
    pi: env.PI_CODING_AGENT_DIR || path.join(home, '.pi', 'agent'),
    kimi: env.KIMI_CODE_HOME || path.join(home, '.kimi-code'),
    workbuddy: [path.join(home, '.workbuddy', 'projects'), path.join(home, '.codebuddy', 'projects')],
    dsh: env.DSH_HOME || path.join(home, '.dsh'),
    opencodeDb: path.join(env.XDG_DATA_HOME || path.join(home, '.local', 'share'), 'opencode', 'opencode.db'),
    zcodeDb: path.join(home, '.zcode', 'cli', 'db', 'db.sqlite'),
  };
}

async function scanJsonlAgent(agentId: string, files: string[], since: number, until: number, parse: (text: string) => { calls: Call[]; cwd: string | null }, read?: (f: string) => Promise<string>): Promise<LedgerRecord[]> {
  const out: LedgerRecord[] = [];
  for (const f of files) {
    const c = await cachedFile(f, since, parse, read);
    if (c) out.push(...sessionRecords(agentId, f, c.calls, c.cwd, since, until));
    await yieldNow();
  }
  return out;
}

const parseLines = <T>(text: string, fn: (line: string) => T | null): T[] => { const r: T[] = []; for (const l of text.split('\n')) { if (!l) continue; const x = fn(l); if (x) r.push(x); } return r; };

/** Kimi 的模型别名 → 真模型名 (config.toml 的 [models.<别名>] model = "...") —— 价目按真模型认 */
export function kimiAliases(toml: string): Record<string, string> {
  const out: Record<string, string> = {};
  let alias: string | null = null;
  for (const raw of toml.split('\n')) {
    const line = raw.trim();
    const t = /^\[models\.("?)([^"\]]+)\1\]$/.exec(line);
    if (t) { alias = t[2]; continue; }
    if (line.startsWith('[')) { alias = null; continue; }
    const kv = alias ? /^model\s*=\s*"([^"]+)"/.exec(line) : null;
    if (kv && alias) out[alias] = kv[1];
  }
  return out;
}

export async function scanOtherAgents(since: number, until = Date.now(), homes: AgentHomes = defaultAgentHomes()): Promise<LedgerRecord[]> {
  const out: LedgerRecord[] = [];

  /* Pi */
  out.push(...await scanJsonlAgent('pi', await walk(path.join(homes.pi, 'sessions'), (x) => x.endsWith('.jsonl'), 1), since, until, (text) => {
    let cwd: string | null = null;
    const calls: Call[] = [];
    for (const l of text.split('\n')) { const r = l ? parsePiLine(l) : null; if (!r) continue; if (r.cwd) cwd ??= r.cwd; if (r.call) calls.push(r.call); }
    return { calls, cwd };
  }));

  /* Kimi: 子 agent 的 wire 也算; 工作目录在 state.json */
  let alias: Record<string, string> = {};
  try { alias = kimiAliases(await fsp.readFile(path.join(homes.kimi, 'config.toml'), 'utf8')); } catch { /* 没配置 */ }
  const kimiFiles = (await walk(path.join(homes.kimi, 'sessions'), (x) => x === 'wire.jsonl', 4));
  for (const f of kimiFiles) {
    const sd = path.resolve(f, '..', '..', '..');
    const c = await cachedFile(f, since, (text) => ({ calls: parseLines(text, (l) => parseKimiLine(l, alias)), cwd: null }));
    if (!c) continue;
    if (c.cwd == null) { try { const st = JSON.parse(await fsp.readFile(path.join(sd, 'state.json'), 'utf8')); c.cwd = typeof st.cwd === 'string' ? st.cwd : ''; } catch { c.cwd = ''; } }
    out.push(...sessionRecords('kimi_code', f, c.calls, c.cwd || null, since, until));
    await yieldNow();
  }

  /* WorkBuddy (桌面 App + CLI) */
  for (const dir of homes.workbuddy) {
    out.push(...await scanJsonlAgent('workbuddy', await walk(dir, (x) => x.endsWith('.jsonl'), 3), since, until, (text) => {
      let cwd: string | null = null;
      const calls: Call[] = [];
      for (const l of text.split('\n')) { const r = l ? parseCodebuddyLine(l) : null; if (!r) continue; cwd ??= r.cwd; calls.push(r.call); }
      return { calls, cwd };
    }));
  }

  /* DSH: zstd 压缩 (Node 22.15+ / Electron 自带 zstd); 工作目录在第一行 session */
  const zlib = await import('node:zlib');
  const zstd = (zlib as unknown as { zstdDecompressSync?: (b: Buffer) => Buffer }).zstdDecompressSync;
  if (zstd) {
    out.push(...await scanJsonlAgent('deepseek_harness', await walk(path.join(homes.dsh, 'sessions'), (x) => /^session\.v\d+\.jsonl\.zstd$/.test(x), 2), since, until, (text) => {
      let cwd: string | null = null;
      const first = text.slice(0, text.indexOf('\n') >>> 0);
      try { const j = JSON.parse(first); if (j?.type === 'session' && typeof j.cwd === 'string') cwd = j.cwd; } catch { /* */ }
      return { calls: parseLines(text, parseDshLine), cwd };
    }, async (f) => zstdAllFrames(await fsp.readFile(f), zstd).toString('utf8')));
  }

  /* OpenCode / ZCode: SQLite (只读打开, WAL 里没合并的也读得到) */
  const open = await sqliteOpener();
  if (open) {
    const lo = since - DAY;
    out.push(...sqliteAgent(open, 'opencode', homes.opencodeDb, since, until,
      `select m.session_id as sid, s.directory as cwd, m.time_created as t, m.data as data from message m left join session s on s.id = m.session_id where m.time_created >= ? and m.time_created <= ?`, [lo, until],
      (r) => {
        let d: any;
        try { d = JSON.parse(String(r.data ?? '')); } catch { return null; }
        if (d?.role !== 'assistant' || !d.tokens) return null;
        const t = d.tokens;
        return { at: ms(d.time?.created) ?? Number(r.t), input: n(t.input), cacheRead: n(t.cache?.read), cacheWrite: n(t.cache?.write), output: n(t.output), reasoning: n(t.reasoning), model: typeof d.modelID === 'string' ? d.modelID : null };
      }));
    out.push(...sqliteAgent(open, 'zcode', homes.zcodeDb, since, until,
      /* started_at 是秒还是毫秒没定论 (表还空着): 两种单位的范围都认 */
      `select u.session_id as sid, s.directory as cwd, u.started_at as t, u.model_id as model, u.input_tokens as i, u.output_tokens as o, u.reasoning_tokens as r, u.cache_read_input_tokens as cr, u.cache_creation_input_tokens as cw from model_usage u left join session s on s.id = u.session_id where (u.started_at >= ? and u.started_at <= ?) or (u.started_at >= ? and u.started_at <= ?)`,
      [lo, until, Math.floor(lo / 1000), Math.ceil(until / 1000)],
      (r) => ({ at: ms(r.t) ?? 0, input: n(r.i), cacheRead: n(r.cr), cacheWrite: n(r.cw), output: n(r.o), reasoning: n(r.r), model: typeof r.model === 'string' ? r.model : null })));
  }
  return out;
}

/** 一张表的行 → 按会话分组 → 记录 */
function sqliteAgent(open: NonNullable<Awaited<ReturnType<typeof sqliteOpener>>>, agentId: string, file: string, since: number, until: number, sql: string, params: unknown[], row: (r: any) => Call | null): LedgerRecord[] {
  let db: ReturnType<typeof open> | null = null;
  try {
    db = open(file);
    const rows = db.prepare(sql).all(...params) as any[];
    const by = new Map<string, { cwd: string | null; calls: Call[] }>();
    for (const r of rows) {
      const c = row(r);
      if (!c || !c.at) continue;
      const g: { cwd: string | null; calls: Call[] } = by.get(String(r.sid)) ?? { cwd: typeof r.cwd === 'string' ? r.cwd : null, calls: [] };
      g.calls.push(c);
      by.set(String(r.sid), g);
    }
    return [...by].flatMap(([sid, g]) => sessionRecords(agentId, sid, g.calls, g.cwd, since, until));
  } catch { return []; } finally { try { db?.close(); } catch { /* */ } }
}
