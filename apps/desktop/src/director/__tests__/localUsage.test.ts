/** 本机全部用量: 读 CLI 自己的会话记录 (Codex rollout / Claude projects) */
import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { parseCodexSession, addClaudeMsg, claudeSessionRecords, parseClaudeUsageLine, requestStartAt, readLocalUsage, parseAgyGen, parseAgyStepTime, agyConversationRecords, pbFields, type DayAgg } from '../localUsage.js';
import { parseAppServerLimits } from '../../agentHub/liveQuota.js';

/* 最小 protobuf 编码 (测试造数据用): [字段号, 值] —— number = varint, string / Buffer / 数组 = 长度段 (数组是嵌套消息) */
type PbVal = number | string | Buffer | PbMsg;
type PbMsg = Array<[number, PbVal]>;
const vint = (n: number) => { const out: number[] = []; do { let b = n % 128; n = Math.floor(n / 128); if (n) b |= 0x80; out.push(b); } while (n); return Buffer.from(out); };
const pb = (m: PbMsg): Buffer => Buffer.concat(m.map(([f, v]) => {
  if (typeof v === 'number') return Buffer.concat([vint(f * 8), vint(v)]);
  const b = Array.isArray(v) ? pb(v) : Buffer.isBuffer(v) ? v : Buffer.from(v);
  return Buffer.concat([vint(f * 8 + 2), vint(b.length), b]);
}));

describe('反重力会话库', () => {
  const gen = (input: number, cached: number, output: number, step: number, model = 'gemini-4-neon') =>
    pb([[1, [[3, 1532], [4, [[1, 1532], [2, input], [3, output], ...(cached ? [[5, cached] as [number, PbVal]] : []), [6, 24], [9, 7]]], [19, model], [20, [[1, 'used_claude'], [2, 'false']]], [20, [[1, 'last_step_index'], [2, String(step)]]]]]]);
  it('一次调用: 未命中 2 / 输出 3 / 缓存读 5 / 思考 9 / 模型 19 / 对应哪一步', () => {
    expect(parseAgyGen(gen(2796, 37685, 386, 23))).toEqual({ input: 2796, cached: 37685, output: 386, reasoning: 7, model: 'gemini-4-neon', stepIndex: 23 });
    expect(parseAgyGen(Buffer.from([0xff, 0xff]))).toBeNull();
    expect(pbFields(pb([[1, 5]]))?.get(1)).toEqual([5]);
  });
  it('步骤时间: metadata 1 → 1 (秒)', () => {
    expect(parseAgyStepTime(pb([[1, [[1, 1795181227]]]]))).toBe(1795181227_000);
    expect(parseAgyStepTime(pb([[2, 1]]))).toBeNull();
  });
  it('按本地日期聚合; input 含缓存读 (跟账本同口径)', () => {
    const t = new Date(2026, 10, 20, 10).getTime();
    const recs = agyConversationRecords('/x/c1.db', 'antigravity:~/.gemini', [
      { ...parseAgyGen(gen(100, 1000, 10, 0))!, at: t },
      { ...parseAgyGen(gen(50, 2000, 5, 2, 'gemini-4-carbon'))!, at: t + 60_000 },
      { ...parseAgyGen(gen(7, 0, 1, 4))!, at: t + 86_400_000 },
    ], '/repo');
    expect(recs).toHaveLength(2);
    expect(recs[0]).toMatchObject({ vendor: 'antigravity', agentId: 'antigravity', meta: { kind: 'local', channel: '/repo', model: 'gemini-4-carbon' } });
    expect(recs[0].usage).toMatchObject({ input: 3150, cachedInput: 3000, output: 15, reasoning: 14 });
  });
});

