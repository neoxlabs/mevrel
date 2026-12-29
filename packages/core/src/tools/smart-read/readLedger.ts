
import { AsyncLocalStorage } from 'node:async_hooks';
import * as nodePath from 'path';
import { getCurrentChatSessionId } from '../../runtime/shell/chatSessionContext.js';
import {
  deletePersisted,
  loadPersisted,
  schedulePersist,
  type PersistedReadEntry,
} from './readLedgerStore.js';

const readScopeAls = new AsyncLocalStorage<string>();

/** 开一个独立读账本作用域 (子 agent 用)。作用域内的 readfile 去重只跟自己比。 */
export function runWithReadScope<T>(scopeId: string, fn: () => T): T {
  return readScopeAls.run(scopeId, fn);
}

export interface ReadEntry {
  /** 归一化范围指纹; 整读为 'FULL'。同一文件不同范围各存一条。 */
  rangeKey: string;
  /** 模型实际看到的那段文本 (区域内容)。edit 用它把漂移的区域重新定位回去。 */
  content: string;
  /** content[0] 对应的绝对行号 (1-indexed); 整读为 1。用于 edit 区域切片的偏移换算。 */
  startLine: number;
  lineCount: number;
  /** 读那一刻 fs.stat 的 mtimeMs —— 主版本戳 (免读校验)。 */
  mtimeMs: number;
  /** 读那一刻的字节数 —— 补 mtime 的分辨率软肋 (size 变了必然改了)。 */
  sizeBytes: number;
  /** 第几轮读的。给 stub 提示; 也为将来的"驱逐感知"预留 (被压缩驱逐则放行重读)。 */
  readAtTurn: number;
}

type FileLedger = Map<string /* rangeKey */, ReadEntry>;
type SessionLedger = Map<string /* normPath */, FileLedger>;

const _sessions = new Map<string /* sessionId */, SessionLedger>();
/** 长跑 server 防泄漏: 最多留最近 N 个 session 的账本 (Map 保插入序, LRU 淘最旧)。 */
const MAX_SESSIONS = 100;

function currentSessionId(): string {
  /* 读作用域优先 —— 子 agent 在自己的桶里, 不吃父会话读过的账 */
  return readScopeAls.getStore() ?? getCurrentChatSessionId() ?? '__default__';
}

/* ── 落盘 (VERIFY-09) ────────────────────────────────────────────────────────
 * 账本原来是纯内存, 进程重启就没了 —— 从历史反推 (ledgerRebuild) 只认整读, 范围读
 * 和压缩过的结果都恢复不出来。这里在会话首次建桶时读回落盘快照 (逐条 stat 校验版本戳),
 * 之后每次变更防抖落盘。见 readLedgerStore.ts 的安全边界。
 *
 * 测试默认关闭 (vitest 会设 VITEST): 否则跑测试会把垃圾写进用户真实的 ~/.neox/cache,
 * 或反过来读到真实数据让断言飘。要测落盘就显式设 NEOX_READ_LEDGER_DIR 到临时目录。 */
function persistenceEnabled(sessionId: string): boolean {
  if (process.env.NEOX_READ_LEDGER_DIR) return true;   // 显式指定目录 = 显式要求持久化 (测试用)
  if (process.env.VITEST) return false;
  if (process.env.NEOX_READ_LEDGER === '0') return false;
  return sessionId !== '__default__';                  // 没有会话上下文时没有可恢复的东西
}

/** 当前会话账本 → 落盘快照 */
function snapshotOf(s: SessionLedger): Record<string, PersistedReadEntry[]> {
  const out: Record<string, PersistedReadEntry[]> = {};
  for (const [normPath, fileLedger] of s) {
    const entries = [...fileLedger.values()];
    if (entries.length > 0) out[normPath] = entries.map((e) => ({ ...e }));
  }
  return out;
}

function persistSession(id: string, s: SessionLedger): void {
  if (!persistenceEnabled(id)) return;
  schedulePersist(id, () => snapshotOf(s));
}

/** 首次建桶时把落盘账本装回来 (loadPersisted 已经按当前 stat 校验过版本戳)。 */
function hydrateFromDisk(id: string, s: SessionLedger): void {
  if (!persistenceEnabled(id)) return;
  const saved = loadPersisted(id);
  if (!saved) return;
  for (const [normPath, entries] of Object.entries(saved)) {
    const f: FileLedger = new Map();
    for (const e of entries) f.set(e.rangeKey, e);
    if (f.size > 0) s.set(normPath, f);
  }
}

