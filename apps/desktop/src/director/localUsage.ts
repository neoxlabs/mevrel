
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import type { LedgerRecord } from './ledger.js';
import type { DirectorVendor } from './vendors.js';
import { parseCodexRateLimits, type RateLimitInfo, type RunUsage } from './usageMeter.js';

const DAY = 86_400_000;
const HEAD = 64 * 1024;
const TAIL = 768 * 1024;
const CHUNK = 4 * 1024 * 1024;

const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);
const dayKey = (t: number) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

function usage(p: { input: number; cached: number; creation: number | null; output: number; reasoning: number | null; model: string | null; durationMs: number | null }): RunUsage {
  return {
    input: p.input, cachedInput: p.cached, cacheCreation: p.creation, output: p.output, reasoning: p.reasoning, reasoningInOutput: p.reasoning == null ? null : true,
    cacheHitRate: p.input > 0 ? p.cached / p.input : null,
    ttftMs: null, ttftSource: null, durationMs: p.durationMs, modelMs: null, decodeTokPerSec: null,
    model: p.model, turns: null, reportedCostUsd: null, rateLimits: null, resumeId: null,
  } as RunUsage;
}

function record(vendor: DirectorVendor, accountId: string, id: string, at: number, endedAt: number, u: RunUsage, cwd: string | null): LedgerRecord {
  return {
    v: 1, id, at, endedAt, agentId: vendor === 'claude' ? 'claude_code' : vendor, vendor, accountId, cliVersion: null, ok: true, error: null,
    meta: { kind: 'local', ...(u.model ? { model: u.model } : {}), ...(cwd ? { channel: cwd } : {}) },
    usage: u,
  };
}

/* ── Codex ─────────────────────────────────────────────────────────────── */

type CodexCache = { size: number; mtimeMs: number; rec: LedgerRecord | null };
const codexCache = new Map<string, CodexCache>();

/** 一个 rollout 文件的头 + 尾 → 一条记录 (纯函数, 便于测) */
export function parseCodexSession(head: string, tail: string, file: string, accountId: string): LedgerRecord | null {
  let cwd: string | null = null;
  let startedAt: number | null = null;
  for (const line of head.split('\n', 20)) {
    if (!line.includes('"session_meta"')) continue;
    try {
      const j = JSON.parse(line);
      if (typeof j?.payload?.cwd === 'string') cwd = j.payload.cwd;
      const t = Date.parse(String(j?.payload?.timestamp ?? j?.timestamp ?? ''));
      if (Number.isFinite(t)) startedAt = t;
    } catch { /* 头被截断的那一行 */ }
    break;
  }
  let totals: { input: number; cached: number; output: number; reasoning: number } | null = null;
  let model: string | null = null;
  let lastAt: number | null = null;
  /* 额度 (5 小时 / 周): 每条 token_count 都带 rate_limits, 取最后一条 —— 用量卡上的额度条就靠它 */
  let rateLimits: RateLimitInfo | null = null;
  for (const line of tail.split('\n')) {
    const isTc = line.includes('"token_count"');
    if (!isTc && !line.includes('"turn_context"')) continue;
    let j: any;
    try { j = JSON.parse(line); } catch { continue; }
    const p = j?.payload;
    if (j?.type === 'turn_context') { if (typeof p?.model === 'string') model = p.model; continue; }
    const t = p?.info?.total_token_usage;
    if (j?.type === 'event_msg' && p?.type === 'token_count' && t && typeof t === 'object') {
      totals = { input: n(t.input_tokens), cached: n(t.cached_input_tokens), output: n(t.output_tokens), reasoning: n(t.reasoning_output_tokens) };
      const at = Date.parse(String(j.timestamp ?? ''));
      if (Number.isFinite(at)) lastAt = at;
    }
    if (j?.type === 'event_msg' && p?.type === 'token_count' && p.rate_limits) {
      const at = Date.parse(String(j.timestamp ?? ''));
      rateLimits = parseCodexRateLimits(p.rate_limits, Number.isFinite(at) ? at : 0) ?? rateLimits;
    }
  }
  if (!totals || totals.input + totals.output === 0) return null;
  const at = startedAt ?? lastAt ?? 0;
  const end = lastAt ?? at;
  /* Codex 的 output_tokens 含推理 */
  const u = usage({ ...totals, creation: null, model, durationMs: end > at ? end - at : null });
  u.rateLimits = rateLimits;
  return record('codex', accountId, `local:${file}`, at, end, u, cwd);
}

