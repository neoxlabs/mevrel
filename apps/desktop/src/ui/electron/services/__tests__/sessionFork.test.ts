/**
 * 对话分叉 (V-27) —— 用真 NeoxDatabase (临时文件) 测, 风险全在 SQL 上:
 * 切点数错一位 = 界面带到 A、模型记到 B, 两边都不报错。每条断言都读回来数。
 *
 * 核心: 分叉出的新会话历史 = 原会话截到那一轮为止; 原会话一行不变。
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { applySessionFork, forkedSessionName, planSessionFork, type ForkSqlDb } from '../sessionFork.js';

let tmpDir: string;
let db: import('@mevrel/platform/platform/database.js').NeoxDatabase;
const SRC = 'sess-src';
let tgtN = 0;

function ensureSession(id: string): void {
  const now = Date.now();
  db.upsertSession({ id, name: id, modelId: 'test', workspacePath: '/tmp', createdAt: now, updatedAt: now, totalTokens: 0, contextUsed: 0 });
}
const raw = (): ForkSqlDb => db.getRawDb() as unknown as ForkSqlDb;

let seq = 0;
function put(sid: string, itemType: string, itemData: unknown): void {
  db.insertMessage(sid, seq++, itemType, itemData, 1000 + seq);
}

/** 一轮: 用户问 → 助手调工具 → 工具结果 → 助手答; 时间线三张卡 */
function seedTurn(n: number): void {
  put(SRC, 'message', { role: 'user', content: `问题${n}` });
  put(SRC, 'message', { role: 'assistant', content: '', tool_calls: [{ id: `c${n}`, type: 'function', function: { name: 'read_file', arguments: '{}' } }] });
  put(SRC, 'message', { role: 'tool', tool_call_id: `c${n}`, content: `文件${n}` });
  put(SRC, 'message', { role: 'assistant', content: `回答${n}` });
  db.upsertTimelineEntries(SRC, [
    { id: `u${n}`, type: 'user_message', detail: `问题${n}` },
    { id: `t${n}`, type: 'tool_call', title: 'read_file' },
    { id: `a${n}`, type: 'assistant_message', detail: `回答${n}` },
  ]);
}

function engine(sid: string): string[] {
  return db.getMessages(sid, undefined, { excludeItemTypes: [] })
    .filter((r) => r.itemType !== 'meta')
    .map((r) => r.itemType === 'message' ? `${r.itemData.role}:${r.itemData.content || r.itemData.tool_calls?.[0]?.id || ''}` : r.itemType);
}
function timeline(sid: string): string[] {
  return db.getTimeline(sid).map((e: { id: string }) => e.id);
}

function fork(anchor: string): { target: string; res: ReturnType<typeof applySessionFork> } {
  const planned = planSessionFork(raw(), SRC, anchor);
  if (!planned.ok) throw new Error(planned.reason);
  const target = `sess-fork-${++tgtN}`;
  ensureSession(target);
  db.insertMessage(target, 0, 'meta', { sessionId: target }, 1);
  return { target, res: applySessionFork(raw(), planned.plan, target) };
}

beforeAll(async () => {
  process.env.NEOX_DB_ENCRYPT = '0';
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neox-fork-db-'));
  const { NeoxDatabase } = await import('@mevrel/platform/platform/database.js');
  db = new NeoxDatabase(path.join(tmpDir, 'test.db'));
  ensureSession(SRC);
});

afterAll(() => {
  try { db?.close(); } catch { /* ignore */ }
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
});

beforeEach(() => {
  db.clearMessages(SRC);
  db.clearTimeline(SRC);
  seq = 0;
  put(SRC, 'meta', { sessionId: SRC });
  seedTurn(1); seedTurn(2); seedTurn(3);
});