function sessionLedger(): SessionLedger {
  const id = currentSessionId();
  let s = _sessions.get(id);
  if (s) {
    // touch → 移到末尾, 维持 LRU
    _sessions.delete(id);
    _sessions.set(id, s);
    return s;
  }
  if (_sessions.size >= MAX_SESSIONS) {
    const oldest = _sessions.keys().next().value;
    if (oldest !== undefined) _sessions.delete(oldest);
  }
  s = new Map();
  hydrateFromDisk(id, s);
  _sessions.set(id, s);
  return s;
}

export function readLedgerFileCount(): number {
  return sessionLedger().size;
}

/** readfile 读完后登记一次读。同 (path, rangeKey) 覆盖旧条目。 */
export function recordRead(normPath: string, entry: ReadEntry): void {
  const s = sessionLedger();
  let f = s.get(normPath);
  if (!f) {
    f = new Map();
    s.set(normPath, f);
  }
  f.set(entry.rangeKey, entry);
  persistSession(currentSessionId(), s);
}

/**
 * 命中判定: 同范围 + mtime + size 全等才算 —— 三个 O(1) 比较, 不碰内容。
 * 调用方只 stat 一次, 把 mtimeMs/sizeBytes 传进来。命中 = 可以短路不重发全文。
 */
export function findFreshRead(
  normPath: string,
  rangeKey: string,
  mtimeMs: number,
  sizeBytes: number,
  /** 本次请求的行区间 (拿得到才传) — 用于"被更大的一次读覆盖"的命中判定 */
  wantRange?: { start: number; end: number },
): ReadEntry | undefined {
  const f = sessionLedger().get(normPath);
  if (!f) return undefined;
  const fresh = (e?: ReadEntry) => (e && e.mtimeMs === mtimeMs && e.sizeBytes === sizeBytes ? e : undefined);

  const exact = fresh(f.get(rangeKey));
  if (exact) return exact;

  if (!wantRange || !Number.isFinite(wantRange.start) || !Number.isFinite(wantRange.end)) return undefined;
  const full = fresh(f.get('FULL'));
  if (full) return full;
  for (const e of f.values()) {
    if (!fresh(e) || e.lineCount <= 0) continue;
    const covStart = e.startLine;
    const covEnd = e.startLine + e.lineCount - 1;
    if (covStart <= wantRange.start && wantRange.end <= covEnd) return e;
  }
  return undefined;
}

/** 该文件是否读过 (任意范围)。edit 的"没读过先读"门禁用。 */
export function hasBeenRead(normPath: string): boolean {
  const f = sessionLedger().get(normPath);
  return !!f && f.size > 0;
}

export type ReadCoherence = 'fresh' | 'stale' | 'unread';

/** 不透明文档 (.docx 等) 的账本 rangeKey —— 只有版本戳有意义, 不存文本内容。 */
export const OPAQUE_DOC_RANGE_KEY = 'OPAQUE_DOC';

/** 会话恢复时"历史里见过但证明不了跟磁盘一致"的占位 rangeKey —— 见 ledgerRebuild.ts。 */
export const HISTORY_SEEN_RANGE_KEY = 'HISTORY_SEEN';

export function recordOpaqueDocRead(normPath: string, mtimeMs: number, sizeBytes: number, turn = 0): void {
  recordRead(normPath, {
    rangeKey: OPAQUE_DOC_RANGE_KEY,
    content: '',          // 故意不存内容 — 二进制文档的文本没法给 edit 复用
    startLine: 1,
    lineCount: 0,
    mtimeMs,
    sizeBytes,
    readAtTurn: turn,
  });
}

export function checkCoherence(
  normPath: string,
  mtimeMs: number,
  sizeBytes: number,
): { state: ReadCoherence; entry?: ReadEntry } {
  const reads = getFileReads(normPath);
  if (reads.length === 0) return { state: 'unread' };
  /* 任一条记录的版本戳跟当前盘上一致 → 模型手里至少有一份当前副本 */
  const fresh = reads.find((r) => r.mtimeMs === mtimeMs && r.sizeBytes === sizeBytes);
  if (fresh) return { state: 'fresh', entry: fresh };
  /* 都不一致 → 读过但已过期。挑最近读的那条回去, 供报错时说明"你当时看到的是什么版本" */
  const latest = reads.reduce((a, b) => (b.readAtTurn >= a.readAtTurn ? b : a));
  return { state: 'stale', entry: latest };
}