async function readHeadTail(file: string, size: number): Promise<{ head: string; tail: string }> {
  const fh = await fsp.open(file, 'r');
  try {
    const hb = Buffer.alloc(Math.min(HEAD, size));
    await fh.read(hb, 0, hb.length, 0);
    const len = Math.min(TAIL, size);
    const tb = Buffer.alloc(len);
    await fh.read(tb, 0, len, size - len);
    return { head: hb.toString('utf8'), tail: tb.toString('utf8') };
  } finally { await fh.close().catch(() => {}); }
}

export async function scanCodexHome(home: string, accountId: string, since: number, until = Date.now()): Promise<LedgerRecord[]> {
  const out: LedgerRecord[] = [];
  /* 会话按开始那天放; 跨午夜的长会话往前多看一天 */
  for (let t = since - DAY; t <= until; t += DAY) {
    const d = new Date(t);
    const dir = path.join(home, 'sessions', String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0'));
    let names: string[] = [];
    try { names = await fsp.readdir(dir); } catch { continue; }
    for (const name of names) {
      if (!name.startsWith('rollout-') || !name.endsWith('.jsonl')) continue;
      const file = path.join(dir, name);
      try {
        const st = await fsp.stat(file);
        let c = codexCache.get(file);
        if (!c || c.size !== st.size || c.mtimeMs !== st.mtimeMs) {
          const { head, tail } = await readHeadTail(file, st.size);
          c = { size: st.size, mtimeMs: st.mtimeMs, rec: parseCodexSession(head, tail, file, accountId) };
          codexCache.set(file, c);
        }
        if (c.rec && c.rec.endedAt >= since && c.rec.at <= until) out.push(c.rec);
      } catch { /* 读不了的跳过 */ }
    }
  }
  return out;
}

/* ── Claude Code ───────────────────────────────────────────────────────── */

type ClaudeMsg = { at: number; input: number; cw: number; cr: number; output: number; model: string | null; t0?: number | null };
export type DayAgg = { at: number; end: number; input: number; cw: number; cr: number; output: number; models: Record<string, number>; genMs?: number; genOut?: number };
/** 一次请求超过这么久不算生成时间 (中间多半是人离开了 / 会话被恢复) */
const GEN_MAX_MS = 10 * 60_000;
/**
 * 每个文件: 读到哪 (offset) · cwd · 按天聚合 · 最近几条消息 (去重窗口) · 最近一条非 assistant 行的时间 (算生成时间的起点)。
 *   同一条消息的几个内容块在文件里是挨着写的, 所以去重只需要记最近的几十个 key: 再遇到同 key 就把差值补进那天的聚合。
 */
type ClaudeFileState = { size: number; offset: number; cwd: string | null; days: Record<string, DayAgg>; recent: Array<[string, ClaudeMsg]>; lastReqAt?: number | null };
const RECENT = 48;
const claudeCache = new Map<string, ClaudeFileState>();

export function addClaudeMsg(st: Pick<ClaudeFileState, 'days' | 'recent'>, key: string | null, m: ClaudeMsg): void {
  /* 生成时间: 请求起点 t0 → 这条消息最后一块的时间 (at 记第一块, last 记最后一块); 太长的不算 */
  const gen = (msg: ClaudeMsg & { last?: number }) => {
    const span = msg.t0 != null ? (msg.last ?? msg.at) - msg.t0 : -1;
    return span > 0 && span <= GEN_MAX_MS ? span : 0;
  };
  const put = (msg: ClaudeMsg & { last?: number }, sign: 1 | -1) => {
    const k = dayKey(msg.at);
    const d = st.days[k] ??= { at: msg.at, end: msg.at, input: 0, cw: 0, cr: 0, output: 0, models: {} };
    d.at = Math.min(d.at, msg.at); d.end = Math.max(d.end, msg.last ?? msg.at);
    d.input += sign * msg.input; d.cw += sign * msg.cw; d.cr += sign * msg.cr; d.output += sign * msg.output;
    if (msg.model) d.models[msg.model] = (d.models[msg.model] ?? 0) + sign * (msg.input + msg.output);
    const g = gen(msg);
    if (g > 0) { d.genMs = (d.genMs ?? 0) + sign * g; d.genOut = (d.genOut ?? 0) + sign * msg.output; }
  };
  if (!key) { put(m, 1); return; }
  const i = st.recent.findIndex(([k]) => k === key);
  if (i < 0) {
    put(m, 1);
    st.recent.push([key, m]);
    if (st.recent.length > RECENT) st.recent.shift();
    return;
  }
  const prev = st.recent[i][1] as ClaudeMsg & { last?: number };
  const merged: ClaudeMsg & { last?: number } = {
    at: prev.at, input: Math.max(prev.input, m.input), cw: Math.max(prev.cw, m.cw), cr: Math.max(prev.cr, m.cr), output: Math.max(prev.output, m.output),
    model: prev.model ?? m.model, t0: prev.t0 ?? null, last: Math.max(prev.last ?? prev.at, m.at),
  };
  put(prev, -1); put(merged, 1);
  st.recent[i] = [key, merged];
}

/** 一行 → [去重键, 一条消息的用量]; 不是带 usage 的 assistant 行返回 null */
export function parseClaudeUsageLine(line: string): { key: string | null; msg: ClaudeMsg; cwd: string | null } | null {
  if (!line.includes('"usage"') || !line.includes('"assistant"')) return null;
  let r: any;
  try { r = JSON.parse(line); } catch { return null; }
  if (!r || r.type !== 'assistant') return null;
  const m = r.message;
  const u = m?.usage;
  if (!u || typeof u !== 'object' || typeof m.model !== 'string' || !m.model || m.model === '<synthetic>') return null;
  const at = Date.parse(String(r.timestamp ?? ''));
  if (!Number.isFinite(at)) return null;
  const id = typeof m.id === 'string' ? m.id : null;
  const req = typeof r.requestId === 'string' ? r.requestId : null;
  return {
    key: id === null && req === null ? null : `${id ?? ''}:${req ?? ''}`,
    msg: { at, input: n(u.input_tokens), cw: n(u.cache_creation_input_tokens), cr: n(u.cache_read_input_tokens), output: n(u.output_tokens), model: m.model },
    cwd: typeof r.cwd === 'string' ? r.cwd : null,
  };
}

/** 用户 / 工具结果行 = 下一次请求的起点; 只抠时间戳, 不整行解析 (这类行常带整份文件内容, 很大) */
const TS_RE = /"timestamp":"([^"]+)"/;
export function requestStartAt(line: string): number | null {
  if (!line.includes('"type":"user"')) return null;
  const m = TS_RE.exec(line);
  const t = m ? Date.parse(m[1]) : NaN;
  return Number.isFinite(t) ? t : null;
}

