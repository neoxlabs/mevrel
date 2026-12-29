import { describe, it, expect } from 'vitest';
import { dropStreamCopies } from '../dropStreamCopies';

const entries = [
  { id: 'sub-prompt-Codex-1', type: 'user_message', detail: '加 mul' },
  { id: 'msg-injected-1-加 mul', type: 'user_message', detail: '加 mul' },
  { id: 'msg-assistant-1', type: 'assistant_message', detail: '我先检查 `math.js`。\n\n已追加 `mul`; 接下来验证。\n\n' },
  { id: 'sub-step-Codex-1-3', type: 'assistant_message', detail: '我先检查 `math.js`。' },
  { id: 't1', type: 'tool_call', detail: '' },
  { id: 'sub-step-Codex-1-7', type: 'assistant_message', detail: '已追加 `mul`;  接下来验证。' },
  { id: 'msg-assistant-2', type: 'assistant_message', detail: '只在直播里有的一句' },
];

describe('成员时间线: 直播复本去掉, 按步那份为准', () => {
  it('并成一段的直播消息, 每段都在按步那份里 → 去掉; 用户消息复本也去掉', () => {
    const ids = dropStreamCopies(entries).map((e) => e.id);
    expect(ids).toEqual(['sub-prompt-Codex-1', 'sub-step-Codex-1-3', 't1', 'sub-step-Codex-1-7', 'msg-assistant-2']);
  });
  it('按步那份漏记的话留着 (宁可重复不丢话); 没有按步那份时原样不动', () => {
    expect(dropStreamCopies(entries).some((e) => e.id === 'msg-assistant-2')).toBe(true);
    const live = entries.filter((e) => !e.id.startsWith('sub-'));
    expect(dropStreamCopies(live)).toEqual(live);
  });
});
