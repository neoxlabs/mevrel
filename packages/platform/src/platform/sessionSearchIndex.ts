import type Database from 'better-sqlite3';
import { runImmediateTransaction } from './sqliteConcurrency.js';

export interface SearchMessageRow {
    sessionId: string;
    sessionName: string;
    sessionUpdatedAt: number;
    seq: number;
    itemData: { role: string; content: string };
    timestamp: number;
}

interface IndexState {
    highId: number;
    lowId: number;
    done: boolean;
}

const STATE_KEY = 'search_index:state:v1';
const MAX_BODY_CHARS = 32_768;
const BACKFILL_SLICE_ROWS = 250;
const SYNC_SLICE_BUDGET_MS = 12;
const CATCHUP_BATCH_ROWS = 300;
const INDEXABLE_ROLES = new Set(['user', 'assistant']);

/** 从 item_data (原始 JSON 字符串或对象) 提取可检索的 { role, body }; 非对话/空内容返回 null。 */
export function extractSearchDoc(itemData: unknown): { role: string; body: string } | null {
    let data: any = itemData;
    if (typeof itemData === 'string') {
        if (!itemData || itemData.length < 10) return null;
        try {
            data = JSON.parse(itemData);
        } catch {
            return null;
        }
    }
    if (!data || typeof data !== 'object') return null;
    const role = String(data.role ?? '').toLowerCase();
    if (!INDEXABLE_ROLES.has(role)) return null;

    const content = data.content;
    let body = '';
    if (typeof content === 'string') {
        body = content;
    } else if (Array.isArray(content)) {
        const parts: string[] = [];
        let acc = 0;
        for (const part of content) {
            let chunk = '';
            if (typeof part === 'string') chunk = part;
            else if (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string') {
                chunk = (part as { text: string }).text;
            }
            if (!chunk) continue;
            parts.push(chunk);
            acc += chunk.length;
            if (acc >= MAX_BODY_CHARS) break;
        }
        body = parts.join('\n');
    }
    const trimmed = body.trim();
    if (!trimmed) return null;
    return {
        role,
        body: trimmed.length > MAX_BODY_CHARS ? trimmed.slice(0, MAX_BODY_CHARS) : trimmed,
    };
}

function escapeFtsTrigramQuery(q: string): string {
    return `"${q.replace(/"/g, '""')}"`;
}

export class SessionSearchIndex {
    private initialized = false;
    private hasFts = false;
    private state: IndexState = { highId: 0, lowId: 0, done: false };
    private warming: Promise<void> | null = null;
    private unavailable = false;

    constructor(
        private readonly db: Database.Database,
        private readonly stmt: (sql: string) => Database.Statement,
    ) {}

    isReady(): boolean {
        return this.initialized && !this.unavailable;
    }

    isIndexing(): boolean {
        return !this.unavailable && (!this.initialized || !this.state.done);
    }