/** 一个会话文件的按天聚合 → 记录 (纯函数); 有生成时间就带上模型时间和生成速度 (输出 tokens / 生成秒数) */
export function claudeSessionRecords(file: string, accountId: string, days: Record<string, DayAgg>, cwd: string | null, since = 0, until = Infinity): LedgerRecord[] {
  return Object.entries(days).filter(([, d]) => d.end >= since && d.at <= until && d.input + d.cw + d.cr + d.output > 0).map(([k, d]) => {
    const model = Object.entries(d.models).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
    const u = usage({ input: d.input + d.cw + d.cr, cached: d.cr, creation: d.cw, output: d.output, reasoning: null, model, durationMs: d.end > d.at ? d.end - d.at : null });
    if (d.genMs && d.genMs > 1000 && d.genOut) { u.modelMs = d.genMs; u.decodeTokPerSec = d.genOut / (d.genMs / 1000); }
    return record('claude', accountId, `local:${file}:${k}`, d.at, d.end, u, cwd);
  });
}

/** 同一个文件同时只一个在读 (后台补读和前台这趟会撞上, 不然 offset 和聚合会乱) */
const fileLocks = new Map<string, Promise<unknown>>();
async function scanClaudeFile(file: string, size: number, deadline: number): Promise<boolean> {
  while (fileLocks.has(file)) await fileLocks.get(file);
  const p = scanClaudeFileNow(file, size, deadline);
  fileLocks.set(file, p.catch(() => {}));
  try { return await p; } finally { fileLocks.delete(file); }
}