/** 取某文件全部读记录。edit 找覆盖目标区域的那条旧内容用。 */
export function getFileReads(normPath: string): ReadEntry[] {
  const f = sessionLedger().get(normPath);
  return f ? [...f.values()] : [];
}

/**
 * 找一条覆盖 [startLine, endLine] 的读记录 (给 edit 区域重定位取旧内容)。
 * 优先整读 (FULL), 否则任一 startLine..startLine+lineCount 覆盖目标的范围读。
 */
export function findCoveringRead(
  normPath: string,
  startLine: number,
  endLine: number,
): ReadEntry | undefined {
  const reads = getFileReads(normPath);
  const full = reads.find((r) => r.rangeKey === 'FULL');
  if (full) return full;
  return reads.find((r) => r.startLine <= startLine && endLine <= r.startLine + r.lineCount - 1);
}

/** edit 写盘成功后调: 该文件所有读记录作废 (内容变了, 旧证据不再可信; 下次读重建)。 */
export function invalidateReads(normPath: string): void {
  const s = sessionLedger();
  s.get(normPath)?.clear();
  persistSession(currentSessionId(), s);
}

export function refreshReadsAfterWrite(
  normPath: string,
  newContent: string,
  mtimeMs: number,
  sizeBytes: number,
  turn = 0,
  previousContentArg?: string,
): void {
  const s = sessionLedger();
  refreshReadsAfterWriteInner(s, normPath, newContent, mtimeMs, sizeBytes, turn, previousContentArg);
  persistSession(currentSessionId(), s);
}

function refreshReadsAfterWriteInner(
  s: SessionLedger,
  normPath: string,
  newContent: string,
  mtimeMs: number,
  sizeBytes: number,
  turn = 0,
  previousContent?: string,
): void {
  const f = s.get(normPath);
  if (!f || f.size === 0) return;              // 没读过 → 不造证据
  const full = f.get('FULL');
  const ranges = [...f.values()].filter((e) => e.rangeKey !== 'FULL' && e.rangeKey !== OPAQUE_DOC_RANGE_KEY);
  f.clear();

  if (full) {
    const lines = newContent.split(/\r?\n/);
    const lineCount = lines.length > 1 && lines[lines.length - 1] === '' ? lines.length - 1 : lines.length;
    f.set('FULL', {
      rangeKey: 'FULL',
      content: newContent,
      startLine: 1,
      lineCount,
      mtimeMs,
      sizeBytes,
      readAtTurn: full.readAtTurn || turn,
    });
    /* 有整读就够了 —— findCoveringRead / findFreshRead 都会优先命中 FULL,
     * 再留一堆范围记录只是冗余。 */
    return;
  }

  if (ranges.length === 0 || previousContent === undefined) return;

  const span = diffLineSpan(previousContent, newContent);
  if (!span) return;                            // 算不出改动区间 → 维持保守作废
  if (span.firstChangedLine === 0) {
    /* 内容压根没变 (等价写入) → 原样保留, 只刷版本戳 */
    for (const e of ranges) f.set(e.rangeKey, { ...e, mtimeMs, sizeBytes });
    return;
  }

  const newLines = newContent.split(/\r?\n/);
  for (const e of ranges) {
    const refreshed = refreshRangeEntry(e, span, newLines, mtimeMs, sizeBytes);
    if (refreshed) f.set(refreshed.rangeKey, refreshed);
  }
}

/** 行级 diff: 公共前缀/后缀夹出被改动的区间 (旧文件坐标) 与行数增量。 */
function diffLineSpan(
  oldContent: string,
  newContent: string,
): { firstChangedLine: number; lastChangedOldLine: number; lineDelta: number } | null {
  const oldLines = oldContent.split(/\r?\n/);
  const newLines = newContent.split(/\r?\n/);
  let p = 0;
  while (p < oldLines.length && p < newLines.length && oldLines[p] === newLines[p]) p++;
  if (p === oldLines.length && p === newLines.length) {
    return { firstChangedLine: 0, lastChangedOldLine: 0, lineDelta: 0 };
  }
  let s = 0;
  while (
    s < oldLines.length - p &&
    s < newLines.length - p &&
    oldLines[oldLines.length - 1 - s] === newLines[newLines.length - 1 - s]
  ) s++;
  return {
    firstChangedLine: p + 1,                    // 1-indexed
    lastChangedOldLine: oldLines.length - s,    // 1-indexed, 旧坐标
    lineDelta: newLines.length - oldLines.length,
  };
}

