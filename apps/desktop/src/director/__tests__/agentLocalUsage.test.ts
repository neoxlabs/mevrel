/** M-01 其余几家本机用量: 每家一行的解析 + 按会话 × 日聚合的口径 (input 含缓存读 / 写) */
import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as zlib from 'node:zlib';
import { kimiAliases, parseCodebuddyLine, parseDshLine, parseKimiLine, parsePiLine, scanOtherAgents, sessionRecords, zstdAllFrames } from '../agentLocalUsage.js';

const T = Date.parse('2026-11-20T10:00:00');

describe('sessionRecords', () => {
  it('input = 未命中 + 缓存读 + 缓存写; 同 key 只算一次 (取大); 跨天拆成两条; 模型取用量最大的', () => {
    const recs = sessionRecords('pi', 's1', [
      { at: T, input: 100, cacheRead: 50, cacheWrite: 10, output: 20, reasoning: 5, model: 'a', key: 'm1' },
      { at: T + 1000, input: 120, cacheRead: 50, cacheWrite: 10, output: 30, reasoning: 5, model: 'a', key: 'm1' },
      { at: T + 2000, input: 1, cacheRead: 0, cacheWrite: 0, output: 1, reasoning: 0, model: 'b' },
      { at: T + 86_400_000, input: 7, cacheRead: 0, cacheWrite: 0, output: 3, reasoning: 0, model: 'b' },
    ], '/w');
    expect(recs).toHaveLength(2);
    const d1 = recs.find((r) => r.at === T)!;
    expect(d1.usage).toMatchObject({ input: 121 + 60, cachedInput: 50, cacheCreation: 10, output: 31, reasoning: 5, model: 'a' });
    expect(d1).toMatchObject({ agentId: 'pi', vendor: null, accountId: 'agent:pi', meta: { kind: 'local', channel: '/w', model: 'a' } });
  });
  it('全是 0 的调用不出记录; 范围外的天不要', () => {
    expect(sessionRecords('pi', 's', [{ at: T, input: 0, cacheRead: 0, cacheWrite: 0, output: 0, reasoning: 0, model: null }], null)).toEqual([]);
    expect(sessionRecords('pi', 's', [{ at: T, input: 1, cacheRead: 0, cacheWrite: 0, output: 1, reasoning: 0, model: null }], null, T + 86_400_000 * 2)).toEqual([]);
  });
});

describe('一行解析', () => {
  it('Pi: session 头给 cwd; assistant 的 usage (input 不含缓存)', () => {
    expect(parsePiLine(JSON.stringify({ type: 'session', id: 'x', cwd: '/w/a' }))).toEqual({ cwd: '/w/a' });
    const r = parsePiLine(JSON.stringify({ type: 'message', id: 'e1', message: { role: 'assistant', model: 'ds', timestamp: T, usage: { input: 3853, output: 100, cacheRead: 7, cacheWrite: 0, reasoning: 40 } } }));
    expect(r?.call).toMatchObject({ at: T, input: 3853, cacheRead: 7, output: 100, reasoning: 40, model: 'ds', key: 'e1' });
    expect(parsePiLine(JSON.stringify({ type: 'message', message: { role: 'user', content: 'usage' } }))).toBeNull();
  });
  it('Kimi: usage.record, 别名换成真模型; session 级汇总不算 (免得重复)', () => {
    const alias = kimiAliases('default_model = "a6-flash"\n[providers.a6]\nmodel = "nope"\n[models.a6-flash]\nprovider = "a6"\nmodel = "deepseek-v4.1-flash"\n');
    expect(alias).toEqual({ 'a6-flash': 'deepseek-v4.1-flash' });
    const line = (scope: string) => JSON.stringify({ type: 'usage.record', model: 'a6-flash', usage: { inputOther: 21188, output: 63, inputCacheRead: 5, inputCacheCreation: 1 }, usageScope: scope, time: T });
    expect(parseKimiLine(line('turn'), alias)).toMatchObject({ input: 21188, cacheRead: 5, cacheWrite: 1, output: 63, model: 'deepseek-v4.1-flash' });
    expect(parseKimiLine(line('session'), alias)).toBeNull();
  });
  it('WorkBuddy (CodeBuddy): input_tokens 含缓存读 → 拆出未命中; 模型取 providerData', () => {
    const r = parseCodebuddyLine(JSON.stringify({ id: 'a1', type: 'message', role: 'assistant', timestamp: T, cwd: '/w', providerData: { model: 'deepseek-v4.1-flash', usage: { outputTokensDetails: [{ reasoning_tokens: 560 }] } }, message: { usage: { input_tokens: 30669, output_tokens: 1719, cache_read_input_tokens: 8320 } } }));
    expect(r).toEqual({ call: { at: T, input: 30669 - 8320, cacheRead: 8320, cacheWrite: 0, output: 1719, reasoning: 560, model: 'deepseek-v4.1-flash', key: 'a1' }, cwd: '/w' });
    /* 跟 sessionRecords 合起来: 总输入 = 原来的 input_tokens */
    expect(sessionRecords('workbuddy', 's', [r!.call], null)[0].usage.input).toBe(30669);
  });
  it('DSH: assistant/message 的 usage (input 不含缓存读)', () => {
    const r = parseDshLine(JSON.stringify({ type: 'assistant/message', time: T, data: { message: { id: 'm', source: { model: 'deepseek-v4.1-flash' } }, usage: { inputTokens: 8476, outputTokens: 3, cacheReadTokens: 128, reasoningTokens: 0 } } }));
    expect(r).toMatchObject({ at: T, input: 8476, cacheRead: 128, output: 3, model: 'deepseek-v4.1-flash', key: 'm' });
  });
});