/** 读到 deadline 就停 (进度在 offset 里, 下次接着读); 返回是否读完 */
async function scanClaudeFileNow(file: string, size: number, deadline: number): Promise<boolean> {
  let c = claudeCache.get(file);
  if (!c || size < c.offset) { c = { size, offset: 0, cwd: null, days: {}, recent: [] }; claudeCache.set(file, c); dirty = true; }
  if (c.offset >= size) return true;
  dirty = true;
  const fh = await fsp.open(file, 'r');
  try {
    const buf = Buffer.alloc(CHUNK);
    while (c.offset < size) {
      const { bytesRead } = await fh.read(buf, 0, Math.min(CHUNK, size - c.offset), c.offset);
      if (!bytesRead) break;
      let end = buf.subarray(0, bytesRead).lastIndexOf(0x0a);
      if (end < 0) {
        /* 一整块里没有换行 = 超长的一行 (大文件内容), 不会是 usage 行: 跳到下一个换行 */
        if (c.offset + bytesRead >= size) break;
        let pos = c.offset + bytesRead;
        for (;;) {
          const r = await fh.read(buf, 0, Math.min(CHUNK, size - pos), pos);
          if (!r.bytesRead) { pos = size; break; }
          const nl = buf.subarray(0, r.bytesRead).indexOf(0x0a);
          if (nl >= 0) { pos += nl + 1; break; }
          pos += r.bytesRead;
        }
        c.offset = pos;
        continue;
      }
      for (const line of buf.toString('utf8', 0, end).split('\n')) {
        const e = parseClaudeUsageLine(line);
        if (!e) { const t = requestStartAt(line); if (t != null) c.lastReqAt = t; continue; }
        if (e.cwd && !c.cwd) c.cwd = e.cwd;
        addClaudeMsg(c, e.key, { ...e.msg, t0: c.lastReqAt ?? null });
      }
      c.offset += end + 1;
      await new Promise<void>((r) => setImmediate(r));
      if (Date.now() > deadline && c.offset < size) return false;
    }
    c.size = size;
  } finally { await fh.close().catch(() => {}); }
  return true;
}

/* ── 落盘缓存: 重开应用不用重读几个 GB ─────────────────────────────────── */
let cacheFile: string | null = null;
let loaded = false;
let dirty = false;
export function setLocalUsageCacheFile(file: string | null): void { cacheFile = file; loaded = false; }
async function loadCache(): Promise<void> {
  if (loaded || !cacheFile) return;
  loaded = true;
  try {
    const j = JSON.parse(await fsp.readFile(cacheFile, 'utf8'));
    /* v2 (11-29): 按天聚合多了生成时间, v1 的缓存没有, 整个重读一遍 */
    if (j?.v === 2 && j.claude && typeof j.claude === 'object') for (const [f, s] of Object.entries(j.claude)) claudeCache.set(f, s as ClaudeFileState);
  } catch { /* 第一次 / 坏了就重读 */ }
}
async function saveCache(): Promise<void> {
  if (!cacheFile || !dirty) return;
  dirty = false;
  try {
    await fsp.mkdir(path.dirname(cacheFile), { recursive: true });
    const tmp = `${cacheFile}.tmp`;
    await fsp.writeFile(tmp, JSON.stringify({ v: 2, claude:Object.fromEntries(claudeCache) }), { mode: 0o600 });
    await fsp.rename(tmp, cacheFile);
  } catch { /* 写不了就下次重读 */ }
}