function refreshRangeEntry(
  e: ReadEntry,
  span: { firstChangedLine: number; lastChangedOldLine: number; lineDelta: number },
  newLines: string[],
  mtimeMs: number,
  sizeBytes: number,
): ReadEntry | null {
  const { firstChangedLine: fc, lastChangedOldLine: lc, lineDelta: d } = span;
  const start = e.startLine;
  const end = e.startLine + e.lineCount - 1;
  if (start < 1 || e.lineCount < 1) return null;

  /* 情形 1: 整段在改动之前 */
  if (end < fc) return { ...e, mtimeMs, sizeBytes };

  /* 情形 3: 整段在改动之后 (旧坐标) → 平移 */
  if (start > lc) {
    const newStart = start + d;
    const newEnd = end + d;
    if (newStart < 1 || newEnd > newLines.length) return null;
    return {
      ...e,
      rangeKey: `R:${newStart}-${newEnd}`,
      startLine: newStart,
      mtimeMs,
      sizeBytes,
    };
  }

  /* 情形 2: 整段包住改动 → 重切片 (行数按增量伸缩) */
  if (start <= fc && lc <= end) {
    const newEnd = end + d;
    if (newEnd < start || newEnd > newLines.length) return null;
    const sliced = newLines.slice(start - 1, newEnd);
    if (sliced.length === 0) return null;
    return {
      ...e,
      rangeKey: `R:${start}-${newEnd}`,
      content: sliced.join('\n'),
      startLine: start,
      lineCount: sliced.length,
      mtimeMs,
      sizeBytes,
    };
  }

  /* 部分重叠 → 丢 */
  return null;
}

/* ── 去重命中计数 (埋点用): 每命中一次账本 = 省下一次重复读/搜。按 session 累加, 由埋点
 *   收集器每 turn 结束 drain 一次, 落进 agent_turn_metrics.duplicate_read_count。 ── */
const _dupCounts = new Map<string /* sessionId */, { read: number; search: number }>();

/** readfile/search 命中账本短路时调一次。kind 区分读/搜。 */
export function noteDuplicateHit(kind: 'read' | 'search'): void {
  const id = currentSessionId();
  const c = _dupCounts.get(id) ?? { read: 0, search: 0 };
  c[kind] += 1;
  _dupCounts.set(id, c);
}

/** 取该 session 累计的去重命中数并清零 (每 turn 结束调)。传显式 sessionId 避开 ALS 上下文不确定。 */
export function drainDuplicateCounts(sessionId?: string): { read: number; search: number } {
  const id = sessionId ?? currentSessionId();
  const c = _dupCounts.get(id) ?? { read: 0, search: 0 };
  _dupCounts.delete(id);
  return c;
}


export interface SearchEntry {
  /** 记录时的工作区写纪元。用于按纪元切片取"之后写过哪些文件"。 */
  epoch: number;
  matchCount: number;
  /** 命中文件列表 —— **展示用** (给 stub 自足: 即便原结果滚出上下文, 模型仍知道哪些文件命中)。 */
  filesWithMatches: string[];
  matchedPaths?: string[];
  pattern?: string;
  /** 正则是否大小写不敏感 */
  caseInsensitive?: boolean;
}

interface WriteRecord {
  epoch: number;
  path: string;
  /** 写入后的内容; undefined = 未知 (shell 等) → 该纪元一律作废 */
  content?: string;
}
const _writeLog = new Map<string /* sessionId */, WriteRecord[]>();
const MAX_WRITE_LOG = 400;