describe('Codex 实时额度 (app-server)', () => {
  it('camelCase 快照 → 我们的; resetsAt 秒转毫秒', () => {
    const r = parseAppServerLimits({ limitId: 'codex', primary: { usedPercent: 12, windowDurationMins: 300, resetsAt: 1798295894 }, secondary: { usedPercent: 40, windowDurationMins: 10080, resetsAt: 1798395894 }, credits: { hasCredits: false, unlimited: false, balance: null }, planType: 'plus' }, 1)!;
    expect(r.primary).toEqual({ usedPercent: 12, windowMinutes: 300, resetsAt: 1798295894_000 });
    expect(r.secondary?.windowMinutes).toBe(10080);
    expect(r.planType).toBe('plus');
  });
  it('还没开始计的窗口 (0% 且重置 = 现在 + 窗口长度) → 不给重置时间', () => {
    const at = 1_795_800_000_000;
    const r = parseAppServerLimits({ primary: { usedPercent: 0, windowDurationMins: 43200, resetsAt: Math.round((at + 43200 * 60_000) / 1000) + 30 } }, at)!;
    expect(r.primary?.resetsAt).toBeNull();
    /* 用过了 (或重置时间不是「现在 + 窗口」) 就照报 */
    expect(parseAppServerLimits({ primary: { usedPercent: 3, windowDurationMins: 43200, resetsAt: Math.round((at + 43200 * 60_000) / 1000) } }, at)!.primary?.resetsAt).not.toBeNull();
  });
  it('API Key 账号 (没有窗口也没有点数) → null', () => {
    expect(parseAppServerLimits({ limitId: 'codex', primary: null, secondary: null, credits: null }, 1)).toBeNull();
  });
});

const tc = (ts: string, input: number, cached: number, output: number) =>
  JSON.stringify({ timestamp: ts, type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: input, cached_input_tokens: cached, output_tokens: output, reasoning_output_tokens: 10 } } } });

describe('Codex 会话', () => {
  it('头取 cwd / 开始时间, 尾取最后一条累计和模型', () => {
    const head = JSON.stringify({ type: 'session_meta', payload: { cwd: '/repo/a', timestamp: '2026-11-20T01:00:00Z' } });
    const tail = [JSON.stringify({ type: 'turn_context', payload: { model: 'gpt-6-astra' } }), tc('2026-11-20T01:05:00Z', 100, 40, 5), tc('2026-11-20T01:10:00Z', 900, 600, 50)].join('\n');
    const r = parseCodexSession(head, tail, '/x/rollout-1.jsonl', 'codex:~/.codex')!;
    expect(r.usage).toMatchObject({ input: 900, cachedInput: 600, output: 50, model: 'gpt-6-astra' });
    expect(r.meta).toMatchObject({ kind: 'local', channel: '/repo/a' });
    expect(r.endedAt - r.at).toBe(10 * 60_000);
  });
  it('没有 token_count 的会话不算', () => {
    expect(parseCodexSession('', '{}', 'f', 'a')).toBeNull();
  });
});