async function listJsonl(dir: string, since: number, depth = 0, out: Array<{ file: string; size: number }> = []): Promise<Array<{ file: string; size: number }>> {
  let ents: import('node:fs').Dirent[] = [];
  try { ents = await fsp.readdir(dir, { withFileTypes: true }); } catch { return out; }
  for (const d of ents) {
    const p = path.join(dir, d.name);
    if (d.isDirectory()) { if (depth < 3) await listJsonl(p, since, depth + 1, out); continue; }
    if (!d.isFile() || !d.name.endsWith('.jsonl')) continue;
    try { const st = await fsp.stat(p); if (st.mtimeMs >= since) out.push({ file: p, size: st.size }); } catch { /* 刚被删 */ }
  }
  return out;
}

export type ScanProgress = { bytesDone: number; bytesTotal: number; done: boolean };

/** 新的先读; 超了 deadline 停下, 返回已经读到的 + 进度 */
export async function scanClaudeDir(configDir: string, accountId: string, since: number, until: number, deadline: number): Promise<{ records: LedgerRecord[]; progress: ScanProgress }> {
  const files = (await listJsonl(path.join(configDir, 'projects'), since)).sort((a, b) => b.size - a.size);
  const out: LedgerRecord[] = [];
  let bytesTotal = 0, bytesDone = 0, done = true;
  for (const f of files) {
    bytesTotal += f.size;
    let complete = true;
    if (done) {
      try { complete = await scanClaudeFile(f.file, f.size, deadline); } catch { complete = true; }
      if (!complete) done = false;
    } else complete = (claudeCache.get(f.file)?.offset ?? 0) >= f.size;
    const c = claudeCache.get(f.file);
    bytesDone += Math.min(f.size, c?.offset ?? 0);
    if (c) out.push(...claudeSessionRecords(f.file, accountId, c.days, c.cwd, since, until));
  }
  return { records: out, progress: { bytesDone, bytesTotal, done: done && bytesDone >= bytesTotal } };
}

/* ── Antigravity ───────────────────────────────────────────────────────── */

/** 最小 protobuf 读取: 字段号 → 值列表 (varint 是 number, 长度段是 Buffer); 不是合法 protobuf 返回 null */
export function pbFields(b: Uint8Array): Map<number, Array<number | Buffer>> | null {
  const m = new Map<number, Array<number | Buffer>>();
  const buf = Buffer.from(b.buffer, b.byteOffset, b.byteLength);
  let i = 0;
  const varint = (): number => {
    let r = 0, s = 1, x: number;
    do { if (i >= buf.length) throw new Error('eof'); x = buf[i++]; r += (x & 0x7f) * s; s *= 128; } while (x & 0x80);
    return r;
  };
  try {
    while (i < buf.length) {
      const tag = varint();
      const fn = Math.floor(tag / 8), wt = tag % 8;
      if (!fn) return null;
      let v: number | Buffer;
      if (wt === 0) v = varint();
      else if (wt === 2) { const l = varint(); if (i + l > buf.length) return null; v = buf.subarray(i, i + l); i += l; }
      else if (wt === 1) { v = buf.subarray(i, i + 8); i += 8; }
      else if (wt === 5) { v = buf.subarray(i, i + 4); i += 4; }
      else return null;
      const list = m.get(fn);
      if (list) list.push(v); else m.set(fn, [v]);
    }
  } catch { return null; }
  return m;
}
const pbNum = (m: Map<number, Array<number | Buffer>> | null | undefined, f: number) => { const v = m?.get(f)?.[0]; return typeof v === 'number' ? v : 0; };
const pbMsg = (m: Map<number, Array<number | Buffer>> | null | undefined, f: number) => { const v = m?.get(f)?.[0]; return Buffer.isBuffer(v) ? pbFields(v) : null; };

export type AgyGen = { input: number; cached: number; output: number; reasoning: number; model: string | null; stepIndex: number | null };

