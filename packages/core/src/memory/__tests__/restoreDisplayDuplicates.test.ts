/**
 * 同一轮 assistant 在库里两份 (12-15 KYDev 会话 seq 1899–1907 原样): 手机流转发按显示粒度写
 * (思考占位 / 每个工具调用一条 / 跑完再写正文), kernel memory 落库写完整那条。落库去重指纹对不上
 * (calls:a vs calls:a,b,c / think:… / 正文 vs calls:…), 两份都留。还原给模型时只能要完整那份,
 * 否则重启后工具调用各重复一遍、每句话说两遍。
 * (只有一个工具调用时两份指纹都是 calls:id, 落库就去重了, 不会出现两份。)
 */
import { describe, expect, it } from 'vitest';
import { restoredModelMessages } from '../restoreSessionMemory.js';
import type { PersistedMessage } from '@mevrel/platform/platform/sessionContext.js';

let seq = 0;
const row = (raw: Record<string, any>): PersistedMessage => ({
  seq: seq++, role: raw.role, content: typeof raw.content === 'string' ? raw.content : '', turnId: raw.turnId ?? '',
  timestamp: 0, raw,
} as PersistedMessage);
const call = (id: string) => ({ id, type: 'function', function: { name: 'execute_shell', arguments: '{}' } });
const TURN = 'chat-1797312132916-25';
const TEXT = '我先看出包机现在缺什么：有没有 Docker/WSL、能不能装 MySQL/Redis。';
const shape = (ms: any[]) => ms.map((m) => [m.role, m.content, (m.tool_calls ?? []).map((c: any) => c.id).join(',')]);

describe('还原时去掉显示用的重复行', () => {
  it('KYDev seq 1899–1907: 只留完整那条 + 三个工具结果', () => {
    const items = [
      row({ role: 'user', content: '你这样吧，测试环境就在出包机搭建', turnId: TURN }),
      row({ role: 'assistant', content: '', turnId: TURN, thinking: 'We need build test environment…' }),
      row({ role: 'assistant', content: '', turnId: TURN, stream_order: 4, tool_calls: [call('a')] }),
      row({ role: 'assistant', content: '', turnId: TURN, stream_order: 5, tool_calls: [call('b')] }),
      row({ role: 'assistant', content: '', turnId: TURN, stream_order: 6, tool_calls: [call('c')] }),
      row({ role: 'assistant', content: TEXT, reasoning_content: 'We need…', tool_calls: [call('a'), call('b'), call('c')] }),
      row({ role: 'tool', content: 'zsh: parse error', tool_call_id: 'a', turnId: TURN }),
      row({ role: 'tool', content: 'application-dev.yaml', tool_call_id: 'b', turnId: TURN }),
      row({ role: 'tool', content: '# dev 闭环', tool_call_id: 'c', turnId: TURN }),
      row({ role: 'assistant', content: TEXT, turnId: TURN, stream_order: 3 }),
      row({ role: 'assistant', content: '搭好了。', turnId: TURN }),
    ];
    expect(shape(restoredModelMessages(items))).toEqual([
      ['user', '你这样吧，测试环境就在出包机搭建', ''],
      ['assistant', TEXT, 'a,b,c'],
      ['tool', 'zsh: parse error', ''],
      ['tool', 'application-dev.yaml', ''],
      ['tool', '# dev 闭环', ''],
      ['assistant', '搭好了。', ''],
    ]);
  });

  it('没有重复时原样还原 (正文相同但隔着用户消息的不算重复)', () => {
    const items = [
      row({ role: 'user', content: '继续' }),
      row({ role: 'assistant', content: '好的', tool_calls: [call('x'), call('y')] }),
      row({ role: 'tool', content: '1', tool_call_id: 'x' }),
      row({ role: 'tool', content: '2', tool_call_id: 'y' }),
      row({ role: 'assistant', content: '完成' }),
      row({ role: 'user', content: '再来一次' }),
      row({ role: 'assistant', content: '完成' }),
    ];
    expect(restoredModelMessages(items)).toHaveLength(items.length);
  });
});
