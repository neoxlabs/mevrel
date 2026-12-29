import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const holder = vi.hoisted(() => ({ db: null as any }));
vi.mock('@mevrel/platform/platform/database.js', async (importOriginal) => {
  const orig = await importOriginal<typeof import('@mevrel/platform/platform/database.js')>();
  return { ...orig, getDatabase: () => holder.db };
});
vi.mock('@mevrel/kernel/platform/cliLogger.js', () => ({
  cliLogger: { info: () => {}, warn: () => {}, debug: () => {}, error: () => {} },
}));

const { SessionContext } = await import('@mevrel/platform/platform/sessionContext.js');
const { ShortTermMemory } = await import('@mevrel/kernel/memory/shortterm.js');
const { restoredModelMessages } = await import('../restoreSessionMemory.js');
const { persistMemoryDelta } = await import('../../runtime/persistMemoryDelta.js');
type Message = import('@mevrel/kernel/types/index.js').Message;

let tmpDir: string;
let n = 0;
let SID = '';

beforeAll(async () => {
  process.env.NEOX_DB_ENCRYPT = '0';
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neox-rebuild-db-'));
  const { NeoxDatabase } = await import('@mevrel/platform/platform/database.js');
  holder.db = new NeoxDatabase(path.join(tmpDir, 'test.db'));
});
afterAll(() => {
  SessionContext.reset();
  try { holder.db?.close(); } catch { /* ignore */ }
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
});
beforeEach(() => {
  SID = `sess-rebuild-${++n}`;
  const now = Date.now();
  holder.db.upsertSession({ id: SID, name: SID, modelId: 'test', workspacePath: tmpDir, createdAt: now, updatedAt: now, totalTokens: 0, contextUsed: 0 });
});

/** 模型看得到的那几个字段 (turnId / messageId 这些是落库附带的, 不进请求) */
const view = (ms: readonly Message[]) => ms
  .filter((m) => m.role !== 'system')
  .map((m: any) => ({
    role: m.role, content: m.content,
    ...(m.tool_calls ? { tool_calls: m.tool_calls } : {}),
    ...(m.tool_call_id ? { tool_call_id: m.tool_call_id } : {}),
  }));

/** 一个跟生产 host 同样接线的「活着的 runtime」: memory 新增 → 待落库队列 → flushPersist */
function liveRuntime(seed: readonly Message[] = []) {
  const memory = new ShortTermMemory();
  for (const m of seed) memory.add(m);
  const pending: Message[] = [];
  memory.onMessageAdded((_role, msg) => { if (msg) pending.push(msg); });
  const entry = { text: null as string | null };
  return {
    memory,
    userTurn(raw: string, injected: string) {
      SessionContext.get(SID).appendMessage('user', raw, `chat-${++n}`, Date.now(), { role: 'user', content: raw, messageId: `m-${n}` });
      entry.text = injected;
    },
    flush() {
      persistMemoryDelta(SessionContext.get(SID), pending.splice(0), entry, () => memory.getAll());
    },
  };
}

/** runtime 重建: 丢掉进程内缓存 (= 重启), 按生产口径从库里还原 */
function rebuild(opts: { restart: boolean }): Message[] {
  if (opts.restart) SessionContext.reset();
  return restoredModelMessages(SessionContext.get(SID).getAll());
}

const IMG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const FILE_TURN_RAW = '按这份需求文档把登录页改了';
const FILE_TURN = `${FILE_TURN_RAW}\n\n<reply-language>用中文回复。</reply-language>\n\n<current-time>2026-11-25 周二 23:10</current-time>\n\n[已上传文档: 需求.pdf] (file_id=file_abc123, path=/tmp/需求.pdf, 12 pages) — call read_document with this file_id to read the full markdown content`;
const IMG_TURN_RAW = '这个报错怎么修';
const IMG_TURN = `${IMG_TURN_RAW}\n\n<current-time>2026-11-25 周二 23:20</current-time>`;

function playTwoTurns(rt: ReturnType<typeof liveRuntime>): void {
  /* 第 1 轮: 带文档附件, 调了工具 */
  rt.userTurn(FILE_TURN_RAW, FILE_TURN);
  rt.memory.add({ role: 'user', content: FILE_TURN });
  rt.memory.add({ role: 'assistant', content: '', tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'read_document', arguments: '{"file_id":"file_abc123"}' } }] } as Message);
  rt.memory.add({ role: 'tool', tool_call_id: 'call_1', content: '# 登录页需求\n- 手机号登录\n- 记住我' } as Message);
  rt.memory.add({ role: 'assistant', content: '已按文档改好登录页: 加了手机号登录和「记住我」。' });
  rt.flush();
  /* 第 2 轮: 带截图 (runner 拼成多模态数组) */
  rt.userTurn(IMG_TURN_RAW, IMG_TURN);
  rt.memory.add({ role: 'user', content: [{ type: 'text', text: IMG_TURN }, { type: 'image_url', image_url: { url: IMG, detail: 'auto' } }] } as Message);
  rt.memory.add({ role: 'assistant', content: '截图里是空指针: user 还没加载完就读了 user.id。' });
  rt.flush();
}