/** gen_metadata.data 一行 → 一次调用的用量 (纯函数) */
export function parseAgyGen(data: Uint8Array): AgyGen | null {
  const g = pbMsg(pbFields(data), 1);
  const u = pbMsg(g, 4);
  if (!g || !u) return null;
  const m = g.get(19)?.[0];
  let stepIndex: number | null = null;
  for (const kv of g.get(20) ?? []) {
    if (!Buffer.isBuffer(kv)) continue;
    const f = pbFields(kv);
    const k = f?.get(1)?.[0], v = f?.get(2)?.[0];
    if (Buffer.isBuffer(k) && Buffer.isBuffer(v) && k.toString() === 'last_step_index') { const x = Number(v.toString()); if (Number.isInteger(x) && x >= 0) stepIndex = x; }
  }
  const r = { input: pbNum(u, 2), cached: pbNum(u, 5), output: pbNum(u, 3), reasoning: pbNum(u, 9), model: Buffer.isBuffer(m) && m.length ? m.toString() : null, stepIndex };
  return r.input + r.cached + r.output > 0 ? r : null;
}

/** steps.metadata → 这一步开始的时间 (毫秒) */
export function parseAgyStepTime(meta: Uint8Array): number | null {
  const s = pbNum(pbMsg(pbFields(meta), 1), 1);
  return s > 1e9 ? s * 1000 : null;
}

/** 一个对话的调用 → 按本地日期聚合成记录 (纯函数) */
export function agyConversationRecords(file: string, accountId: string, calls: Array<AgyGen & { at: number }>, cwd: string | null, since = 0, until = Infinity): LedgerRecord[] {
  const days: Record<string, DayAgg & { reasoning: number }> = {};
  for (const c of calls) {
    const d = days[dayKey(c.at)] ??= { at: c.at, end: c.at, input: 0, cw: 0, cr: 0, output: 0, reasoning: 0, models: {} };
    d.at = Math.min(d.at, c.at); d.end = Math.max(d.end, c.at);
    d.input += c.input; d.cr += c.cached; d.output += c.output; d.reasoning += c.reasoning;
    if (c.model) d.models[c.model] = (d.models[c.model] ?? 0) + c.input + c.cached + c.output;
  }
  return Object.entries(days).filter(([, d]) => d.end >= since && d.at <= until).map(([k, d]) => {
    const model = Object.entries(d.models).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
    return record('antigravity', accountId, `local:${file}:${k}`, d.at, d.end,
      usage({ input: d.input + d.cr, cached: d.cr, creation: null, output: d.output, reasoning: d.reasoning || null, model, durationMs: d.end > d.at ? d.end - d.at : null }), cwd);
  });
}

type SqliteDb = { prepare(sql: string): { all(...a: unknown[]): unknown[] }; close(): void };
export type SqliteOpen = (file: string) => SqliteDb;
let openSqlite: SqliteOpen | null = null;
export async function sqliteOpener(): Promise<SqliteOpen | null> {
  if (openSqlite) return openSqlite;
  try {
    const mod: any = await import('better-sqlite3-multiple-ciphers').catch(() => import('better-sqlite3'));
    const Database = mod.default ?? mod;
    openSqlite = (file) => new Database(file, { readonly: true, fileMustExist: true });
  } catch { openSqlite = null; }
  return openSqlite;
}
/** 测试注入 */
export function setSqliteOpenerForTest(fn: SqliteOpen | null): void { openSqlite = fn; }

type AgyCache = { stamp: string; calls: Array<AgyGen & { at: number }>; cwd: string | null };
const agyCache = new Map<string, AgyCache>();