    private ensureInit(): boolean {
        if (this.unavailable) return false;
        if (this.initialized) return true;
        try {
            this.db.exec(`
                CREATE TABLE IF NOT EXISTS message_search_docs (
                    msg_id     INTEGER PRIMARY KEY,
                    session_id TEXT NOT NULL,
                    seq        INTEGER NOT NULL,
                    role       TEXT NOT NULL,
                    timestamp  INTEGER NOT NULL,
                    body       TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_msd_ts ON message_search_docs(timestamp DESC, msg_id DESC);
                CREATE INDEX IF NOT EXISTS idx_msd_session ON message_search_docs(session_id);
                CREATE TRIGGER IF NOT EXISTS trg_messages_ad_search AFTER DELETE ON messages BEGIN
                    DELETE FROM message_search_docs WHERE msg_id = old.id;
                END;
            `);

            try {
                const existed = !!this.db.prepare(
                    "SELECT 1 FROM sqlite_master WHERE type='table' AND name='message_search_fts'",
                ).get();
                this.db.exec(`
                    CREATE VIRTUAL TABLE IF NOT EXISTS message_search_fts USING fts5(
                        body,
                        content='message_search_docs',
                        content_rowid='msg_id',
                        tokenize='trigram'
                    );
                    CREATE TRIGGER IF NOT EXISTS trg_msd_ai AFTER INSERT ON message_search_docs BEGIN
                        INSERT INTO message_search_fts(rowid, body) VALUES (new.msg_id, new.body);
                    END;
                    CREATE TRIGGER IF NOT EXISTS trg_msd_ad AFTER DELETE ON message_search_docs BEGIN
                        INSERT INTO message_search_fts(message_search_fts, rowid, body) VALUES ('delete', old.msg_id, old.body);
                    END;
                    CREATE TRIGGER IF NOT EXISTS trg_msd_au AFTER UPDATE ON message_search_docs BEGIN
                        INSERT INTO message_search_fts(message_search_fts, rowid, body) VALUES ('delete', old.msg_id, old.body);
                        INSERT INTO message_search_fts(rowid, body) VALUES (new.msg_id, new.body);
                    END;
                `);
                if (!existed) {
                    const docCount = (this.stmt('SELECT COUNT(*) AS c FROM message_search_docs').get() as { c?: number } | undefined)?.c ?? 0;
                    if (docCount > 0) {
                        this.db.exec("INSERT INTO message_search_fts(message_search_fts) VALUES('rebuild')");
                    }
                }
                this.hasFts = true;
            } catch {
                /* 裁剪版 SQLite 不含 FTS5 trigram 时自动降级到 message_search_docs 索引扫描 */
                this.hasFts = false;
            }

            const saved = this.loadState();
            const maxId = this.maxMessageId();
            if (saved) {
                this.state = saved;
                if (maxId < this.state.highId) {
                    /* 库被清空或重置过 → 重建游标 */
                    this.state = { highId: maxId, lowId: maxId + 1, done: maxId === 0 };
                    if (maxId === 0) {
                        this.stmt('DELETE FROM message_search_docs').run();
                    }
                    this.saveState();
                }
            } else {
                this.state = { highId: maxId, lowId: maxId + 1, done: maxId === 0 };
                this.saveState();
            }

            this.initialized = true;
            return true;
        } catch {
            /* 只读库或损坏库 — 退回安全扫描 */
            this.unavailable = true;
            return false;
        }
    }

    private maxMessageId(): number {
        const row = this.stmt('SELECT COALESCE(MAX(id), 0) AS mx FROM messages').get() as { mx?: number } | undefined;
        return Number(row?.mx ?? 0);
    }

    private loadState(): IndexState | null {
        try {
            const row = this.stmt('SELECT value FROM app_state WHERE key = ?').get(STATE_KEY) as { value?: string } | undefined;
            if (!row?.value) return null;
            const parsed = JSON.parse(row.value) as Partial<IndexState>;
            if (typeof parsed.highId !== 'number' || typeof parsed.lowId !== 'number') return null;
            return { highId: parsed.highId, lowId: parsed.lowId, done: Boolean(parsed.done) };
        } catch {
            return null;
        }
    }

    private saveState(): void {
        try {
            this.stmt('INSERT OR REPLACE INTO app_state (key, value) VALUES (?, ?)')
                .run(STATE_KEY, JSON.stringify(this.state));
        } catch { /* ignore */ }
    }

    /** 写路径热同步: insertMessage / insertMessagesBatch 后调用, 新消息/原地更新立即可搜。 */
    onUpsert(sessionId: string, seq: number, itemType: string, itemData: unknown, timestamp: number): void {
        if (!this.initialized || this.unavailable) return;
        try {
            const row = this.stmt('SELECT id FROM messages WHERE session_id = ? AND seq = ?').get(sessionId, seq) as { id?: number } | undefined;
            if (!row?.id) return;
            const msgId = row.id;
            const doc = itemType === 'message' ? extractSearchDoc(itemData) : null;
            if (doc) {
                this.stmt(`
                    INSERT INTO message_search_docs (msg_id, session_id, seq, role, timestamp, body)
                    VALUES (?, ?, ?, ?, ?, ?)
                    ON CONFLICT(msg_id) DO UPDATE SET
                        session_id = excluded.session_id,
                        seq = excluded.seq,
                        role = excluded.role,
                        timestamp = excluded.timestamp,
                        body = excluded.body
                `).run(msgId, sessionId, seq, doc.role, timestamp, doc.body);
            } else {
                this.stmt('DELETE FROM message_search_docs WHERE msg_id = ?').run(msgId);
            }
            if (msgId > this.state.highId) {
                this.state.highId = msgId;
                this.saveState();
            }
        } catch { /* 写索引失败绝不影响主消息落盘 */ }
    }