describe('runtime 重建后喂给模型的历史与重建前一致', () => {
  it('进程重启 (缓存全丢, 只剩库): 附件引用、截图、工具调用链一条不少, 也不多', () => {
    const rt = liveRuntime();
    playTwoTurns(rt);
    const restored = rebuild({ restart: true });
    expect(view(restored)).toEqual(view(rt.memory.getAll()));
    /* 点名几个以前丢掉的 */
    expect(JSON.stringify(restored)).toContain('file_abc123');
    expect(restored.filter((m) => m.role === 'user')).toHaveLength(2);
    expect(JSON.stringify(restored)).toContain(IMG);
  });

  it('只回收 host (进程还在, SessionContext 缓存还在): 一样', () => {
    const rt = liveRuntime();
    playTwoTurns(rt);
    expect(view(rebuild({ restart: false }))).toEqual(view(rt.memory.getAll()));
  });

  it('显示口径不变: 库里 content 仍是用户原话 (手机 / 搜索 / 侧栏预览读它), 注入版另存', () => {
    const rt = liveRuntime();
    playTwoTurns(rt);
    SessionContext.reset();
    const shown = SessionContext.get(SID).getRawMessages().filter((m) => m.role === 'user').map((m) => m.content);
    expect(shown).toEqual([FILE_TURN_RAW, IMG_TURN_RAW]);
  });

  it('重建后接着聊 (runner 把还原出的原话原地升级成注入版, 不触发落库钩子), 再重建还是一致', () => {
    const first = liveRuntime();
    playTwoTurns(first);
    /* 隔夜: 进程重启, 新 runtime 从库里还原 */
    const rt = liveRuntime(rebuild({ restart: true }));
    const raw3 = '继续, 顺手把注册页也改了';
    const injected3 = `${raw3}\n\n<current-time>2026-11-26 周三 09:02</current-time>`;
    rt.userTurn(raw3, injected3);
    const withRaw = [...rt.memory.getAll(), { role: 'user', content: raw3 } as Message];
    withRaw[withRaw.length - 1] = { ...withRaw[withRaw.length - 1]!, content: injected3 };
    rt.memory.setMessages(withRaw);
    rt.memory.add({ role: 'assistant', content: '注册页也改好了。' });
    rt.flush();
    expect(view(rebuild({ restart: true }))).toEqual(view(rt.memory.getAll()));
  });

  it('压缩过的会话: 还原 = 最新快照 + 快照之后的消息, 跟压缩后的 memory 一致', () => {
    const rt = liveRuntime();
    playTwoTurns(rt);
    /* 压缩: memory 换成「摘要 + 最近一轮」并落快照 (host.syncCompactedMemoryToSessionContext 同口径) */
    const summary = { role: 'system', content: '[Compressed Work Record] 按需求文档 (file_id=file_abc123) 改了登录页。' } as Message;
    const tail = rt.memory.getAll().slice(-2);
    rt.memory.setMessages([summary, ...tail]);
    SessionContext.get(SID).appendCompaction(rt.memory.getAll().map((m) => ({ role: m.role as any, content: typeof m.content === 'string' ? m.content : '', raw: m })));
    /* 压缩之后又一轮 */
    rt.userTurn('再加个验证码', '再加个验证码\n\n<current-time>2026-11-26 周三 10:00</current-time>');
    rt.memory.add({ role: 'user', content: '再加个验证码\n\n<current-time>2026-11-26 周三 10:00</current-time>' });
    rt.memory.add({ role: 'assistant', content: '验证码加上了。' });
    rt.flush();
    const restored = rebuild({ restart: true });
    expect(view(restored)).toEqual(view(rt.memory.getAll()));
    /* 摘要要还原回来 (原文已压掉, 摘要就是那段历史) */
    expect(restored.some((m) => m.role === 'system' && String(m.content).startsWith('[Compressed Work Record'))).toBe(true);
  });

  it('不是入口的用户消息 (排队插话) 照常落库, 不被当成入口吞掉', () => {
    const rt = liveRuntime();
    rt.userTurn('先看看项目结构', '先看看项目结构\n\n<current-time>t</current-time>');
    rt.memory.add({ role: 'user', content: '先看看项目结构\n\n<current-time>t</current-time>' });
    rt.memory.add({ role: 'assistant', content: '在看了。' });
    rt.memory.add({ role: 'user', content: '对了, 别动 package.json' });
    rt.memory.add({ role: 'assistant', content: '好, 不动它。' });
    rt.flush();
    expect(view(rebuild({ restart: true }))).toEqual(view(rt.memory.getAll()));
  });
});
