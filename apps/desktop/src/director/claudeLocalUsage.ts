
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';

const HOUR = 3_600_000;
export const BLOCK_MS = 5 * HOUR;
export const WEEK_MS = 7 * 24 * HOUR;
/** 一次读多少字节; 第一次扫描的时间预算 (超了先返回 truncated, 后台读完) */
const CHUNK = 4 * 1024 * 1024;
const DEFAULT_BUDGET_MS = 800;

export type ClaudeUsageEntry = { at: number; key: string | null; input: number; cw: number; cr: number; output: number };

export type ClaudeLocalUsage = {
  /** 当前 5 小时块: 还没结束才有 (active); 过了块尾就是 null */
  block: { startAt: number; endAt: number; tokens: number } | null;
  /** 周窗口里的 token (weekStart 给了就从它算, 否则最近 7 天滚动) */
  weekTokens: number;
  weekStart: number;
  lastAt: number | null;
  /** 扫了几个文件 / 有没有因为读太多停下 */
  files: number;
  truncated: boolean;
  at: number;
};

const tok = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);

/** 一行会话记录 → 一条用量; 不是带 usage 的 assistant 行返回 null (纯函数) */
export function parseClaudeTranscriptLine(line: string): ClaudeUsageEntry | null {
  if (!line.includes('"usage"') || !line.includes('"assistant"')) return null;
  let r: any;
  try { r = JSON.parse(line); } catch { return null; }
  if (!r || r.type !== 'assistant') return null;
  const m = r.message;
  const u = m?.usage;
  if (!u || typeof u !== 'object') return null;
  if (typeof m.model !== 'string' || !m.model || m.model === '<synthetic>') return null;
  const at = Date.parse(String(r.timestamp ?? ''));
  if (!Number.isFinite(at)) return null;
  const id = typeof m.id === 'string' ? m.id : null;
  const req = typeof r.requestId === 'string' ? r.requestId : null;
  return {
    at, key: id === null && req === null ? null : `${id ?? ''}:${req ?? ''}`,
    input: tok(u.input_tokens), cw: tok(u.cache_creation_input_tokens), cr: tok(u.cache_read_input_tokens), output: tok(u.output_tokens),
  };
}

export const entryTokens = (e: Pick<ClaudeUsageEntry, 'input' | 'cw' | 'cr' | 'output'>) => e.input + e.cw + e.cr + e.output;

/** 同一个 key 的多条合成一条 (各项取最大, 时间取最早) */
export function dedupeEntries(entries: ClaudeUsageEntry[]): ClaudeUsageEntry[] {
  const byKey = new Map<string, ClaudeUsageEntry>();
  const out: ClaudeUsageEntry[] = [];
  for (const e of entries) {
    if (!e.key) { out.push(e); continue; }
    const p = byKey.get(e.key);
    byKey.set(e.key, p ? {
      at: Math.min(p.at, e.at), key: e.key,
      input: Math.max(p.input, e.input), cw: Math.max(p.cw, e.cw), cr: Math.max(p.cr, e.cr), output: Math.max(p.output, e.output),
    } : e);
  }
  return [...out, ...byKey.values()].sort((a, b) => a.at - b.at);
}

/** ccusage 式分块, 返回最后一块 (纯函数; entries 已按时间排好) */
export function lastBlock(entries: ClaudeUsageEntry[]): { startAt: number; endAt: number; tokens: number; lastAt: number } | null {
  let cur: { startAt: number; endAt: number; tokens: number; lastAt: number } | null = null;
  for (const e of entries) {
    if (!cur || e.at >= cur.endAt || e.at - cur.lastAt >= BLOCK_MS) {
      const startAt = Math.floor(e.at / HOUR) * HOUR;
      cur = { startAt, endAt: startAt + BLOCK_MS, tokens: 0, lastAt: e.at };
    }
    cur.tokens += entryTokens(e);
    cur.lastAt = e.at;
  }
  return cur;
}

/** 条目 → 窗口 (纯函数) */
export function summarizeClaudeUsage(entries: ClaudeUsageEntry[], now: number, opts: { weekStart?: number; files?: number; truncated?: boolean } = {}): ClaudeLocalUsage {
  const all = dedupeEntries(entries.filter((e) => e.at <= now));
  const weekStart = opts.weekStart ?? now - WEEK_MS;
  const weekTokens = all.filter((e) => e.at >= weekStart).reduce((a, e) => a + entryTokens(e), 0);
  const b = lastBlock(all.filter((e) => e.at >= now - 2 * BLOCK_MS));
  return {
    block: b && now < b.endAt ? { startAt: b.startAt, endAt: b.endAt, tokens: b.tokens } : null,
    weekTokens, weekStart,
    lastAt: all.length ? all[all.length - 1].at : null,
    files: opts.files ?? 0, truncated: opts.truncated ?? false, at: now,
  };
}

// ── 读文件 ────────────────────────────────────────────────────────────

/** 每个文件: 读到哪了 (只增不改的 jsonl, 下次从这接着读) + 已解析的条目 */
const cache = new Map<string, { mtimeMs: number; size: number; offset: number; entries: ClaudeUsageEntry[] }>();