    /** 追平外部进程 (CLI / kernel sqlite-session) 直接写入的新消息: 按主键 id > highId 范围扫描。 */
    private catchUpNewRows(limit = CATCHUP_BATCH_ROWS): boolean {
        const rows = this.stmt(`
            SELECT id, session_id, seq, item_type, timestamp,
                   CASE WHEN item_type = 'message' THEN item_data ELSE NULL END AS item_data
            FROM messages
            WHERE id > ?
            ORDER BY id ASC
            LIMIT ?
        `).all(this.state.highId, limit) as Array<{
            id: number; session_id: string; seq: number; item_type: string; timestamp: number; item_data: string | null;
        }>;
        if (rows.length === 0) return false;
        const put = this.stmt(`
            INSERT OR REPLACE INTO message_search_docs (msg_id, session_id, seq, role, timestamp, body)
            VALUES (?, ?, ?, ?, ?, ?)
        `);
        runImmediateTransaction(this.db, () => {
            for (const r of rows) {
                if (r.item_data) {
                    const doc = extractSearchDoc(r.item_data);
                    if (doc) put.run(r.id, r.session_id, r.seq, doc.role, r.timestamp, doc.body);
                }
            }
            this.state.highId = rows[rows.length - 1].id;
            this.saveState();
        }, { label: 'searchIndex.catchUp' });
        return rows.length >= limit;
    }

    /** 向历史方向回填一片 (从最新往最老走, 保证最近会话最先可搜)。返回是否还有更多历史待回填。 */
    private backfillSlice(sliceRows = BACKFILL_SLICE_ROWS): boolean {
        if (this.state.done) return false;
        const rows = this.stmt(`
            SELECT id, session_id, seq, item_type, timestamp,
                   CASE WHEN item_type = 'message' THEN item_data ELSE NULL END AS item_data
            FROM messages
            WHERE id < ?
            ORDER BY id DESC
            LIMIT ?
        `).all(this.state.lowId, sliceRows) as Array<{
            id: number; session_id: string; seq: number; item_type: string; timestamp: number; item_data: string | null;
        }>;
        if (rows.length === 0) {
            this.state.lowId = 0;
            this.state.done = true;
            this.saveState();
            return false;
        }
        const put = this.stmt(`
            INSERT OR IGNORE INTO message_search_docs (msg_id, session_id, seq, role, timestamp, body)
            VALUES (?, ?, ?, ?, ?, ?)
        `);
        runImmediateTransaction(this.db, () => {
            for (const r of rows) {
                if (r.item_data) {
                    const doc = extractSearchDoc(r.item_data);
                    if (doc) put.run(r.id, r.session_id, r.seq, doc.role, r.timestamp, doc.body);
                }
            }
            const nextLow = rows[rows.length - 1].id;
            this.state.lowId = nextLow;
            if (rows.length < sliceRows || nextLow <= 1) {
                this.state.done = true;
            }
            this.saveState();
        }, { label: 'searchIndex.backfill' });
        return !this.state.done;
    }

    /** 后台异步预热: 分片建索引, 每片让出事件循环, 绝不冻结主进程。并发调用合并成同一次。 */
    warmAsync(sliceRows = BACKFILL_SLICE_ROWS): Promise<void> {
        if (this.warming) return this.warming;
        this.warming = (async () => {
            if (!this.ensureInit()) return;
            try {
                while (this.catchUpNewRows(CATCHUP_BATCH_ROWS)) {
                    await new Promise<void>((r) => setTimeout(r, 6));
                }
                while (!this.state.done) {
                    this.backfillSlice(sliceRows);
                    if (!this.state.done) {
                        await new Promise<void>((r) => setTimeout(r, 6));
                    }
                }
            } catch { /* 库在预热期间关闭 → 静默退出 */ }
        })().finally(() => {
            this.warming = null;
        });
        return this.warming;
    }