/** 读一个 agy 对话库里的每次模型调用 (带时间) —— 主线程同步路径和工作线程共用 */
export function readAgyConversation(open: SqliteOpen, file: string, mtimeMs: number): Array<AgyGen & { at: number }> {
  const db = open(file);
  try {
    const times = new Map<number, number>();
    for (const r of db.prepare('select idx, metadata from steps').all() as Array<{ idx: number; metadata: Buffer | null }>) {
      const t = r.metadata ? parseAgyStepTime(r.metadata) : null;
      if (t) times.set(r.idx, t);
    }
    const sorted = [...times.entries()].sort((a, b) => a[0] - b[0]);
    /* 那一步没记时间: 取它之前最近一步的; 再没有就取对话文件时间 */
    const timeOf = (idx: number | null) => {
      if (idx != null) { const t = times.get(idx); if (t) return t; let best: number | null = null; for (const [i, t2] of sorted) { if (i > idx) break; best = t2; } if (best) return best; }
      return sorted.at(-1)?.[1] ?? mtimeMs;
    };
    const calls: Array<AgyGen & { at: number }> = [];
    for (const r of db.prepare('select data from gen_metadata order by idx').all() as Array<{ data: Buffer | null }>) {
      const g = r.data ? parseAgyGen(r.data) : null;
      if (g) calls.push({ ...g, at: timeOf(g.stepIndex) });
    }
    return calls;
  } finally { try { db.close(); } catch { /* */ } }
}

/** 工作线程读取器 (主进程注入, 见 ui/electron/workers/agyScanWorker.ts); 不注入就在本线程同步读 */
export interface AgyReader {
  conversation(file: string, mtimeMs: number): Promise<Array<AgyGen & { at: number }>>;
  workspaces(base: string): Promise<Array<[string, string]>>;
}
let agyReader: AgyReader | null = null;
export function setAgyReader(r: AgyReader | null): void { agyReader = r; }