/** 路径比较归一 —— Windows 大小写不敏感 + 分隔符混用, 直接比字符串必错。 */
function normPathForCompare(p: string): string {
  if (!p) return '';
  const resolved = nodePath.resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

type SearchCache = Map<string /* queryKey */, SearchEntry>;
const _searchCache = new Map<string /* sessionId */, SearchCache>();
const _writeEpoch = new Map<string /* sessionId */, number>();
const MAX_SEARCH_QUERIES = 200; // 每 session 上限, 防长跑泄漏

function currentEpoch(): number {
  return _writeEpoch.get(currentSessionId()) ?? 0;
}

export function bumpWorkspaceEpoch(path?: string, content?: string): void {
  const id = currentSessionId();
  const next = (_writeEpoch.get(id) ?? 0) + 1;
  _writeEpoch.set(id, next);
  const log = _writeLog.get(id) ?? [];
  log.push({ epoch: next, path: path ?? '', content });
  if (log.length > MAX_WRITE_LOG) log.splice(0, log.length - MAX_WRITE_LOG);
  _writeLog.set(id, log);
}

/** 记录后发生的写入是否可能改变这条搜索的结果集 (判据见 WriteRecord 上方注释)。 */
function searchInvalidatedBy(entry: SearchEntry): boolean {
  const log = _writeLog.get(currentSessionId());
  if (!log?.length) return false;
  const since = log.filter(w => w.epoch > entry.epoch);
  if (!since.length) return false;

  /* 用绝对路径集合比 (见 matchedPaths 注释)。老条目没有它 → 该判据失效, 由下面的模式判据兜底。 */
  const matched = new Set((entry.matchedPaths ?? []).map(normPathForCompare));
  let re: RegExp | undefined;
  if (entry.pattern) {
    try { re = new RegExp(entry.pattern, entry.caseInsensitive ? 'i' : ''); }
    catch { re = undefined; }   /* 模式不是合法正则 (纯字面量搜索) → 下面退回 includes */
  }

  for (const w of since) {
    /* 内容未知 (shell 写、二进制) → 判不了, 保守作废 */
    if (w.content === undefined) return true;
    /* ① 本来就在命中列表里 → 它的匹配行可能变了 */
    if (w.path && matched.has(normPathForCompare(w.path))) return true;
    if (!entry.pattern) return true;   /* 不知道搜的什么 → 保守 */
    const hit = re ? re.test(w.content)
      : entry.caseInsensitive
        ? w.content.toLowerCase().includes(entry.pattern.toLowerCase())
        : w.content.includes(entry.pattern);
    if (hit) return true;
  }
  return false;
}

/** search 跑完后登记结果指纹。pattern/caseInsensitive 给失效判定用 (见 searchInvalidatedBy)。 */
export function recordSearch(
  queryKey: string,
  matchCount: number,
  filesWithMatches: string[],
  opts?: { pattern?: string; caseInsensitive?: boolean; matchedPaths?: string[] },
): void {
  const id = currentSessionId();
  let m = _searchCache.get(id);
  if (!m) {
    m = new Map();
    _searchCache.set(id, m);
  }
  if (m.size >= MAX_SEARCH_QUERIES && !m.has(queryKey)) {
    const oldest = m.keys().next().value;
    if (oldest !== undefined) m.delete(oldest);
  }
  m.set(queryKey, {
    epoch: currentEpoch(),
    matchCount,
    filesWithMatches,
    pattern: opts?.pattern,
    caseInsensitive: opts?.caseInsensitive,
    matchedPaths: opts?.matchedPaths,
  });
}

/** 命中判定: 同 queryKey 且纪元未变 (期间无写)。命中 = 可短路不重搜。 */
export function findFreshSearch(queryKey: string): SearchEntry | undefined {
  const e = _searchCache.get(currentSessionId())?.get(queryKey);
  if (!e) return undefined;
  if (e.epoch === currentEpoch()) return e;          /* 期间没写过 → 直接新鲜 */
  return searchInvalidatedBy(e) ? undefined : e;     /* 写过, 但写的东西影响不到这条结果 */
}

export function clearInMemoryLedger(sessionId?: string): void {
  if (sessionId) _sessions.delete(sessionId);
  else _sessions.clear();
}

/** session 结束清账本, 防内存泄漏。 */
export function dropSessionLedger(sessionId: string): void {
  _sessions.delete(sessionId);
  _dupCounts.delete(sessionId);
  _searchCache.delete(sessionId);
  _writeEpoch.delete(sessionId);
  _writeLog.delete(sessionId);
  /* 会话结束了, 落盘账本也不该留着 —— 下次同 id 恢复的语义是"新会话" */
  deletePersisted(sessionId);
}