describe.skipIf(!(zlib as any).zstdCompressSync)('zstdAllFrames (DSH 多帧文件)', () => {
  it('几帧接在一起: 一帧一帧解再拼 (Electron 自带的只解第一帧)', () => {
    const a = (zlib as any).zstdCompressSync(Buffer.from('line-1\n'));
    const b = (zlib as any).zstdCompressSync(Buffer.from('line-2\n'));
    /* 模拟 Electron: 只认第一帧 */
    const firstOnly = (buf: Buffer) => { const out = (zlib as any).zstdDecompressSync(buf); if (buf.length > a.length && buf.equals(Buffer.concat([a, b]))) return out.subarray(0, 7); return out; };
    expect(firstOnly(Buffer.concat([a, b])).toString()).toBe('line-1\n');
    expect(zstdAllFrames(Buffer.concat([a, b]), firstOnly).toString()).toBe('line-1\nline-2\n');
  });
});

describe('scanOtherAgents (临时目录)', () => {
  it('Pi / Kimi / WorkBuddy / DSH 文件都读到, 账号是 agent:<id>', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nx-alu-'));
    const homes = { pi: path.join(root, 'pi'), kimi: path.join(root, 'kimi'), workbuddy: [path.join(root, 'wb')], dsh: path.join(root, 'dsh'), opencodeDb: path.join(root, 'none.db'), zcodeDb: path.join(root, 'none2.db') };
    const w = (f: string, s: string | Buffer) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); };
    const now = Date.now();
    w(path.join(homes.pi, 'sessions', '--w--', 'x_1.jsonl'), [JSON.stringify({ type: 'session', cwd: '/w/pi' }), JSON.stringify({ type: 'message', message: { role: 'assistant', model: 'ds', timestamp: now, usage: { input: 10, output: 2 } } })].join('\n'));
    w(path.join(homes.kimi, 'config.toml'), '[models.k]\nmodel = "kimi-real"\n');
    w(path.join(homes.kimi, 'sessions', 'wd_a', 'session_1', 'state.json'), JSON.stringify({ cwd: '/w/kimi' }));
    w(path.join(homes.kimi, 'sessions', 'wd_a', 'session_1', 'agents', 'main', 'wire.jsonl'), JSON.stringify({ type: 'usage.record', model: 'k', usage: { inputOther: 5, output: 1 }, time: now }));
    w(path.join(homes.workbuddy[0], 'p', 's.jsonl'), JSON.stringify({ type: 'message', role: 'assistant', timestamp: now, cwd: '/w/wb', providerData: { model: 'm' }, message: { usage: { input_tokens: 9, output_tokens: 1 } } }));
    if ((zlib as any).zstdCompressSync) w(path.join(homes.dsh, 'sessions', '--w--', 'session-1', 'session.v3.jsonl.zstd'), (zlib as any).zstdCompressSync(Buffer.from([JSON.stringify({ type: 'session', cwd: '/w/dsh' }), JSON.stringify({ type: 'assistant/message', time: now, data: { usage: { inputTokens: 4, outputTokens: 1 } } })].join('\n'))));
    const recs = await scanOtherAgents(now - 86_400_000, now + 1000, homes);
    const by = Object.fromEntries(recs.map((r) => [r.agentId, r]));
    expect(by.pi).toMatchObject({ accountId: 'agent:pi', meta: { channel: '/w/pi' }, usage: { input: 10, output: 2 } });
    expect(by.kimi_code).toMatchObject({ meta: { channel: '/w/kimi', model: 'kimi-real' }, usage: { input: 5 } });
    expect(by.workbuddy).toMatchObject({ meta: { channel: '/w/wb' }, usage: { input: 9, output: 1 } });
    if ((zlib as any).zstdCompressSync) expect(by.deepseek_harness).toMatchObject({ meta: { channel: '/w/dsh' }, usage: { input: 4, output: 1 } });
  });
});