    /** 主查询入口: O(log N) FTS5 trigram (≥3 字符) / 覆盖时间序早停扫描 (1~2 字符)。 */
    search(
        query: string,
        scope: { clause: string; params: any[] },
        opts?: { workspacePath?: string; limit?: number },
    ): SearchMessageRow[] {
        const q = (query || '').trim();
        if (!q) return [];
        const limit = Math.max(1, Math.min(opts?.limit ?? 200, 1000));
        if (!this.ensureInit()) return [];

        /* 1. 追平刚写入的新消息 (通常 0 行, <0.05ms) */
        const moreNew = this.catchUpNewRows(CATCHUP_BATCH_ROWS);

        /* 2. 若历史回填尚未完成: 最多花 12ms 同步扫最新几片 (小库/单测一次扫完), 余下交后台异步完成 */
        if (!this.state.done) {
            const deadline = Date.now() + SYNC_SLICE_BUDGET_MS;
            while (!this.state.done && Date.now() < deadline) {
                this.backfillSlice(BACKFILL_SLICE_ROWS);
            }
        }
        if (moreNew || !this.state.done) {
            void this.warmAsync();
        }

        const wsClause = opts?.workspacePath ? ' AND s.workspace_path = ?' : '';
        const extraParams = opts?.workspacePath ? [opts.workspacePath, ...scope.params] : [...scope.params];
        const codePoints = Array.from(q).length;

        /* 3. ≥3 字符: 走 FTS5 trigram 倒排索引 + CTE 先排 (msg_id, timestamp) 再回表取 body */
        if (this.hasFts && codePoints >= 3) {
            try {
                const ftsQuery = escapeFtsTrigramQuery(q);
                const rows = this.stmt(`
                    WITH matched AS (
                        SELECT d.msg_id AS msg_id, d.session_id AS session_id, d.seq AS seq,
                               d.role AS role, d.timestamp AS timestamp,
                               s.name AS name, s.updated_at AS updated_at
                        FROM message_search_fts f
                        JOIN message_search_docs d ON d.msg_id = f.rowid
                        JOIN sessions s ON s.id = d.session_id
                        WHERE message_search_fts MATCH ?
                          ${wsClause}
                          AND ${scope.clause}
                        ORDER BY d.timestamp DESC, d.msg_id DESC
                        LIMIT ${limit}
                    )
                    SELECT m.session_id, m.seq, m.role, d.body, m.timestamp, m.name, m.updated_at
                    FROM matched m
                    JOIN message_search_docs d ON d.msg_id = m.msg_id
                    ORDER BY m.timestamp DESC, m.msg_id DESC
                `).all(ftsQuery, ...extraParams) as Array<{
                    session_id: string; seq: number; role: string; body: string; timestamp: number; name: string; updated_at: number;
                }>;
                return rows.map((r) => ({
                    sessionId: r.session_id,
                    sessionName: r.name || '',
                    sessionUpdatedAt: r.updated_at || 0,
                    seq: r.seq,
                    itemData: { role: r.role, content: r.body },
                    timestamp: r.timestamp,
                }));
            } catch {
                /* 极端 FTS 语法边界回退下方紧凑索引扫描 */
            }
        }

        /* 4. 1~2 字符短词或无 FTS5: 沿 idx_msd_ts 时间倒序扫紧凑表, 命中 limit 条即停, 零 TEMP B-TREE */
        const caseInvariant = q.toLowerCase() === q.toUpperCase();
        const matchPredicate = caseInvariant
            ? 'instr(d.body, ?) > 0'
            : "d.body LIKE ? ESCAPE '\\'";
        const matchParam = caseInvariant
            ? q
            : `%${q.replace(/[\\%_]/g, (c) => '\\' + c)}%`;
        const rows = this.stmt(`
            SELECT d.session_id AS session_id, d.seq AS seq, d.role AS role, d.body AS body,
                   d.timestamp AS timestamp, s.name AS name, s.updated_at AS updated_at
            FROM message_search_docs d INDEXED BY idx_msd_ts
            JOIN sessions s ON s.id = d.session_id
            WHERE ${matchPredicate}
              ${wsClause}
              AND ${scope.clause}
            ORDER BY d.timestamp DESC, d.msg_id DESC
            LIMIT ${limit}
        `).all(matchParam, ...extraParams) as Array<{
            session_id: string; seq: number; role: string; body: string; timestamp: number; name: string; updated_at: number;
        }>;
        return rows.map((r) => ({
            sessionId: r.session_id,
            sessionName: r.name || '',
            sessionUpdatedAt: r.updated_at || 0,
            seq: r.seq,
            itemData: { role: r.role, content: r.body },
            timestamp: r.timestamp,
        }));
    }
}