describe('planSessionFork + applySessionFork', () => {
  it('点在第 2 轮的用户消息上: 两边都带到第 2 轮结束 (含它的回答), 第 3 轮不带', () => {
    const before = { e: engine(SRC), t: timeline(SRC) };
    const { target, res } = fork('u2');
    expect(engine(target)).toEqual([
      'user:问题1', 'assistant:c1', 'tool:文件1', 'assistant:回答1',
      'user:问题2', 'assistant:c2', 'tool:文件2', 'assistant:回答2',
    ]);
    expect(timeline(target)).toEqual(['u1', 't1', 'a1', 'u2', 't2', 'a2']);
    expect(res).toEqual({ messages: 8, entries: 6 });
    /* 原会话一行不变 */
    expect(engine(SRC)).toEqual(before.e);
    expect(timeline(SRC)).toEqual(before.t);
  });

  it('点在一轮的结论 (助手回复) 上: 同样带到这一轮结束', () => {
    const { target } = fork('a1');
    expect(engine(target)).toEqual(['user:问题1', 'assistant:c1', 'tool:文件1', 'assistant:回答1']);
    expect(timeline(target)).toEqual(['u1', 't1', 'a1']);
  });

  it('点在最后一轮: 全部带上', () => {
    const { target } = fork('a3');
    expect(engine(target)).toEqual(engine(SRC));
    expect(timeline(target)).toEqual(timeline(SRC));
  });

  it('切点之前的压缩快照跟着走, 之后的不带 (新会话退回读原始消息行)', () => {
    /* 第 2 轮末压缩一次, 第 3 轮后又压缩一次 —— 快照行插在对应位置 */
    db.clearMessages(SRC); db.clearTimeline(SRC); seq = 0;
    put(SRC, 'meta', { sessionId: SRC });
    seedTurn(1); seedTurn(2);
    put(SRC, 'compaction_snapshot', { v: 1, messages: [{ role: 'user', content: '摘要1-2' }] });
    seedTurn(3);
    put(SRC, 'compaction_snapshot', { v: 1, messages: [{ role: 'user', content: '摘要1-3' }] });
    seedTurn(4);

    /* 第 2 轮到第 3 轮的用户消息之前为止: 第一份快照在里面, 第二份 (第 3 轮后才压缩) 不在 */
    const at2 = engine(fork('u2').target);
    expect(at2.filter((t) => t === 'compaction_snapshot')).toHaveLength(1);
    expect(at2.slice(-2)).toEqual(['assistant:回答2', 'compaction_snapshot']);
    expect(at2).not.toContain('user:问题3');

    const at1 = fork('u1').target;
    expect(engine(at1)).toEqual(['user:问题1', 'assistant:c1', 'tool:文件1', 'assistant:回答1']);
  });

  it('新会话 seq 接在自己的 meta 后面, 顺序跟原来一致; 再往里追加不撞号', () => {
    const { target } = fork('u2');
    const seqs = db.getMessages(target, undefined, { excludeItemTypes: [] }).map((r) => r.seq);
    expect(seqs[0]).toBe(0);
    expect([...seqs].sort((a, b) => a - b)).toEqual(seqs);
    expect(new Set(seqs).size).toBe(seqs.length);
  });

  it('锚点不在库里: 拒绝, 不建不搬', () => {
    expect(planSessionFork(raw(), SRC, 'nope')).toEqual({ ok: false, reason: 'anchor-not-found' });
  });

  it('引擎侧用户消息比界面少 (两套日志对不上): 拒绝, 不硬切', () => {
    /* 界面上多一条引擎侧没有的用户消息 */
    db.upsertTimelineEntries(SRC, [{ id: 'u-ghost1', type: 'user_message' }, { id: 'u-ghost2', type: 'user_message' }, { id: 'u-ghost3', type: 'user_message' }]);
    expect(planSessionFork(raw(), SRC, 'u1')).toEqual({ ok: false, reason: 'history-mismatch' });
  });
});

describe('forkedSessionName', () => {
  it('原名 + 后缀; 分叉的分叉不叠后缀', () => {
    expect(forkedSessionName('改登录页', '(分叉)')).toBe('改登录页 (分叉)');
    expect(forkedSessionName('改登录页 (分叉)', '(分叉)')).toBe('改登录页 (分叉)');
    expect(forkedSessionName('Fix login', '(fork)')).toBe('Fix login (fork)');
  });
});