/** 工作区: conversation_summaries.workspace_uris (file:// 开头, 可能几个, 取第一个) */
export function agyWorkspaces(open: SqliteOpen, dir: string): Map<string, string> {
  const out = new Map<string, string>();
  let db: SqliteDb | null = null;
  try {
    db = open(path.join(dir, 'conversation_summaries.db'));
    for (const r of db.prepare('select conversation_id as id, workspace_uris as w from conversation_summaries').all() as Array<{ id: string; w: string }>) {
      const uri = /file:\/\/[^\s",\]]+/.exec(String(r.w ?? ''))?.[0];
      if (uri) { try { out.set(r.id, decodeURIComponent(new URL(uri).pathname)); } catch { /* 坏 uri */ } }
    }
  } catch { /* 没这个库 */ } finally { try { db?.close(); } catch { /* */ } }
  return out;
}

export async function scanAgyDir(configDir: string, accountId: string, since: number, until = Date.now()): Promise<LedgerRecord[]> {
  const open = await sqliteOpener();
  if (!open) return [];
  const out: LedgerRecord[] = [];
  for (const sub of ['antigravity', 'antigravity-cli']) {
    const base = path.join(configDir, sub);
    const convDir = path.join(base, 'conversations');
    let names: string[] = [];
    try { names = (await fsp.readdir(convDir)).filter((x) => x.endsWith('.db')); } catch { continue; }
    let ws: Map<string, string> | null = null;
    for (const name of names) {
      const file = path.join(convDir, name);
      try {
        const st = await fsp.stat(file);
        if (st.mtimeMs < since) continue;
        const wal = await fsp.stat(`${file}-wal`).then((s) => `${s.size}:${s.mtimeMs}`, () => '');
        const stamp = `${st.size}:${st.mtimeMs}:${wal}`;
        let c = agyCache.get(file);
        if (!c || c.stamp !== stamp) {
          /* 12-01: 有工作线程读取器就交给它 (同步的 better-sqlite3 在主进程里一次开库 + 查询几十到上百毫秒,
           * 切会话 / 开菜单时撞上就掉帧); 没有 (测试 / CLI) 才在本线程读 */
          if (agyReader) {
            ws ??= new Map(await agyReader.workspaces(base));
            c = { stamp, calls: await agyReader.conversation(file, st.mtimeMs), cwd: ws.get(name.slice(0, -3)) ?? null };
          } else {
            ws ??= agyWorkspaces(open, base);
            c = { stamp, calls: readAgyConversation(open, file, st.mtimeMs), cwd: ws.get(name.slice(0, -3)) ?? null };
          }
          agyCache.set(file, c);
        }
        out.push(...agyConversationRecords(file, accountId, c.calls, c.cwd, since, until));
      } catch { /* 正被写 / 读不了的跳过 */ }
      await new Promise<void>((r) => setImmediate(r));
    }
  }
  return out;
}

const warming = new Set<string>();

/**
 * 家目录下所有带会话记录的 .codex* / .claude* 目录 (多账号常见: ~/.claude-work、~/.codex-a6 …)。
 *   名字带 backup / bak 的跳过 (那是复制品, 会重复算); 同一个会话文件在两个目录里出现也只算一次 (readLocalUsage 按文件名去重)。
 */
export async function discoverLocalAccounts(home: string, accountIdOf: (vendor: DirectorVendor, dir: string) => string): Promise<Array<{ vendor: DirectorVendor; configDir: string; id: string }>> {
  let names: string[] = [];
  try { names = await fsp.readdir(home); } catch { return []; }
  const out: Array<{ vendor: DirectorVendor; configDir: string; id: string }> = [];
  for (const name of names.sort()) {
    if (/backup|bak/i.test(name)) continue;
    const vendor: DirectorVendor | null = /^\.codex(-[\w.-]+)?$/.test(name) ? 'codex' : /^\.claude(-[\w.-]+)?$/.test(name) ? 'claude' : null;
    if (!vendor) continue;
    const dir = path.join(home, name);
    try { await fsp.access(path.join(dir, vendor === 'codex' ? 'sessions' : 'projects')); } catch { continue; }
    out.push({ vendor, configDir: dir, id: accountIdOf(vendor, dir) });
  }
  return out;
}

/**
 * 所有 Codex / Claude Code 账号目录 → 本机记录。
 *   budgetMs: 这一趟最多读多久; 没读完 progress.done = false, 后台接着读 (同一个目录同时只一趟), 读完落盘缓存。
 */
export async function readLocalUsage(
  accounts: Array<{ vendor: DirectorVendor; configDir: string; id: string }>,
  since: number, until = Date.now(), opts: { budgetMs?: number } = {},
): Promise<{ records: LedgerRecord[]; progress: ScanProgress }> {
  await loadCache();
  const deadline = Date.now() + (opts.budgetMs ?? 1500);
  const out: LedgerRecord[] = [];
  const progress: ScanProgress = { bytesDone: 0, bytesTotal: 0, done: true };
  const seen = new Set<string>();
  for (const a of accounts) {
    const dir = path.resolve(a.configDir);
    if (seen.has(`${a.vendor}:${dir}`)) continue;
    seen.add(`${a.vendor}:${dir}`);
    if (a.vendor === 'codex') out.push(...await scanCodexHome(dir, a.id, since, until));
    else if (a.vendor === 'antigravity') out.push(...await scanAgyDir(dir, a.id, since, until));
    else if (a.vendor === 'claude') {
      const r = await scanClaudeDir(dir, a.id, since, until, deadline);
      out.push(...r.records);
      progress.bytesDone += r.progress.bytesDone; progress.bytesTotal += r.progress.bytesTotal;
      if (!r.progress.done) {
        progress.done = false;
        if (!warming.has(dir)) {
          warming.add(dir);
          void scanClaudeDir(dir, a.id, since, until, Number.POSITIVE_INFINITY).then(() => saveCache()).finally(() => warming.delete(dir));
        }
      }
    }
  }
  if (progress.done) void saveCache();
  /* 同一个会话文件 (文件名 = 会话 id) 在两个目录里只算一次: 先出现的目录为准 */
  const seenSession = new Set<string>();
  const unique = out.filter((r) => {
    const m = /^local:(.+?)(?::(\d{4}-\d{2}-\d{2}))?$/.exec(r.id);
    const key = m ? `${r.vendor}:${path.basename(m[1])}:${m[2] ?? ''}` : r.id;
    if (seenSession.has(key)) return false;
    seenSession.add(key);
    return true;
  });
  return { records: unique, progress };
}