describe('Claude 会话', () => {
  const line = (id: string, ts: string, u: Record<string, number>) =>
    JSON.stringify({ type: 'assistant', timestamp: ts, requestId: 'r', cwd: '/repo/b', message: { id, model: 'claude-opus-5-5', usage: u } });
  it('同一条消息重复写 usage: 取各项最大, 不重复累加', () => {
    const st = { days: {} as Record<string, DayAgg>, recent: [] as Array<[string, any]> };
    for (const l of [
      line('m1', '2026-11-20T10:00:00Z', { input_tokens: 5, cache_read_input_tokens: 100, output_tokens: 3 }),
      line('m1', '2026-11-20T10:00:01Z', { input_tokens: 5, cache_read_input_tokens: 100, output_tokens: 40 }),
      line('m2', '2026-11-20T10:01:00Z', { input_tokens: 2, cache_creation_input_tokens: 50, output_tokens: 7 }),
    ]) { const e = parseClaudeUsageLine(l)!; addClaudeMsg(st, e.key, e.msg); }
    const [r] = claudeSessionRecords('f', 'claude:~/.claude', st.days, '/repo/b');
    /* input 含缓存写 + 读: 5+100 + 2+50 */
    expect(r.usage).toMatchObject({ input: 157, cachedInput: 100, cacheCreation: 50, output: 47, model: 'claude-opus-5-5' });
  });
  it('生成速度: 请求起点 (前一条 user 行) → 这条消息最后一块; 超过 10 分钟的不算', () => {
    const st = { days: {} as Record<string, DayAgg>, recent: [] as Array<[string, any]>, lastReqAt: null as number | null };
    const user = (ts: string) => JSON.stringify({ type: 'user', timestamp: ts, message: { content: 'x' } });
    for (const l of [
      user('2026-11-20T10:00:00Z'),
      line('m1', '2026-11-20T10:00:02Z', { input_tokens: 5, output_tokens: 10 }),
      line('m1', '2026-11-20T10:00:10Z', { input_tokens: 5, output_tokens: 400 }),
      user('2026-11-20T10:00:11Z'),
      line('m2', '2026-11-20T10:00:21Z', { input_tokens: 5, output_tokens: 200 }),
      user('2026-11-20T11:00:00Z'),
      line('m3', '2026-11-20T11:30:00Z', { input_tokens: 5, output_tokens: 999 }),
    ]) {
      const e = parseClaudeUsageLine(l);
      if (!e) { const t = requestStartAt(l); if (t != null) st.lastReqAt = t; continue; }
      addClaudeMsg(st, e.key, { ...e.msg, t0: st.lastReqAt });
    }
    const [r] = claudeSessionRecords('f', 'a', st.days, null);
    /* m1 10 秒 400 + m2 10 秒 200 = 600 / 20 秒; m3 等了 30 分钟不算 */
    expect(r.usage.modelMs).toBe(20_000);
    expect(r.usage.decodeTokPerSec).toBe(30);
  });
  it('跨天的会话按天切成两条', () => {
    const st = { days: {} as Record<string, DayAgg>, recent: [] as Array<[string, any]> };
    addClaudeMsg(st, 'a', { at: new Date(2026, 10, 20, 23, 50).getTime(), input: 1, cw: 0, cr: 0, output: 1, model: 'x' });
    addClaudeMsg(st, 'b', { at: new Date(2026, 10, 21, 0, 10).getTime(), input: 2, cw: 0, cr: 0, output: 2, model: 'x' });
    expect(claudeSessionRecords('f', 'a', st.days, null)).toHaveLength(2);
  });
  it('<synthetic> 和不是 assistant 的行不算', () => {
    expect(parseClaudeUsageLine(JSON.stringify({ type: 'assistant', timestamp: '2026-11-20T00:00:00Z', message: { model: '<synthetic>', usage: { input_tokens: 9 } } }))).toBeNull();
    expect(parseClaudeUsageLine(JSON.stringify({ type: 'user', usage: 1, assistant: 1 }))).toBeNull();
  });
});

describe('readLocalUsage: 真目录', () => {
  it('Codex 按日期目录 + Claude projects, 一个账号目录只扫一次', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nx-local-'));
    const now = new Date(2026, 10, 25, 12).getTime();
    const d = new Date(now);
    const cdir = path.join(root, '.codex', 'sessions', '2026', '11', String(d.getDate()));
    fs.mkdirSync(cdir, { recursive: true });
    fs.writeFileSync(path.join(cdir, 'rollout-a.jsonl'), [JSON.stringify({ type: 'session_meta', payload: { cwd: '/r' } }), tc(new Date(now).toISOString(), 1000, 200, 30)].join('\n') + '\n');
    const pdir = path.join(root, '.claude', 'projects', '-r');
    fs.mkdirSync(pdir, { recursive: true });
    fs.writeFileSync(path.join(pdir, 's.jsonl'), JSON.stringify({ type: 'assistant', timestamp: new Date(now).toISOString(), message: { id: 'm', model: 'claude-x', usage: { input_tokens: 10, output_tokens: 5 } } }) + '\n');
    const { records, progress } = await readLocalUsage([
      { vendor: 'codex', configDir: path.join(root, '.codex'), id: 'codex:a' },
      { vendor: 'codex', configDir: path.join(root, '.codex'), id: 'codex:a' },
      { vendor: 'claude', configDir: path.join(root, '.claude'), id: 'claude:a' },
    ], now - 7 * 86_400_000, now + 1000);
    expect(records.map((r) => r.vendor).sort()).toEqual(['claude', 'codex']);
    expect(progress.done).toBe(true);
  });
});