/** projects 下所有 .jsonl (含子 Agent 的 <会话>/subagents/*.jsonl), 只要 since 之后改过的 */
async function listTranscripts(dir: string, since: number, depth = 0, out: Array<{ file: string; mtimeMs: number; size: number }> = []) {
  let names: import('node:fs').Dirent[];
  try { names = await fsp.readdir(dir, { withFileTypes: true }); } catch { return out; }
  for (const d of names) {
    const p = path.join(dir, d.name);
    if (d.isDirectory()) { if (depth < 3) await listTranscripts(p, since, depth + 1, out); continue; }
    if (!d.isFile() || !d.name.endsWith('.jsonl')) continue;
    try {
      const st = await fsp.stat(p);
      if (st.mtimeMs >= since) out.push({ file: p, mtimeMs: st.mtimeMs, size: st.size });
    } catch { /* 刚被删 */ }
  }
  return out;
}

/**
 * 把一个文件从 offset 读到末尾 (只处理完整的行), 解析出的条目追加进缓存。会话记录只追加不改写,
 *   所以文件长了只读新增的那段; 变短了 (被重写) 从头读。每读一块让出一次事件循环, 主进程不被卡住。
 *   返回 false = 读到一半超了时间预算 (进度已经记在缓存里, 下次接着读)。
 */
async function scanFile(f: { file: string; mtimeMs: number; size: number }, keepSince: number, deadline: number): Promise<boolean> {
  /* 同一个文件同时只有一个在读 (前台这趟和后台补读会撞上), 不然读到的位置和条目会乱 */
  while (reading.has(f.file)) await reading.get(f.file);
  const p = scanFileNow(f, keepSince, deadline);
  reading.set(f.file, p.then(() => undefined, () => undefined));
  try { return await p; } finally { reading.delete(f.file); }
}
const reading = new Map<string, Promise<void>>();

async function scanFileNow(f: { file: string; mtimeMs: number; size: number }, keepSince: number, deadline: number): Promise<boolean> {
  let c = cache.get(f.file);
  if (!c || f.size < c.offset) { c = { mtimeMs: f.mtimeMs, size: f.size, offset: 0, entries: [] }; cache.set(f.file, c); }
  c.mtimeMs = f.mtimeMs; c.size = f.size;
  if (c.offset >= f.size) return true;
  /* 长开着的应用: 出了窗口的老条目顺手丢掉 */
  if (c.entries.length && c.entries[0].at < keepSince) c.entries = c.entries.filter((e) => e.at >= keepSince);
  let fh: fsp.FileHandle | null = null;
  try {
    fh = await fsp.open(f.file, 'r');
    const buf = Buffer.alloc(CHUNK);
    while (c.offset < f.size) {
      const { bytesRead } = await fh.read(buf, 0, Math.min(CHUNK, f.size - c.offset), c.offset);
      if (!bytesRead) break;
      let end = buf.subarray(0, bytesRead).lastIndexOf(0x0a);
      /* 一整块里没有换行: 超长的一行 (大文件写入的工具调用) —— 跳过这一行, 不会是带 usage 的短记录 */
      if (end < 0) {
        if (c.offset + bytesRead >= f.size) break;
        const rest = await skipToNewline(fh, c.offset + bytesRead, f.size);
        c.offset = rest;
        continue;
      }
      for (const line of buf.toString('utf8', 0, end).split('\n')) {
        const e = parseClaudeTranscriptLine(line);
        if (e && e.at >= keepSince) c.entries.push(e);
      }
      c.offset += end + 1;
      await new Promise<void>((r) => setImmediate(r));
      if (Date.now() > deadline && c.offset < f.size) return false;
    }
    return true;
  } catch {
    return true;
  } finally {
    await fh?.close().catch(() => {});
  }
}

/** 从 pos 往后找下一个换行, 返回换行之后的位置 (找不到 = 文件尾) */
async function skipToNewline(fh: fsp.FileHandle, pos: number, size: number): Promise<number> {
  const buf = Buffer.alloc(CHUNK);
  while (pos < size) {
    const { bytesRead } = await fh.read(buf, 0, Math.min(CHUNK, size - pos), pos);
    if (!bytesRead) return size;
    const nl = buf.subarray(0, bytesRead).indexOf(0x0a);
    if (nl >= 0) return pos + nl + 1;
    pos += bytesRead;
  }
  return size;
}

/** 同一个目录同时只跑一趟后台补读 */
const warming = new Set<string>();

export async function readClaudeLocalUsage(configDir: string, opts: { now?: number; weekStart?: number; budgetMs?: number } = {}): Promise<ClaudeLocalUsage> {
  const now = opts.now ?? Date.now();
  const since = Math.min(opts.weekStart ?? now - WEEK_MS, now - WEEK_MS);
  const root = path.join(configDir, 'projects');
  const files = await listTranscripts(root, since);
  /* 出了窗口的文件不再留在缓存里 */
  const live = new Set(files.map((f) => f.file));
  for (const k of cache.keys()) if (k.startsWith(`${root}${path.sep}`) && !live.has(k)) cache.delete(k);
  const deadline = Date.now() + (opts.budgetMs ?? DEFAULT_BUDGET_MS);
  let truncated = false;
  /* 新的先读: 超了预算时没读完的是最老的 */
  const ordered = files.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const keepSince = now - WEEK_MS - BLOCK_MS;
  for (const f of ordered) {
    const c = cache.get(f.file);
    if (c && c.offset === f.size) continue;
    if (Date.now() > deadline || !(await scanFile(f, keepSince, deadline))) { truncated = true; break; }
  }
  if (truncated && !warming.has(root)) {
    warming.add(root);
    void (async () => {
      try { for (const f of ordered) await scanFile(f, keepSince, Number.POSITIVE_INFINITY); } finally { warming.delete(root); }
    })();
  }
  const entries = ordered.flatMap((f) => cache.get(f.file)?.entries ?? []);
  return summarizeClaudeUsage(entries, now, { weekStart: opts.weekStart, files: files.length, truncated });
}
