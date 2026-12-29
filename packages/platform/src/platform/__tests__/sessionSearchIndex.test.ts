import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NeoxDatabase } from '../database.js';
import { extractSearchDoc } from '../sessionSearchIndex.js';

let dir: string | null = null;
const prevEnv: Record<string, string | undefined> = {};

afterEach(() => {
  for (const [k, v] of Object.entries(prevEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  if (dir) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* noop */ }
    dir = null;
  }
});

function openDb(): { db: NeoxDatabase; dbPath: string } {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neox-searchidx-'));
  for (const k of ['NEOX_DB_ENCRYPT', 'NEOX_HOME']) prevEnv[k] = process.env[k];
  process.env.NEOX_DB_ENCRYPT = '0';
  process.env.NEOX_HOME = dir;
  const dbPath = path.join(dir, 'neox.db');
  return { db: new NeoxDatabase(dbPath), dbPath };
}

function addSession(db: NeoxDatabase, id: string, name: string, workspacePath = '/ws/a', updatedAt = 1000): void {
  db.upsertSession({
    id, name, modelId: 'm', workspacePath, createdAt: updatedAt, updatedAt, totalTokens: 0, contextUsed: 0,
  });
}

describe('extractSearchDoc', () => {
  it('提取 user/assistant 纯文本并跳过图片 base64 与 system/tool 消息', () => {
    expect(extractSearchDoc({ role: 'system', content: 'sys prompt' })).toBeNull();
    expect(extractSearchDoc({ role: 'tool', content: 'tool out' })).toBeNull();
    expect(extractSearchDoc({
      role: 'user',
      content: [
        { type: 'text', text: '看这张截图' },
        { type: 'image', source: { type: 'base64', data: 'A'.repeat(200_000) } },
        { type: 'text', text: '哪里有问题' },
      ],
    })).toEqual({ role: 'user', body: '看这张截图\n哪里有问题' });
  });
});

describe('SessionSearchIndex (FTS5 trigram + 紧凑物化索引)', () => {
  it('支持中英文长词、1~2 字短词、大小写不敏感、特殊字符、工作区过滤与时间倒序', async () => {
    const { db } = openDb();
    addSession(db, 's1', '旧会话', '/ws/a', 100);
    addSession(db, 's2', '新会话', '/ws/b', 200);

    db.insertMessage('s1', 1, 'message', { role: 'user', content: 'Hello Codex world 100% ready' }, 1000);
    db.insertMessage('s1', 2, 'message', { role: 'assistant', content: '益生菌缓解肠道痉挛测试报告' }, 2000);
    db.insertMessage('s1', 3, 'message', { role: 'system', content: 'system secret Codex 测试' }, 2500);
    db.insertMessage('s1', 4, 'compaction_snapshot', { huge: 'Codex 测试 ' + 'x'.repeat(50_000) }, 2600);
    db.insertMessage('s2', 1, 'message', { role: 'user', content: 'codex 配置与测试指南 foo-bar "quoted"' }, 3000);

    await db.warmSearchIndex(10);
    expect(db.isSearchIndexing()).toBe(false);

    // ≥3 字符英文 (大小写不敏感, 跳过 system 与 snapshot, 新→旧)
    const rCodex = db.searchMessages('Codex');
    expect(rCodex.map((r) => `${r.sessionId}:${r.seq}`)).toEqual(['s2:1', 's1:1']);

    // ≥3 字符中文 (trigram)
    const rCjk3 = db.searchMessages('益生菌');
    expect(rCjk3.map((r) => `${r.sessionId}:${r.seq}`)).toEqual(['s1:2']);

    // 2 字符中文 (instr 早停路径)
    const rCjk2 = db.searchMessages('测试');
    expect(rCjk2.map((r) => `${r.sessionId}:${r.seq}`)).toEqual(['s2:1', 's1:2']);

    // 1 字符英文
    const r1 = db.searchMessages('h');
    expect(r1.map((r) => `${r.sessionId}:${r.seq}`)).toEqual(['s1:1']);

    // 特殊字符 (%, -, ")
    expect(db.searchMessages('100%').map((r) => r.sessionId)).toEqual(['s1']);
    expect(db.searchMessages('foo-bar').map((r) => r.sessionId)).toEqual(['s2']);
    expect(db.searchMessages('"quoted"').map((r) => r.sessionId)).toEqual(['s2']);

    // 工作区过滤
    expect(db.searchMessages('测试', { workspacePath: '/ws/a' }).map((r) => r.sessionId)).toEqual(['s1']);

    // 无命中
    expect(db.searchMessages('完全不存在的关键词xyz')).toEqual([]);

    db.close();
  });

  it('增删改实时同步: 新消息可立即搜到, 原地更新生效, 删除会话自动从索引消失', async () => {
    const { db, dbPath } = openDb();
    addSession(db, 's1', '会话1');
    db.insertMessage('s1', 1, 'message', { role: 'user', content: '初始内容 alpha' }, 100);
    await db.warmSearchIndex();

    expect(db.searchMessages('alpha')).toHaveLength(1);

    // 新增消息 (不调用 warmSearchIndex 也应立即命中)
    db.insertMessage('s1', 2, 'message', { role: 'assistant', content: '新增回答 beta-token' }, 200);
    expect(db.searchMessages('beta-token')).toHaveLength(1);

    // 原地更新 seq=1
    db.insertMessage('s1', 1, 'message', { role: 'user', content: '改写后的 gamma-token' }, 300);
    expect(db.searchMessages('alpha')).toHaveLength(0);
    expect(db.searchMessages('gamma-token')).toHaveLength(1);

    // 删单条消息
    db.deleteMessage('s1', 2);
    expect(db.searchMessages('beta-token')).toHaveLength(0);

    // 删整条会话 (CASCADE 触发器清理)
    db.deleteSession('s1');
    expect(db.searchMessages('gamma-token')).toHaveLength(0);

    // 外部重开库直接复用落盘索引 + 追平增量
    addSession(db, 's2', '会话2');
    db.insertMessage('s2', 1, 'message', { role: 'user', content: '持久化检验 persist-ok' }, 400);
    db.close();

    const reopened = new NeoxDatabase(dbPath);
    expect(reopened.searchMessages('persist-ok')).toHaveLength(1);
    reopened.close();
  });

  it('大规模库 (含大体积 snapshot + 数千消息) 检索耗时应保持毫秒级', async () => {
    const { db } = openDb();
    const bigBlob = 'Z'.repeat(80_000);
    for (let s = 0; s < 30; s++) {
      addSession(db, `s${s}`, `项目会话 ${s}`, '/ws/perf', 1000 + s);
      const batch: Array<{ seq: number; itemType: string; itemData: any; timestamp: number }> = [];
      for (let i = 1; i <= 60; i++) {
        batch.push({
          seq: i * 2 - 1,
          itemType: 'message',
          itemData: { role: i % 2 ? 'user' : 'assistant', content: `第 ${s}-${i} 条普通对话内容 typescript performance check ${i === 30 && s === 15 ? 'UNIQUE_NEEDLE_999' : ''}` },
          timestamp: s * 1000 + i,
        });
        batch.push({
          seq: i * 2,
          itemType: i % 15 === 0 ? 'compaction_snapshot' : 'tool_result',
          itemData: { payload: i % 15 === 0 ? bigBlob : 'tool output snippet' },
          timestamp: s * 1000 + i,
        });
      }
      db.insertMessagesBatch(`s${s}`, batch);
    }

    await db.warmSearchIndex(300);

    const t0 = performance.now();
    const hitNeedle = db.searchMessages('UNIQUE_NEEDLE_999');
    const msNeedle = performance.now() - t0;

    const t1 = performance.now();
    const hitShort = db.searchMessages('a', { limit: 100 });
    const msShort = performance.now() - t1;

    const t2 = performance.now();
    const hitCjk2 = db.searchMessages('普通', { limit: 100 });
    const msCjk2 = performance.now() - t2;

    const t3 = performance.now();
    const hitMiss = db.searchMessages('不存在的词xyz999');
    const msMiss = performance.now() - t3;

    expect(hitNeedle).toHaveLength(1);
    expect(hitShort.length).toBe(100);
    expect(hitCjk2.length).toBe(100);
    expect(hitMiss).toHaveLength(0);

    expect(msNeedle).toBeLessThan(100);
    expect(msShort).toBeLessThan(100);
    expect(msCjk2).toBeLessThan(100);
    expect(msMiss).toBeLessThan(100);

    db.close();
  });
});
